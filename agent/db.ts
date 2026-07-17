import fs from 'node:fs';
import path from 'node:path';
import { ENV, DEFAULT_SETTINGS, DEFAULT_PAIRS } from './config.js';
import type {
  AgentSettings,
  PairConfig,
  PositionRow,
  RebalanceEvent,
  RebalanceProposal,
  WealthSnapshot,
} from './types.js';

// A tiny async DB abstraction over either better-sqlite3 or pg so the rest of
// the codebase has a single code path. Queries use `?` placeholders which are
// translated to `$n` for postgres.

interface Driver {
  run(sql: string, params?: unknown[]): Promise<void>;
  get<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  isPostgres: boolean;
}

function toPg(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

class SqliteDriver implements Driver {
  isPostgres = false;
  private db: any;
  constructor(db: any) {
    this.db = db;
  }
  async run(sql: string, params: unknown[] = []) {
    this.db.prepare(sql).run(...params);
  }
  async get<T>(sql: string, params: unknown[] = []) {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }
  async all<T>(sql: string, params: unknown[] = []) {
    return this.db.prepare(sql).all(...params) as T[];
  }
}

class PgDriver implements Driver {
  isPostgres = true;
  private pool: any;
  constructor(pool: any) {
    this.pool = pool;
  }
  async run(sql: string, params: unknown[] = []) {
    await this.pool.query(toPg(sql), params);
  }
  async get<T>(sql: string, params: unknown[] = []) {
    const res = await this.pool.query(toPg(sql), params);
    return res.rows[0] as T | undefined;
  }
  async all<T>(sql: string, params: unknown[] = []) {
    const res = await this.pool.query(toPg(sql), params);
    return res.rows as T[];
  }
}

let driver: Driver;

export async function initDb(): Promise<void> {
  if (ENV.dbDriver === 'postgres') {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: ENV.databaseUrl });
    driver = new PgDriver(pool);
  } else {
    const { default: BetterSqlite3 } = await import('better-sqlite3');
    const dir = path.dirname(ENV.sqlitePath);
    fs.mkdirSync(dir, { recursive: true });
    const db = new BetterSqlite3(ENV.sqlitePath);
    db.pragma('journal_mode = WAL');
    driver = new SqliteDriver(db);
  }
  await createSchema();
  await ensureDefaults();
}

const pk = () => (driver.isPostgres ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');
const json = () => (driver.isPostgres ? 'JSONB' : 'TEXT');
const dec = () => (driver.isPostgres ? 'DOUBLE PRECISION' : 'REAL');
const ts = () => (driver.isPostgres ? 'TIMESTAMPTZ' : 'TEXT');
const bool = () => (driver.isPostgres ? 'BOOLEAN' : 'INTEGER');

async function createSchema(): Promise<void> {
  await driver.run(`CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value ${json()}
  )`);

  await driver.run(`CREATE TABLE IF NOT EXISTS wealth_snapshots (
    id ${pk()},
    timestamp ${ts()},
    total_value_usd ${dec()},
    hold_value_usd ${dec()},
    token_balances ${json()}
  )`);

  await driver.run(`CREATE TABLE IF NOT EXISTS positions (
    id ${pk()},
    token_id INTEGER,
    pair TEXT,
    fee_tier INTEGER,
    tick_lower INTEGER,
    tick_upper INTEGER,
    liquidity TEXT,
    opened_at ${ts()},
    closed_at ${ts()},
    is_active ${bool()}
  )`);

  await driver.run(`CREATE TABLE IF NOT EXISTS rebalance_events (
    id ${pk()},
    timestamp ${ts()},
    pair TEXT,
    trigger_reason TEXT,
    action TEXT,
    old_tick_lower INTEGER,
    old_tick_upper INTEGER,
    new_tick_lower INTEGER,
    new_tick_upper INTEGER,
    gas_cost_eth ${dec()},
    gas_cost_usd ${dec()},
    fees_collected_usd ${dec()},
    tx_hash TEXT,
    status TEXT
  )`);

  await driver.run(`CREATE TABLE IF NOT EXISTS proposals (
    id ${pk()},
    created_at ${ts()},
    expires_at ${ts()},
    pair TEXT,
    trigger_reason TEXT,
    current_tick_lower INTEGER,
    current_tick_upper INTEGER,
    proposed_tick_lower INTEGER,
    proposed_tick_upper INTEGER,
    current_price_lower ${dec()},
    current_price_upper ${dec()},
    proposed_price_lower ${dec()},
    proposed_price_upper ${dec()},
    current_price ${dec()},
    estimated_gas_usd ${dec()},
    estimated_fees_captured_usd ${dec()},
    status TEXT,
    resolved_at ${ts()}
  )`);

  await driver.run(`CREATE TABLE IF NOT EXISTS price_snapshots (
    id ${pk()},
    timestamp ${ts()},
    pair TEXT,
    price ${dec()}
  )`);
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === 'object') return value as T;
  try {
    return JSON.parse(value as string) as T;
  } catch {
    return fallback;
  }
}

