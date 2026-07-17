import type { AgentSettings, LivePosition, TriggerReason } from './types.js';

export interface TriggerContext {
  position: LivePosition;
  settings: AgentSettings;
  volatility1hPct: number;
  volatility24hPct: number;
}

export interface TriggerHit {
  reason: TriggerReason;
  detail: string;
}

/**
 * Evaluate all rebalance triggers for a position. Returns the highest-priority
 * trigger that fired, or null. Order of priority: range exit > volatility spike
 * > proximity > fee harvest > time-based.
 */
export function evaluateTriggers(ctx: TriggerContext): TriggerHit | null {
  const { position, settings, volatility1hPct, volatility24hPct } = ctx;
  const t = settings.triggers;

  // Range exit always takes priority — an out-of-range position earns zero fees
  // regardless of age, so act immediately.
  if (!position.inRange) {
    return { reason: 'range_exit', detail: 'Price outside range — position earning zero fees' };
  }

  // Don't fire vol/proximity/harvest/time triggers on a newly-opened position.
  // Without this guard, the same condition that triggered the last rebalance
  // immediately re-triggers on the replacement position, creating a cascade that
  // can execute dozens of rebalances in minutes and drain gas.
  const minAgeSeconds = (t.minPositionAgeMinutes ?? 30) * 60;
  if (position.ageSeconds < minAgeSeconds) {
    return null;
  }

  if (volatility24hPct > 0 && volatility1hPct > t.volSpikeMultiplier * volatility24hPct) {
    return {
      reason: 'volatility_spike',
      detail: `1h vol ${volatility1hPct.toFixed(1)}% > ${t.volSpikeMultiplier}× 24h avg ${volatility24hPct.toFixed(1)}%`,
    };
  }

  if (position.distanceToBoundaryPct <= t.proximityPct) {
    return {
      reason: 'proximity_warning',
      detail: `Price within ${position.distanceToBoundaryPct.toFixed(1)}% of range boundary`,
    };
  }

  if (position.uncollectedFeesUsd >= t.feeHarvestUsd) {
    return {
      reason: 'fee_harvest',
      detail: `Uncollected fees $${position.uncollectedFeesUsd.toFixed(2)} ≥ $${t.feeHarvestUsd}`,
    };
  }

  const ageHours = position.ageSeconds / 3600;
  if (ageHours >= t.timeBasedHours) {
    return {
      reason: 'time_based',
      detail: `Position age ${ageHours.toFixed(1)}h ≥ ${t.timeBasedHours}h refresh interval`,
    };
  }

  return null;
}
