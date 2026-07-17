import { calculateRange, realisedVolatilityPct, tickToPrice } from './range.js';
import * as db from './db.js';
import type { Market, MarketPosition } from './market.js';
import type {
  AgentSettings,
  LivePosition,
  PairConfig,
  RebalanceProposal,
  TriggerReason,
} from './types.js';

export function isStablePair(cfg: PairConfig): boolean {
  const stable = ['USDC', 'USDT', 'DAI', 'FRAX'];
  return stable.includes(cfg.token0.symbol) && stable.includes(cfg.token1.symbol);
}

/** Compute realised volatility over a window (hours) from stored price snapshots. */
export async function computeVolatility(pair: string, windowHours: number): Promise<number> {
  const since = new Date(Date.now() - windowHours * 3600 * 1000).toISOString();
  const rows = await db.getRecentPrices(pair, since);
  return realisedVolatilityPct(rows.map((r) => r.price));
}

/** Fetch market positions, derive metrics, persist snapshots, return live view. */
export async function buildLivePositions(
  market: Market,
  pairs: PairConfig[],
  settings: AgentSettings,
): Promise<LivePosition[]> {
  const enabledPairs = pairs.filter((p) => p.enabled);
  const raw = await market.getPositions(pairs);

  // Record price snapshots for each enabled pair (for volatility/charts).
  const now = new Date().toISOString();
  for (const cfg of enabledPairs) {
    try {
      const price = await market.getPrice(cfg.pair, pairs);
      await db.insertPriceSnapshot(cfg.pair, price, now);
    } catch {
      // ignore pairs without pools
    }
  }

  const live: LivePosition[] = [];
  for (const p of raw) {
    const cfg = pairs.find((c) => c.pair === p.pair);
    if (!cfg) continue;
    const lp = await deriveLivePosition(market, p, cfg, pairs);
    live.push(lp);
    await syncPositionRow(p, lp);
  }
  return live;
}

async function syncPositionRow(p: MarketPosition, lp: LivePosition): Promise<void> {
  await db.upsertPosition({
    token_id: p.tokenId,
    pair: p.pair,
    fee_tier: p.feeTier,
    tick_lower: p.tickLower,
    tick_upper: p.tickUpper,
    liquidity: p.liquidity,
    opened_at: p.openedAt,
    closed_at: null,
    is_active: 1,
  });
}

export async function deriveLivePosition(
  market: Market,
  p: MarketPosition,
  cfg: PairConfig,
  pairs: PairConfig[],
): Promise<LivePosition> {
  const currentTick = await market.getCurrentTick(p.pair, pairs);
  const currentPrice = await market.getPrice(p.pair, pairs);
  const priceLower = tickToPrice(p.tickLower, cfg.token0, cfg.token1);
  const priceUpper = tickToPrice(p.tickUpper, cfg.token0, cfg.token1);

  const usd0 = await market.tokenPriceUsd(cfg.token0.symbol);
  const usd1 = await market.tokenPriceUsd(cfg.token1.symbol);

  const inRange = currentTick >= p.tickLower && currentTick <= p.tickUpper;
  const span = p.tickUpper - p.tickLower;
  const rawRangePosition = span > 0 ? (currentTick - p.tickLower) / span : 0;
  const rangePosition = Math.max(0, Math.min(1, rawRangePosition));

  // Buffer to nearest range edge, expressed as a % of the range width. This is
  // the metric the proximity trigger compares against (e.g. within 10% of edge).
  const distanceToBoundaryPct = inRange
    ? Math.min(rangePosition, 1 - rangePosition) * 100
    : 0;

  const valueUsd = p.amount0 * usd0 + p.amount1 * usd1;
  const uncollectedFeesUsd = p.uncollectedFees0 * usd0 + p.uncollectedFees1 * usd1;

  // IL estimate (v2 approximation): entry ≈ geometric mean of the range.
  const entry = Math.sqrt(priceLower * priceUpper);
  const r = entry > 0 ? currentPrice / entry : 1;
  const ilEstimate = r > 0 ? (2 * Math.sqrt(r)) / (1 + r) - 1 : 0;

  const ageSeconds = Math.max(0, (Date.now() - new Date(p.openedAt).getTime()) / 1000);

  return {
    id: p.tokenId,
    tokenId: p.tokenId,
    pair: p.pair,
    feeTier: p.feeTier,
    tickLower: p.tickLower,
    tickUpper: p.tickUpper,
    liquidity: p.liquidity,
    openedAt: p.openedAt,
    currentTick,
    priceLower,
    priceUpper,
    currentPrice,
    rangePosition,
    inRange,
    distanceToBoundaryPct: Math.max(0, distanceToBoundaryPct),
    uncollectedFeesToken0: p.uncollectedFees0,
    uncollectedFeesToken1: p.uncollectedFees1,
    uncollectedFeesUsd,
    valueUsd,
    ilEstimate,
    ageSeconds,
  };
}

/** Build a (non-persisted) rebalance proposal for a triggered position. */
export async function buildProposal(args: {
  market: Market;
  position: LivePosition;
  cfg: PairConfig;
  pairs: PairConfig[];
  settings: AgentSettings;
  reason: TriggerReason;
}): Promise<Omit<RebalanceProposal, 'id'>> {
  const { market, position, cfg, pairs, settings, reason } = args;
  const vol24h = await computeVolatility(cfg.pair, 24);
  const vol1h = await computeVolatility(cfg.pair, 1);

  // Trend bias: 24h price move direction.
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const hist = await db.getRecentPrices(cfg.pair, since);
  let trendBiasPct = 0;
  if (hist.length >= 2) {
    const first = hist[0].price;
    const last = hist[hist.length - 1].price;
    if (first > 0) trendBiasPct = ((last - first) / first) * 100;
  }

  // Widen further on volatility spikes.
  const widthMultiplier =
    (cfg.rangeWidthMultiplier ?? 1) * (reason === 'volatility_spike' ? 1.5 : 1);

  const range = calculateRange({
    currentTick: position.currentTick,
    currentPrice: position.currentPrice,
    volatility24hPct: Math.max(vol24h, vol1h * 0.5),
    trendBiasPct,
    feeTier: cfg.feeTier,
    token0: cfg.token0,
    token1: cfg.token1,
    settings,
    rangeWidthMultiplier: widthMultiplier,
  });

  const estimatedGasUsd = await market.estimateRebalanceGasUsd();

  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + settings.proposalTimeoutMinutes * 60 * 1000);

  return {
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    pair: cfg.pair,
    triggerReason: reason,
    currentTickLower: position.tickLower,
    currentTickUpper: position.tickUpper,
    proposedTickLower: range.tickLower,
    proposedTickUpper: range.tickUpper,
    currentPriceLower: position.priceLower,
    currentPriceUpper: position.priceUpper,
    proposedPriceLower: range.priceLower,
    proposedPriceUpper: range.priceUpper,
    currentPrice: position.currentPrice,
    estimatedGasUsd,
    estimatedFeesCapturedUsd: position.uncollectedFeesUsd,
    status: 'pending',
    resolvedAt: null,
  };
}
