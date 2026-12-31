/**
 * Smart pricing engine.
 *
 * Cost basis → profit method → rounded sale price.
 *
 * Cost basis sources:
 *   - fragment: purchase price in GRAM (from Fragment), × effective gram cost
 *   - stars:    star consumption cost (gram consumed × effective gram cost)
 *   - reaction: star cost + execution fee
 *   - labor:    fixed labor cost (manual)
 *   - gram:     gram recharge (grams × effective gram cost + transfer)
 *   - manual:   admin-entered cost
 *
 * Profit methods:
 *   - percent:  cost × (1 + p/100)
 *   - fixed:    cost + p
 *   - tiered:   slabs by quantity, each with its own percent or fixed profit
 *   - manual:   admin-set sale price directly
 */
import type {
  GramEconomics, PricingInput, PricingResult, StoreSettings, WorkerEnv,
} from '../types.js';
import { getSettings } from '../config.js';
import { getCurrentGramRate } from './gram.js';
import { all } from '../db/d1.js';

interface Lot {
  received_amount: number;
  cost_toman: number;
}

/** Round UP to the nearest `roundTo` toman (0 = no rounding). */
export function roundSalePrice(value: number, roundTo: number): number {
  if (!roundTo || roundTo <= 0) return Math.round(value * 100) / 100;
  return Math.ceil(value / roundTo) * roundTo;
}

/**
 * Compute GRAM economics: the *effective cost per received gram*.
 * total_cost = min_buy × market_price
 * received    = min_buy - transfer_fee
 * eff_cost    = total_cost / received
 *
 * The weighted-average cost across all recorded purchase lots (accounting
 * basis) is also returned so the shop uses real inventory cost, not the spot.
 */
export async function getEffectiveGramCost(env: WorkerEnv): Promise<GramEconomics> {
  const settings = await getSettings(env);
  const rate = await getCurrentGramRate(env);

  const market = rate && rate.is_valid ? rate.price_toman : 0;
  const minBuy = settings.gram_min_buy;
  const fee = settings.gram_transfer_fee;
  const received = minBuy - fee;
  const totalCost = market * minBuy;
  const effective = received > 0 ? totalCost / received : 0;

  const lots = await all<Lot>(env,
    'SELECT received_amount, cost_toman FROM gram_lots WHERE received_amount > 0');
  let totalReceived = 0;
  let totalCost2 = 0;
  for (const l of lots) {
    totalReceived += l.received_amount;
    totalCost2 += l.cost_toman;
  }
  const weighted = totalReceived > 0 ? totalCost2 / totalReceived : effective;

  return {
    market_price_toman: market,
    min_buy: minBuy,
    transfer_fee: fee,
    received,
    total_cost_toman: totalCost,
    effective_cost_per_gram: effective,
    weighted_avg_cost_per_gram: weighted,
  };
}

interface TierSlab { min?: number; percent?: number; fixed?: number; }

function resolveTier(tieredConfig: string | null, quantity: number, cost: number): number {
  if (!tieredConfig) return 0;
  let slabs: TierSlab[] = [];
  try {
    slabs = JSON.parse(tieredConfig);
  } catch {
    return 0;
  }
  if (!Array.isArray(slabs)) return 0;
  // Slabs are usually ascending by `min`. Pick the first whose min <= quantity.
  const sorted = [...slabs].sort((a, b) => (b.min ?? 0) - (a.min ?? 0));
  for (const s of sorted) {
    if (s.min === undefined || quantity >= s.min) {
      if (s.percent !== undefined) return (cost * s.percent) / 100;
      if (s.fixed !== undefined) return s.fixed;
    }
  }
  // Fall back to the top (largest threshold) slab.
  if (sorted[0]) {
    if (sorted[0].percent !== undefined) return (cost * sorted[0].percent) / 100;
    if (sorted[0].fixed !== undefined) return sorted[0].fixed;
  }
  return 0;
}

/**
 * Calculate the sale price for a product given its cost basis and profit config.
 */