function stringifyJson(value: unknown): string {
  return JSON.stringify(value);
}

async function ensureDefaults(): Promise<void> {
  const settings = await getSetting<AgentSettings>('settings');
  if (!settings) await setSetting('settings', DEFAULT_SETTINGS);
  const pairs = await getSetting<PairConfig[]>('pairs');
  if (!pairs) await setSetting('pairs', DEFAULT_PAIRS);
}

// ── Key/value (settings, pairs, setup flag) ─────────────────────────────────
export async function getSetting<T>(key: string): Promise<T | undefined> {
  const row = await driver.get<{ value: unknown }>('SELECT value FROM kv WHERE key = ?', [key]);
  if (!row) return undefined;
  return parseJson<T>(row.value, undefined as unknown as T);
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  const payload = stringifyJson(value);
  await driver.run(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [key, payload],
  );
}

export async function getSettings(): Promise<AgentSettings> {
  return (await getSetting<AgentSettings>('settings')) ?? DEFAULT_SETTINGS;
}

export async function saveSettings(settings: AgentSettings): Promise<void> {
  await setSetting('settings', settings);
}

export async function getPairs(): Promise<PairConfig[]> {
  return (await getSetting<PairConfig[]>('pairs')) ?? DEFAULT_PAIRS;
}

export async function savePairs(pairs: PairConfig[]): Promise<void> {
  await setSetting('pairs', pairs);
}

