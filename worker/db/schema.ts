/**
 * Automatic D1 schema setup.
 *
 * The schema lives in migrations/0001_init.sql and is bundled into the Worker
 * as text (wrangler `Text` rule). On the first request/cron of each isolate we
 * check whether the schema exists; if not, the whole file is applied in one
 * transaction (D1 batch). The file is idempotent, so this is always safe.
 *
 * No manual SQL or terminal step is needed after deploy.
 */
import type { WorkerEnv } from '../types.js';
import schemaSql from '../../migrations/0001_init.sql';
import menuSql from '../../migrations/0002_menu_categories.sql';
import walletSql from '../../migrations/0003_wallet_topups.sql';
import walletV4Sql from '../../migrations/0004_topup_requests.sql';
import orderNoSql from '../../migrations/0005_order_number.sql';
import premiumSql from '../../migrations/0006_premium_products.sql';
import channelTrackingSql from '../../migrations/0007_channel_tracking.sql';
import reactionNameSql from '../../migrations/0008_reaction_name.sql';
import removeFragmentSql from '../../migrations/0009_remove_fragment.sql';

/** Every table the schema creates; used to detect a complete setup. */
const TABLES = [...schemaSql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);

/**
 * Split SQL into statements on `;`, ignoring `;` inside '...' strings and
 * `-- ...` line comments. The migration file contains Persian text and
 * comments, so a naive split would break it.
 */
export function splitSql(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inStr = false;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (!inStr && c === '-' && sql[i + 1] === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl === -1 ? sql.length : nl + 1;
      continue;
    }
    if (c === "'") inStr = !inStr; // '' escapes toggle twice, which is correct
    if (!inStr && c === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

let ready: Promise<void> | null = null;

async function applySchema(env: WorkerEnv): Promise<void> {
  // Skip only when ALL tables exist, so a partial setup gets repaired.
  const placeholders = TABLES.map(() => '?').join(',');
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`,
  ).bind(...TABLES).first<{ n: number }>();
  if (!(row && row.n === TABLES.length)) {
    const statements = splitSql(schemaSql).map((s) => env.DB.prepare(s));
    await env.DB.batch(statements);
    console.log(`[schema] applied ${statements.length} statements`);
  }

  await applyOnceMigrations(env);
}

/**
 * One-time migrations. Each is guarded by a marker row in `settings` (written
 * by the file itself), so later admin edits are never overwritten.
 */
const ONCE_MIGRATIONS = [
  { name: 'menu v2', marker: 'menu_v2_applied', sql: menuSql },
  { name: 'wallet v3', marker: 'wallet_v3_applied', sql: walletSql },
  { name: 'wallet v4', marker: 'wallet_v4_applied', sql: walletV4Sql },
  { name: 'order numbers v5', marker: 'order_no_v5_applied', sql: orderNoSql },
  { name: 'premium products v6', marker: 'premium_products_v6_applied', sql: premiumSql },
  { name: 'channel tracking v7', marker: 'channel_tracking_v7_applied', sql: channelTrackingSql },
  { name: 'reaction name v8', marker: 'reaction_name_v8_applied', sql: reactionNameSql },
  { name: 'remove fragment v9', marker: 'fragment_removed_v9_applied', sql: removeFragmentSql },
];

async function applyOnceMigrations(env: WorkerEnv): Promise<void> {
  for (const m of ONCE_MIGRATIONS) {
    const done = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(m.marker).first();
    if (done) continue;
    const statements = splitSql(m.sql).map((s) => env.DB.prepare(s));
    await env.DB.batch(statements);
    console.log(`[schema] ${m.name} applied (${statements.length} statements)`);
  }
}

/** Idempotent; runs at most once per isolate (retries if it failed). */
export function ensureSchema(env: WorkerEnv): Promise<void> {
  if (!ready) {
    ready = applySchema(env).catch((err) => {
      ready = null; // allow a retry on the next request
      throw err;
    });
  }
  return ready;
}
