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

  await applyMenuV2(env);
}

/**
 * One-time menu data change (migrations/0002). Guarded by a marker row in
 * `settings`, so an admin's later edits to categories are never overwritten.
 */
const MENU_V2_MARKER = 'menu_v2_applied';

async function applyMenuV2(env: WorkerEnv): Promise<void> {
  const done = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
    .bind(MENU_V2_MARKER).first();
  if (done) return;
  const statements = splitSql(menuSql).map((s) => env.DB.prepare(s));
  await env.DB.batch(statements);
  console.log(`[schema] menu v2 applied (${statements.length} statements)`);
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
