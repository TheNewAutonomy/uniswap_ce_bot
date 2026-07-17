import { TICK_SPACINGS } from './config.js';
import type { AgentSettings, FeeTier, TokenInfo } from './types.js';

const LOG_1_0001 = Math.log(1.0001);

// Uniswap raw price (token1/token0 in smallest units) = 1.0001^tick.
// Human readable price (token1 per token0) = raw * 10^(decimals0 - decimals1).

export function tickToPrice(tick: number, token0: TokenInfo, token1: TokenInfo): number {
  const raw = Math.pow(1.0001, tick);
  return raw * Math.pow(10, token0.decimals - token1.decimals);
}

export function priceToTick(price: number, token0: TokenInfo, token1: TokenInfo): number {
  const raw = price / Math.pow(10, token0.decimals - token1.decimals);
  return Math.log(raw) / LOG_1_0001;
}

export function nearestUsableTick(tick: number, feeTier: FeeTier): number {
  const spacing = TICK_SPACINGS[feeTier] ?? 60;
  const rounded = Math.round(tick / spacing) * spacing;
  // Clamp to Uniswap's MIN/MAX tick range.
  const MIN_TICK = -887272;
  const MAX_TICK = 887272;
  return Math.max(MIN_TICK, Math.min(MAX_TICK, rounded));
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export interface RangeResult {
  tickLower: number;
  tickUpper: number;
  priceLower: number;
  priceUpper: number;
  rangePct: number;
}

/**
 * Compute a new symmetric (optionally trend-biased) range around the current
 * price using the volatility-scaled width formula from the spec:
 *   rangePct = clamp(k × 24hVolatility, minRange, maxRange)
 */
export function calculateRange(opts: {
  currentTick: number;
  currentPrice: number;
  volatility24hPct: number;
  trendBiasPct: number;
  feeTier: FeeTier;
  token0: TokenInfo;
  token1: TokenInfo;
  settings: AgentSettings;
  rangeWidthMultiplier?: number;
}): RangeResult {
  const {
    currentPrice,
    volatility24hPct,
    trendBiasPct,
    feeTier,
    token0,
    token1,
    settings,
    rangeWidthMultiplier = 1,
  } = opts;

  const k = settings.rangeVolMultiplier * rangeWidthMultiplier;
  const rangePct = clamp(
    k * volatility24hPct,
    settings.minRangePct,
    settings.maxRangePct,
  );

  const halfFrac = rangePct / 100 / 2;
  // Trend bias: shift the centre of the range in the direction of the trend.
  const biasFrac = clamp(trendBiasPct / 100, -halfFrac, halfFrac) * 0.5;

  const lowerPrice = currentPrice * (1 - halfFrac + biasFrac);
  const upperPrice = currentPrice * (1 + halfFrac + biasFrac);

  const tickLower = nearestUsableTick(priceToTick(lowerPrice, token0, token1), feeTier);
  const tickUpper = nearestUsableTick(priceToTick(upperPrice, token0, token1), feeTier);

  const spacing = TICK_SPACINGS[feeTier] ?? 60;
  const safeUpper = tickUpper <= tickLower ? tickLower + spacing : tickUpper;

  return {
    tickLower,
    tickUpper: safeUpper,
    priceLower: tickToPrice(tickLower, token0, token1),
    priceUpper: tickToPrice(safeUpper, token0, token1),
    rangePct,
  };
}

/**
 * Selects an optimal fee tier based on observed volatility, per the spec.
 *  - tight pegs / stablecoins -> 0.05%
 *  - moderate volatility       -> 0.30%
 *  - high volatility           -> 1.00%
 */
export function selectFeeTier(volatility24hPct: number, isStablePair: boolean): FeeTier {
  if (isStablePair) return 500;
  if (volatility24hPct < 3) return 500;
  if (volatility24hPct < 12) return 3000;
  return 10000;
}

/** Standard deviation of simple returns from a price series, as a percentage. */
export function realisedVolatilityPct(prices: number[]): number {
  if (prices.length < 3) return 5; // sensible default before data accrues
  const returns: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] > 0) returns.push((prices[i] - prices[i - 1]) / prices[i - 1]);
  }
  if (returns.length === 0) return 5;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance =
    returns.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, returns.length - 1);
  return Math.sqrt(variance) * 100;
}