// ── Positions ───────────────────────────────────────────────────────────────
export async function upsertPosition(p: Omit<PositionRow, 'id'>): Promise<void> {
  const existing = await driver.get<PositionRow>('SELECT * FROM positions WHERE token_id = ?', [
    p.token_id,
  ]);
  if (existing) {
    await driver.run(
      `UPDATE positions SET pair=?, fee_tier=?, tick_lower=?, tick_upper=?, liquidity=?,
       closed_at=?, is_active=? WHERE token_id=?`,
      [
        p.pair,
        p.fee_tier,
        p.tick_lower,
        p.tick_upper,
        p.liquidity,
        p.closed_at,
        p.is_active,
        p.token_id,
      ],
    );
  } else {
    await driver.run(
      `INSERT INTO positions (token_id, pair, fee_tier, tick_lower, tick_upper, liquidity, opened_at, closed_at, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.token_id,
        p.pair,
        p.fee_tier,
        p.tick_lower,
        p.tick_upper,
        p.liquidity,
        p.opened_at,
        p.closed_at,
        p.is_active,
      ],
    );
  }
}

export async function getActivePositions(): Promise<PositionRow[]> {
  return driver.all<PositionRow>('SELECT * FROM positions WHERE is_active = ? ORDER BY id DESC', [
    driver.isPostgres ? true : 1,
  ]);
}

export async function getAllPositions(): Promise<PositionRow[]> {
  return driver.all<PositionRow>('SELECT * FROM positions ORDER BY id DESC');
}

export async function closePosition(tokenId: number, closedAt: string): Promise<void> {
  await driver.run('UPDATE positions SET is_active = ?, closed_at = ? WHERE token_id = ?', [
    driver.isPostgres ? false : 0,
    closedAt,
    tokenId,
  ]);
}

// ── Rebalance events ─────────────────────────────────────────────────────────
export async function insertRebalanceEvent(e: Omit<RebalanceEvent, 'id'>): Promise<void> {
  await driver.run(
    `INSERT INTO rebalance_events
     (timestamp, pair, trigger_reason, action, old_tick_lower, old_tick_upper, new_tick_lower,
      new_tick_upper, gas_cost_eth, gas_cost_usd, fees_collected_usd, tx_hash, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      e.timestamp,
      e.pair,
      e.triggerReason,
      e.action,
      e.oldTickLower,
      e.oldTickUpper,
      e.newTickLower,
      e.newTickUpper,
      e.gasCostEth,
      e.gasCostUsd,
      e.feesCollectedUsd,
      e.txHash,
      e.status,
    ],
  );
}

export async function getRebalanceEvents(limit = 500): Promise<RebalanceEvent[]> {
  const rows = await driver.all<any>(
    'SELECT * FROM rebalance_events ORDER BY id DESC LIMIT ?',
    [limit],
  );
  return rows.map(mapRebalanceEvent);
}

function mapRebalanceEvent(r: any): RebalanceEvent {
  return {
    id: r.id,
    timestamp: String(r.timestamp),
    pair: r.pair,
    triggerReason: r.trigger_reason,
    action: r.action,
    oldTickLower: r.old_tick_lower,
    oldTickUpper: r.old_tick_upper,
    newTickLower: r.new_tick_lower,
    newTickUpper: r.new_tick_upper,
    gasCostEth: Number(r.gas_cost_eth ?? 0),
    gasCostUsd: Number(r.gas_cost_usd ?? 0),
    feesCollectedUsd: Number(r.fees_collected_usd ?? 0),
    txHash: r.tx_hash,
    status: r.status,
  };
}

// ── Proposals ────────────────────────────────────────────────────────────────
export async function insertProposal(
  p: Omit<RebalanceProposal, 'id'>,
): Promise<RebalanceProposal> {
  await driver.run(
    `INSERT INTO proposals
     (created_at, expires_at, pair, trigger_reason, current_tick_lower, current_tick_upper,
      proposed_tick_lower, proposed_tick_upper, current_price_lower, current_price_upper,
      proposed_price_lower, proposed_price_upper, current_price, estimated_gas_usd,
      estimated_fees_captured_usd, status, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      p.createdAt,
      p.expiresAt,
      p.pair,
      p.triggerReason,
      p.currentTickLower,
      p.currentTickUpper,
      p.proposedTickLower,
      p.proposedTickUpper,
      p.currentPriceLower,
      p.currentPriceUpper,
      p.proposedPriceLower,
      p.proposedPriceUpper,
      p.currentPrice,
      p.estimatedGasUsd,
      p.estimatedFeesCapturedUsd,
      p.status,
      p.resolvedAt,
    ],
  );
  const row = await driver.get<any>(
    'SELECT * FROM proposals ORDER BY id DESC LIMIT 1',
  );
  return mapProposal(row);
}

export async function getProposal(id: number): Promise<RebalanceProposal | undefined> {
  const row = await driver.get<any>('SELECT * FROM proposals WHERE id = ?', [id]);
  return row ? mapProposal(row) : undefined;
}

export async function getPendingProposals(): Promise<RebalanceProposal[]> {
  const rows = await driver.all<any>(
    "SELECT * FROM proposals WHERE status = 'pending' ORDER BY id DESC",
  );
  return rows.map(mapProposal);
}

export async function getProposals(limit = 200): Promise<RebalanceProposal[]> {
  const rows = await driver.all<any>('SELECT * FROM proposals ORDER BY id DESC LIMIT ?', [limit]);
  return rows.map(mapProposal);
}

export async function updateProposalStatus(
  id: number,
  status: RebalanceProposal['status'],
  resolvedAt: string,
): Promise<void> {
  await driver.run('UPDATE proposals SET status = ?, resolved_at = ? WHERE id = ?', [
    status,
    resolvedAt,
    id,
  ]);
}

function mapProposal(r: any): RebalanceProposal {
  return {
    id: r.id,
    createdAt: String(r.created_at),
    expiresAt: String(r.expires_at),
    pair: r.pair,
    triggerReason: r.trigger_reason,
    currentTickLower: r.current_tick_lower,
    currentTickUpper: r.current_tick_upper,
    proposedTickLower: r.proposed_tick_lower,
    proposedTickUpper: r.proposed_tick_upper,
    currentPriceLower: Number(r.current_price_lower ?? 0),
    currentPriceUpper: Number(r.current_price_upper ?? 0),
    proposedPriceLower: Number(r.proposed_price_lower ?? 0),
    proposedPriceUpper: Number(r.proposed_price_upper ?? 0),
    currentPrice: Number(r.current_price ?? 0),
    estimatedGasUsd: Number(r.estimated_gas_usd ?? 0),
    estimatedFeesCapturedUsd: Number(r.estimated_fees_captured_usd ?? 0),
    status: r.status,
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
  };
}

// ── Wealth snapshots ─────────────────────────────────────────────────────────
export async function insertWealthSnapshot(s: Omit<WealthSnapshot, 'id'>): Promise<void> {
  const balances = stringifyJson(s.tokenBalances);
  await driver.run(
    'INSERT INTO wealth_snapshots (timestamp, total_value_usd, hold_value_usd, token_balances) VALUES (?, ?, ?, ?)',
    [s.timestamp, s.totalValueUsd, s.holdValueUsd, balances],
  );
}

export async function getWealthSnapshots(sinceIso?: string): Promise<WealthSnapshot[]> {
  const rows = sinceIso
    ? await driver.all<any>(
        'SELECT * FROM wealth_snapshots WHERE timestamp >= ? ORDER BY id ASC',
        [sinceIso],
      )
    : await driver.all<any>('SELECT * FROM wealth_snapshots ORDER BY id ASC');
  return rows.map((r) => ({
    id: r.id,
    timestamp: String(r.timestamp),
    totalValueUsd: Number(r.total_value_usd ?? 0),
    holdValueUsd: Number(r.hold_value_usd ?? 0),
    tokenBalances: parseJson<Record<string, number>>(r.token_balances, {}),
  }));
}

// ── Price snapshots (for volatility estimation) ─────────────────────────────
export async function insertPriceSnapshot(
  pair: string,
  price: number,
  timestamp: string,
): Promise<void> {
  await driver.run('INSERT INTO price_snapshots (timestamp, pair, price) VALUES (?, ?, ?)', [
    timestamp,
    pair,
    price,
  ]);
}

export async function getRecentPrices(
  pair: string,
  sinceIso: string,
): Promise<{ timestamp: string; price: number }[]> {
  const rows = await driver.all<any>(
    'SELECT timestamp, price FROM price_snapshots WHERE pair = ? AND timestamp >= ? ORDER BY id ASC',
    [pair, sinceIso],
  );
  return rows.map((r) => ({ timestamp: String(r.timestamp), price: Number(r.price) }));
}

export async function getPriceHistory(
  pair: string,
  sinceIso: string,
): Promise<{ timestamp: string; price: number }[]> {
  return getRecentPrices(pair, sinceIso);
}