export function calculateSalePrice(input: PricingInput): PricingResult {
  const cost = Math.max(0, Number(input.cost_toman) || 0);

  let profit = 0;
  let sale = cost;

  switch (input.profit_method) {
    case 'percent': {
      profit = (cost * Number(input.profit_value)) / 100;
      sale = cost + profit;
      break;
    }
    case 'fixed': {
      profit = Number(input.profit_value) || 0;
      sale = cost + profit;
      break;
    }
    case 'tiered': {
      // quantity-aware: tiered profit scales with the quantity/amount.
      // We compute per-unit cost then apply the tier for the quantity.
      const qty = input.gram_amount > 0 ? input.gram_amount : 1;
      const perUnitCost = cost;
      const unitProfit = resolveTier(input.tiered_config, qty, perUnitCost);
      profit = unitProfit * qty;
      sale = cost + profit;
      break;
    }
    case 'manual': {
      sale = Number(input.manual_sale_price) || cost;
      profit = sale - cost;
      break;
    }
    default:
      sale = cost;
  }

  sale = roundSalePrice(sale, input.round_to);
  profit = sale - cost;
  return { sale_price: sale, profit, cost };
}

/**
 * Recompute a product's cost basis (toman) from its cost source, then its
 * sale price. Returns the updated pricing numbers; does not persist.
 */
export async function computeProductPricing(
  env: WorkerEnv,
  product: {
    cost_gram: number | null;
    cost_toman: number | null;
    cost_source: string;
    gram_amount: number;
    profit_method: string;
    profit_value: number;
    tiered_config: string | null;
    round_to: number;
    sale_price: number | null;
  },
): Promise<{ cost_toman: number; sale_price: number; profit: number }> {
  const gram = await getEffectiveGramCost(env);

  let costToman = product.cost_toman ?? 0;

  switch (product.cost_source) {
    case 'fragment': {
      // cost_gram is the Fragment price in GRAM/TON. Convert via effective gram cost.
      costToman = (product.cost_gram ?? 0) * gram.weighted_avg_cost_per_gram;
      break;
    }
    case 'stars':
    case 'reaction': {
      // star consumption: gram_amount grams of star cost × effective gram cost
      costToman = (product.gram_amount ?? 0) * gram.weighted_avg_cost_per_gram;
      break;
    }
    case 'gram': {
      // recharge: gram_amount × effective gram cost (+ transfer already in effective)
      costToman = (product.gram_amount ?? 0) * gram.weighted_avg_cost_per_gram;
      break;
    }
    case 'labor':
    case 'manual': {
      costToman = product.cost_toman ?? 0;
      break;
    }
    default:
      costToman = product.cost_toman ?? 0;
  }

  const result = calculateSalePrice({
    cost_toman: costToman,
    gram_amount: product.gram_amount,
    profit_method: product.profit_method as PricingInput['profit_method'],
    profit_value: product.profit_value,
    tiered_config: product.tiered_config,
    round_to: product.round_to,
    manual_sale_price: product.sale_price,
  });

  return { cost_toman: costToman, sale_price: result.sale_price, profit: result.profit };
}

/**
 * Compute the total order price for a given quantity.
 * profit_value is per-unit for percent/fixed/tiered; sale_price is per-unit
 * for manual. The tiered method selects the profit slab by quantity.
 */
export function computeOrderTotal(
  product: {
    cost_toman: number | null;
    gram_amount: number;
    profit_method: string;
    profit_value: number;
    tiered_config: string | null;
    round_to: number;
    sale_price: number | null;
  },
  quantity: number,
): { total: number; unitPrice: number; cost: number; profit: number } {
  const qty = Math.max(1, Number(quantity) || 1);
  const unitCost = Math.max(0, Number(product.cost_toman) || 0);

  let unitSale = unitCost;
  let unitProfit = 0;

  switch (product.profit_method) {
    case 'percent':
      unitProfit = (unitCost * Number(product.profit_value)) / 100;
      unitSale = unitCost + unitProfit;
      break;
    case 'fixed':
      unitProfit = Number(product.profit_value) || 0;
      unitSale = unitCost + unitProfit;
      break;
    case 'tiered':
      unitProfit = resolveTier(product.tiered_config, qty, unitCost);
      unitSale = unitCost + unitProfit;
      break;
    case 'manual':
      unitSale = Number(product.sale_price) || unitCost;
      unitProfit = unitSale - unitCost;
      break;
    default:
      unitSale = unitCost;
  }

  const total = roundSalePrice(unitSale * qty, product.round_to);
  return { total, unitPrice: unitSale, cost: unitCost * qty, profit: total - unitCost * qty };
}
