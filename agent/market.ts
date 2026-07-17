import type { FeeTier, PairConfig, PortfolioSummary } from './types.js';

/** Raw on-chain (or simulated) position snapshot, before derived metrics. */
export interface MarketPosition {
  tokenId: number;
  pair: string;
  feeTier: FeeTier;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  openedAt: string;
  /** Underlying token amounts currently in the position (human units). */
  amount0: number;
  amount1: number;
  /** Uncollected fees (human units). */
  uncollectedFees0: number;
  uncollectedFees1: number;
}

export interface RebalanceResult {
  txHash: string;
  gasCostEth: number;
  gasCostUsd: number;
  feesCollectedUsd: number;
  newTokenId: number;
  newLiquidity: string;
}

/**
 * The Market interface decouples agent logic from execution venue. The
 * SimulatedMarket runs fully offline; the OnchainMarket talks to Uniswap v3 on
 * Arbitrum via ethers.js.
 */
export interface Market {
  readonly walletAddress: string;
  init(): Promise<void>;
  /** Current pool price for a pair (token1 per token0, human units). */
  getPrice(pair: string, pairs: PairConfig[]): Promise<number>;
  /** Current tick for a pair's pool. */
  getCurrentTick(pair: string, pairs: PairConfig[]): Promise<number>;
  /** USD price of a token symbol. */
  tokenPriceUsd(symbol: string): Promise<number>;
  /** Native (ETH) price in USD. */
  getEthUsd(): Promise<number>;
  /** Wallet portfolio (token balances + USD value). */
  getPortfolio(pairs: PairConfig[]): Promise<PortfolioSummary>;
  /** Open positions for the wallet. */
  getPositions(pairs: PairConfig[]): Promise<MarketPosition[]>;
  /** Estimate the USD gas cost of a full rebalance (remove + swap + mint). */
  estimateRebalanceGasUsd(): Promise<number>;
  /** Execute a full rebalance for a position into a new tick range. */
  executeRebalance(args: {
    position: MarketPosition;
    pairConfig: PairConfig;
    newTickLower: number;
    newTickUpper: number;
    slippageTolerance: number;
    autoCompound: boolean;
  }): Promise<RebalanceResult>;
  /** Open an initial position (used for seeding / first-run). */
  openPosition(args: {
    pairConfig: PairConfig;
    tickLower: number;
    tickUpper: number;
    notionalUsd: number;
    /** Swap/mint slippage tolerance (fraction). Live mode only; default 1%. */
    slippageTolerance?: number;
  }): Promise<MarketPosition>;
  /** Advance market state by dt seconds (simulation only; no-op on chain). */
  advance?(dtSeconds: number): Promise<void>;
}
