// Shared domain types for the CLM agent.

export type OperatingMode = 'SUPERVISED' | 'AUTONOMOUS';

export type AgentStatus = 'running' | 'paused' | 'error';

export type FeeTier = 100 | 500 | 3000 | 10000;

export type TriggerReason =
  | 'range_exit'
  | 'proximity_warning'
  | 'volatility_spike'
  | 'fee_harvest'
  | 'time_based';

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export type RebalanceStatus =
  | 'executed'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'skipped_gas';

export interface TokenInfo {
  symbol: string;
  address: string;
  decimals: number;
}

export interface PairConfig {
  /** Human readable label, e.g. "ETH/USDC". */
  pair: string;
  token0: TokenInfo;
  token1: TokenInfo;
  /** Pool fee tier in hundredths of a bip (e.g. 500 = 0.05%). */
  feeTier: FeeTier;
  /** Optional override for range width multiplier (default uses global). */
  rangeWidthMultiplier?: number;
  minPositionUsd?: number;
  maxPositionUsd?: number;
  enabled: boolean;
}

export interface RebalanceTriggers {
  /** Proactively rebalance when price within this % of a boundary. */
  proximityPct: number;
  /** Realised 1h vol > volSpikeMultiplier × 24h average triggers widen. */
  volSpikeMultiplier: number;
  /** Harvest fees when uncollected fees exceed this USD value. */
  feeHarvestUsd: number;
  /** Force a range refresh every N hours regardless of price. */
  timeBasedHours: number;
  /**
   * Minimum position age in minutes before any trigger (except range_exit) can
   * fire. Prevents cascade rebalancing where the same volatility/proximity
   * condition re-triggers immediately on the freshly-opened replacement position.
   */
  minPositionAgeMinutes?: number;
}

export interface AgentSettings {
  mode: OperatingMode;
  status: AgentStatus;
  rpcUrl: string;
  tickIntervalSeconds: number;
  triggers: RebalanceTriggers;
  /** Skip rebalance if estimated gas cost > this fraction of accrued fees. */
  gasEfficiencyThreshold: number;
  /** Default swap slippage tolerance (fraction, e.g. 0.005 = 0.5%). */
  slippageTolerance: number;
  autoCompound: boolean;
  /** Max gas spend per day in USD (circuit breaker for autonomous mode). */
  dailyGasBudgetUsd: number;
  /** Refuse to execute if wallet native balance would fall below this (ETH). */
  minWalletBalanceEth: number;
  /** Range width formula: rangePct = clamp(k × 24hVol, minRange, maxRange). */
  rangeVolMultiplier: number;
  minRangePct: number;
  maxRangePct: number;
  /** Proposal expiry timeout in minutes (supervised mode). */
  proposalTimeoutMinutes: number;
  /** Optional outbound webhook for alerts. */
  notificationWebhookUrl: string;
}

export interface PositionRow {
  id: number;
  token_id: number;
  pair: string;
  fee_tier: number;
  tick_lower: number;
  tick_upper: number;
  liquidity: string;
  opened_at: string;
  closed_at: string | null;
  is_active: number;
}

export interface LivePosition {
  id: number;
  tokenId: number;
  pair: string;
  feeTier: FeeTier;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  openedAt: string;
  /** Current pool tick. */
  currentTick: number;
  /** Human readable prices (token1 per token0). */
  priceLower: number;
  priceUpper: number;
  currentPrice: number;
  /** Fraction position of price within range [0,1], or out of range. */
  rangePosition: number;
  inRange: boolean;
  /** % distance to nearest boundary. */
  distanceToBoundaryPct: number;
  uncollectedFeesToken0: number;
  uncollectedFeesToken1: number;
  uncollectedFeesUsd: number;
  valueUsd: number;
  /** Impermanent loss vs holding, fraction. */
  ilEstimate: number;
  ageSeconds: number;
}

export interface RebalanceProposal {
  id: number;
  createdAt: string;
  expiresAt: string;
  pair: string;
  triggerReason: TriggerReason;
  currentTickLower: number;
  currentTickUpper: number;
  proposedTickLower: number;
  proposedTickUpper: number;
  currentPriceLower: number;
  currentPriceUpper: number;
  proposedPriceLower: number;
  proposedPriceUpper: number;
  currentPrice: number;
  estimatedGasUsd: number;
  estimatedFeesCapturedUsd: number;
  status: ProposalStatus;
  resolvedAt: string | null;
}

export interface RebalanceEvent {
  id: number;
  timestamp: string;
  pair: string;
  triggerReason: string;
  action: 'rebalance' | 'harvest' | 'manual';
  oldTickLower: number | null;
  oldTickUpper: number | null;
  newTickLower: number | null;
  newTickUpper: number | null;
  gasCostEth: number;
  gasCostUsd: number;
  feesCollectedUsd: number;
  txHash: string | null;
  status: RebalanceStatus;
}

export interface WealthSnapshot {
  id: number;
  timestamp: string;
  totalValueUsd: number;
  holdValueUsd: number;
  tokenBalances: Record<string, number>;
}

export interface PortfolioSummary {
  walletAddress: string;
  totalValueUsd: number;
  tokenBalances: Record<string, number>;
  nativeBalanceEth: number;
}
