export type OperatingMode = 'SUPERVISED' | 'AUTONOMOUS';
export type AgentStatus = 'running' | 'paused' | 'error';

export interface TokenInfo {
  symbol: string;
  address: string;
  decimals: number;
}

export interface PairConfig {
  pair: string;
  token0: TokenInfo;
  token1: TokenInfo;
  feeTier: 100 | 500 | 3000 | 10000;
  rangeWidthMultiplier?: number;
  minPositionUsd?: number;
  maxPositionUsd?: number;
  enabled: boolean;
}

export interface LivePosition {
  id: number;
  tokenId: number;
  pair: string;
  feeTier: number;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  openedAt: string;
  currentTick: number;
  priceLower: number;
  priceUpper: number;
  currentPrice: number;
  rangePosition: number;
  inRange: boolean;
  distanceToBoundaryPct: number;
  uncollectedFeesToken0: number;
  uncollectedFeesToken1: number;
  uncollectedFeesUsd: number;
  valueUsd: number;
  ilEstimate: number;
  ageSeconds: number;
}

export interface RebalanceProposal {
  id: number;
  createdAt: string;
  expiresAt: string;
  pair: string;
  triggerReason: string;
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
  status: string;
  resolvedAt: string | null;
}

export interface RebalanceEvent {
  id: number;
  timestamp: string;
  pair: string;
  triggerReason: string;
  action: string;
  oldTickLower: number | null;
  oldTickUpper: number | null;
  newTickLower: number | null;
  newTickUpper: number | null;
  gasCostEth: number;
  gasCostUsd: number;
  feesCollectedUsd: number;
  txHash: string | null;
  status: string;
}

export interface PortfolioSummary {
  walletAddress: string;
  totalValueUsd: number;
  tokenBalances: Record<string, number>;
  nativeBalanceEth: number;
}

export interface AgentState {
  status: AgentStatus;
  mode: OperatingMode;
  positions: LivePosition[];
  portfolio: PortfolioSummary | null;
  pendingProposals: RebalanceProposal[];
  lastUpdated: string | null;
  setupComplete: boolean;
  simulation: boolean;
}

export interface AgentSettings {
  mode: OperatingMode;
  status: AgentStatus;
  rpcUrl: string;
  tickIntervalSeconds: number;
  triggers: {
    proximityPct: number;
    volSpikeMultiplier: number;
    feeHarvestUsd: number;
    timeBasedHours: number;
  };
  gasEfficiencyThreshold: number;
  slippageTolerance: number;
  autoCompound: boolean;
  dailyGasBudgetUsd: number;
  minWalletBalanceEth: number;
  rangeVolMultiplier: number;
  minRangePct: number;
  maxRangePct: number;
  proposalTimeoutMinutes: number;
  notificationWebhookUrl: string;
}

export interface WealthSnapshot {
  id: number;
  timestamp: string;
  totalValueUsd: number;
  holdValueUsd: number;
  tokenBalances: Record<string, number>;
}

export interface AnalyticsSummary {
  totalFeesUsd: number;
  totalGasUsd: number;
  netProfitUsd: number;
  bestPair: string;
  avgInRangePct: number;
  rebalanceCount: number;
}

export type AgentEvent =
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string; timestamp: string }
  | { type: 'status'; status: AgentStatus; timestamp: string }
  | { type: 'positions'; positions: LivePosition[]; timestamp: string }
  | { type: 'portfolio'; portfolio: PortfolioSummary; timestamp: string }
  | { type: 'proposal_new'; proposal: RebalanceProposal; timestamp: string }
  | { type: 'proposal_resolved'; proposal: RebalanceProposal; timestamp: string }
  | { type: 'rebalance'; pair: string; message: string; timestamp: string }
  | { type: 'mode'; mode: OperatingMode; timestamp: string };
