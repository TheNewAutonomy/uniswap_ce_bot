import 'dotenv/config';
import type { AgentSettings, PairConfig, TokenInfo } from './types.js';

// ── Canonical Uniswap v3 contracts on Arbitrum One ──────────────────────────
export const UNISWAP_ADDRESSES = {
  nonfungiblePositionManager: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
  swapRouter02: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
  factory: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
  quoterV2: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
} as const;

// ── Well known Arbitrum One token addresses ─────────────────────────────────
export const TOKENS: Record<string, TokenInfo> = {
  WETH: { symbol: 'WETH', address: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', decimals: 18 },
  USDC: { symbol: 'USDC', address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6 },
  USDT: { symbol: 'USDT', address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', decimals: 6 },
  WBTC: { symbol: 'WBTC', address: '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', decimals: 8 },
  ARB: { symbol: 'ARB', address: '0x912CE59144191C1204E64559FE8253a0e49E6548', decimals: 18 },
};

export const DEFAULT_PAIRS: PairConfig[] = [
  {
    pair: 'ETH/USDC',
    token0: TOKENS.WETH,
    token1: TOKENS.USDC,
    feeTier: 500,
    enabled: true,
    minPositionUsd: 100,
    maxPositionUsd: 100000,
  },
  {
    pair: 'ARB/ETH',
    token0: TOKENS.ARB,
    token1: TOKENS.WETH,
    feeTier: 3000,
    enabled: false,
    minPositionUsd: 100,
    maxPositionUsd: 50000,
  },
  {
    pair: 'WBTC/ETH',
    token0: TOKENS.WBTC,
    token1: TOKENS.WETH,
    feeTier: 500,
    enabled: false,
    minPositionUsd: 100,
    maxPositionUsd: 100000,
  },
];

export const DEFAULT_SETTINGS: AgentSettings = {
  mode: 'SUPERVISED',
  status: 'running',
  rpcUrl: process.env.RPC_URL ?? '',
  tickIntervalSeconds: Number(process.env.TICK_INTERVAL_SECONDS ?? 45),
  triggers: {
    proximityPct: 10,
    volSpikeMultiplier: 2,
    feeHarvestUsd: 25,
    timeBasedHours: 24,
    minPositionAgeMinutes: 30,
  },
  gasEfficiencyThreshold: 0.25,
  slippageTolerance: 0.005,
  autoCompound: true,
  dailyGasBudgetUsd: 50,
  minWalletBalanceEth: 0.005,
  rangeVolMultiplier: 1.5,
  minRangePct: 2,
  maxRangePct: 40,
  proposalTimeoutMinutes: 15,
  notificationWebhookUrl: '',
};

export const ENV = {
  simulationMode: (process.env.SIMULATION_MODE ?? 'true').toLowerCase() === 'true',
  port: Number(process.env.PORT ?? 8080),
  corsOrigin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  rpcUrl: process.env.RPC_URL ?? '',
  chainId: Number(process.env.CHAIN_ID ?? 42161),
  privateKey: process.env.AGENT_WALLET_PRIVATE_KEY ?? '',
  walletAddress: process.env.WALLET_ADDRESS ?? '',
  dbDriver: (process.env.DB_DRIVER ?? 'sqlite') as 'sqlite' | 'postgres',
  sqlitePath: process.env.SQLITE_PATH ?? './data/clm.db',
  databaseUrl: process.env.DATABASE_URL ?? '',
  coingeckoBase: process.env.COINGECKO_API_BASE ?? 'https://api.coingecko.com/api/v3',
};

export const TICK_SPACINGS: Record<number, number> = {
  100: 1,
  500: 10,
  3000: 60,
  10000: 200,
};
