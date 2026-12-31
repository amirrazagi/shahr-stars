/**
 * Smart pricing engine.
 *
 * Cost basis → profit method → rounded sale price.
 *
 * Cost basis: the admin enters the purchase cost in toman for every product
 *   (manual, labor, stars, reaction). There is no gram rate.
 *
 * Profit methods:
 *   - percent:  cost × (1 + p/100)
 *   - fixed:    cost + p
 *   - tiered:   slabs by quantity, each with its own percent or fixed profit
 *   - manual:   admin-set sale price directly
 */
import type { PricingInput, PricingResult, WorkerEnv } from '../types.js';

/** Round UP to the nearest `roundTo` toman (0 = no rounding). */
export function roundSalePrice(value: number, roundTo: number): number {
  if (!roundTo || roundTo <= 0) return Math.round(value * 100) / 100;
  return Math.ceil(value / roundTo) * roundTo;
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
      // Per-unit basis: the tier is picked for one unit.
      const unitProfit = resolveTier(input.tiered_config, 1, cost);
      profit = unitProfit;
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
 * Recompute a product's sale price from its cost (toman, entered by the admin)
 * and its profit config. Returns the updated pricing numbers; does not persist.
 */
export async function computeProductPricing(
  _env: WorkerEnv,
  product: {
    cost_toman: number | null;
    profit_method: string;
    profit_value: number;
    tiered_config: string | null;
    round_to: number;
    sale_price: number | null;
  },
): Promise<{ cost_toman: number; sale_price: number; profit: number }> {
  const costToman = Math.max(0, Number(product.cost_toman) || 0);

  const result = calculateSalePrice({
    cost_toman: costToman,
    profit_method: product.profit_method as PricingInput['profit_method'],
    profit_value: product.profit_value,
    tiered_config: product.tiered_config,
    round_to: product.round_to,
    manual_sale_price: product.sale_price,
  });

  return { cost_toman: costToman, sale_price: result.sale_price, profit: result.profit };
}

/** Total toman for `qty` Stars at `unitPrice` toman per Star (whole toman). */
export function starsTotal(unitPrice: number, qty: number): number {
  return Math.round(Math.max(0, unitPrice) * Math.max(0, qty));
}

/**
 * Compute the total order price for a given quantity.
 * profit_value is per-unit for percent/fixed/tiered; sale_price is per-unit
 * for manual. The tiered method selects the profit slab by quantity.
 */
export function computeOrderTotal(
  product: {
    cost_toman: number | null;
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
