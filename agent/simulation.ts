import { TOKENS } from './config.js';
import { priceToTick } from './range.js';
import type { Market, MarketPosition, RebalanceResult } from './market.js';
import type { FeeTier, PairConfig, PortfolioSummary, TokenInfo } from './types.js';

// Deterministic-ish PRNG so demo behaviour is reproducible per process start.
function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

interface SimPosition {
  tokenId: number;
  pair: string;
  feeTier: FeeTier;
  tickLower: number;
  tickUpper: number;
  liquidity: number; // raw L
  openedAt: number; // epoch ms
  fees0: number; // accrued uncollected fees (human units)
  fees1: number;
}

const YEAR_SECONDS = 365 * 24 * 3600;

export class SimulatedMarket implements Market {
  readonly walletAddress: string;
  private rng = mulberry32(0xc1c0ffee);
  private usd: Record<string, number> = {
    WETH: 3000,
    WBTC: 65000,
    ARB: 0.9,
    USDC: 1,
    USDT: 1,
  };
  // Annualised vol assumptions per token for the random walk.
  private tokenVol: Record<string, number> = {
    WETH: 0.6,
    WBTC: 0.55,
    ARB: 0.9,
    USDC: 0.0,
    USDT: 0.0,
  };
  private tokenDrift: Record<string, number> = {
    WETH: 0.05,
    WBTC: 0.05,
    ARB: -0.1,
    USDC: 0,
    USDT: 0,
  };
  private positions: SimPosition[] = [];
  private idle: Record<string, number> = { WETH: 0.5, USDC: 1500, USDT: 0, WBTC: 0, ARB: 0 };
  private nextTokenId = 100001;

  constructor(walletAddress?: string) {
    this.walletAddress =
      walletAddress || '0x5eED000000000000000000000000000000000A1b'; // demo address
  }

  async init(): Promise<void> {
    // nothing to do
  }

  private rawPrice(token0: TokenInfo, token1: TokenInfo): number {
    // token1 per token0 in human units = usd(token0)/usd(token1)
    return this.usd[token0.symbol] / this.usd[token1.symbol];
  }

  private findPair(pair: string, pairs?: PairConfig[]): { token0: TokenInfo; token1: TokenInfo } {
    const [a, b] = pair.split('/');
    const sym = (s: string) => (s === 'ETH' ? 'WETH' : s === 'BTC' ? 'WBTC' : s);
    const token0 = TOKENS[sym(a)] ?? TOKENS.WETH;
    const token1 = TOKENS[sym(b)] ?? TOKENS.USDC;
    return { token0, token1 };
  }

  async getPrice(pair: string, pairs: PairConfig[] = []): Promise<number> {
    const { token0, token1 } = this.findPair(pair, pairs);
    return this.rawPrice(token0, token1);
  }

  async getCurrentTick(pair: string, pairs: PairConfig[] = []): Promise<number> {
    const { token0, token1 } = this.findPair(pair, pairs);
    return Math.round(priceToTick(this.rawPrice(token0, token1), token0, token1));
  }

  async tokenPriceUsd(symbol: string): Promise<number> {
    const s = symbol === 'ETH' ? 'WETH' : symbol === 'BTC' ? 'WBTC' : symbol;
    return this.usd[s] ?? 0;
  }

  async getEthUsd(): Promise<number> {
    return this.usd.WETH;
  }

  // Uniswap v3 amounts from liquidity L and sqrt prices (raw units).
  private amountsFromLiquidity(
    L: number,
    tickLower: number,
    tickUpper: number,
    currentTick: number,
  ): { raw0: number; raw1: number } {
    const sqrt = (t: number) => Math.pow(1.0001, t / 2);
    const sL = sqrt(tickLower);
    const sU = sqrt(tickUpper);
    const sC = Math.min(Math.max(sqrt(currentTick), sL), sU);
    const raw0 = L * (sU - sC) / (sC * sU);
    const raw1 = L * (sC - sL);
    return { raw0, raw1 };
  }

  private positionAmounts(p: SimPosition): { amount0: number; amount1: number } {
    const { token0, token1 } = this.findPair(p.pair);
    const currentTick = Math.round(priceToTick(this.rawPrice(token0, token1), token0, token1));
    const { raw0, raw1 } = this.amountsFromLiquidity(
      p.liquidity,
      p.tickLower,
      p.tickUpper,
      currentTick,
    );
    return {
      amount0: raw0 / Math.pow(10, token0.decimals),
      amount1: raw1 / Math.pow(10, token1.decimals),
    };
  }

  async getPositions(pairs: PairConfig[]): Promise<MarketPosition[]> {
    return this.positions.map((p) => {
      const { token0, token1 } = this.findPair(p.pair, pairs);
      const { amount0, amount1 } = this.positionAmounts(p);
      return {
        tokenId: p.tokenId,
        pair: p.pair,
        feeTier: p.feeTier,
        tickLower: p.tickLower,
        tickUpper: p.tickUpper,
        liquidity: Math.round(p.liquidity).toString(),
        openedAt: new Date(p.openedAt).toISOString(),
        amount0,
        amount1,
        uncollectedFees0: p.fees0,
        uncollectedFees1: p.fees1,
      } satisfies MarketPosition;
    });
  }

  async getPortfolio(pairs: PairConfig[]): Promise<PortfolioSummary> {
    const balances: Record<string, number> = { ...this.idle };
    // Include underlying value of open positions in token balances.
    for (const p of this.positions) {
      const { token0, token1 } = this.findPair(p.pair, pairs);
      const { amount0, amount1 } = this.positionAmounts(p);
      balances[token0.symbol] = (balances[token0.symbol] ?? 0) + amount0 + p.fees0;
      balances[token1.symbol] = (balances[token1.symbol] ?? 0) + amount1 + p.fees1;
    }
    let totalValueUsd = 0;
    for (const [sym, amt] of Object.entries(balances)) {
      totalValueUsd += amt * (this.usd[sym] ?? 0);
    }
    return {
      walletAddress: this.walletAddress,
      totalValueUsd,
      tokenBalances: balances,
      nativeBalanceEth: this.idle.WETH ?? 0,
    };
  }

  async estimateRebalanceGasUsd(): Promise<number> {
    const gasEth = 0.0003 + this.rng() * 0.0003; // Arbitrum is cheap
    return gasEth * this.usd.WETH;
  }

  private liquidityForNotional(
    notionalUsd: number,
    tickLower: number,
    tickUpper: number,
    currentTick: number,
    token0: TokenInfo,
    token1: TokenInfo,
  ): number {
    const probe = this.amountsFromLiquidity(1e18, tickLower, tickUpper, currentTick);
    const valuePerProbe =
      (probe.raw0 / Math.pow(10, token0.decimals)) * this.usd[token0.symbol] +
      (probe.raw1 / Math.pow(10, token1.decimals)) * this.usd[token1.symbol];
    if (valuePerProbe <= 0) return 0;
    return (notionalUsd / valuePerProbe) * 1e18;
  }

  async openPosition(args: {
    pairConfig: PairConfig;
    tickLower: number;
    tickUpper: number;
    notionalUsd: number;
    slippageTolerance?: number;
  }): Promise<MarketPosition> {
    const { pairConfig, tickLower, tickUpper, notionalUsd } = args;
    const { token0, token1 } = this.findPair(pairConfig.pair, [pairConfig]);
    const currentTick = await this.getCurrentTick(pairConfig.pair);
    const L = this.liquidityForNotional(
      notionalUsd,
      tickLower,
      tickUpper,
      currentTick,
      token0,
      token1,
    );
    const pos: SimPosition = {
      tokenId: this.nextTokenId++,
      pair: pairConfig.pair,
      feeTier: pairConfig.feeTier,
      tickLower,
      tickUpper,
      liquidity: L,
      openedAt: Date.now(),
      fees0: 0,
      fees1: 0,
    };
    this.positions.push(pos);
    const { amount0, amount1 } = this.positionAmounts(pos);
    return {
      tokenId: pos.tokenId,
      pair: pos.pair,
      feeTier: pos.feeTier,
      tickLower,
      tickUpper,
      liquidity: Math.round(L).toString(),
      openedAt: new Date(pos.openedAt).toISOString(),
      amount0,
      amount1,
      uncollectedFees0: 0,
      uncollectedFees1: 0,
    };
  }

  async executeRebalance(args: {
    position: MarketPosition;
    pairConfig: PairConfig;
    newTickLower: number;
    newTickUpper: number;
    slippageTolerance: number;
    autoCompound: boolean;
  }): Promise<RebalanceResult> {
    const { position, pairConfig, newTickLower, newTickUpper, autoCompound } = args;
    const idx = this.positions.findIndex((p) => p.tokenId === position.tokenId);
    const old = idx >= 0 ? this.positions[idx] : undefined;
    const { token0, token1 } = this.findPair(pairConfig.pair, [pairConfig]);

    let removedValueUsd = 0;
    let feesUsd = 0;
    if (old) {
      const { amount0, amount1 } = this.positionAmounts(old);
      removedValueUsd =
        amount0 * this.usd[token0.symbol] + amount1 * this.usd[token1.symbol];
      feesUsd = old.fees0 * this.usd[token0.symbol] + old.fees1 * this.usd[token1.symbol];
      this.positions.splice(idx, 1);
    }

    const gasEth = 0.0004 + this.rng() * 0.0004;
    const gasUsd = gasEth * this.usd.WETH;
    const notional = removedValueUsd + (autoCompound ? feesUsd : 0);

    const newPos = await this.openPosition({
      pairConfig,
      tickLower: newTickLower,
      tickUpper: newTickUpper,
      notionalUsd: notional,
    });

    // If not compounding, fees become idle balance.
    if (!autoCompound && old) {
      this.idle[token0.symbol] = (this.idle[token0.symbol] ?? 0) + old.fees0;
      this.idle[token1.symbol] = (this.idle[token1.symbol] ?? 0) + old.fees1;
    }

    const txHash = '0x' + Array.from({ length: 64 }, () => Math.floor(this.rng() * 16).toString(16)).join('');
    return {
      txHash,
      gasCostEth: gasEth,
      gasCostUsd: gasUsd,
      feesCollectedUsd: feesUsd,
      newTokenId: newPos.tokenId,
      newLiquidity: newPos.liquidity,
    };
  }

  async advance(dtSeconds: number): Promise<void> {
    const dt = dtSeconds / YEAR_SECONDS;
    for (const sym of Object.keys(this.usd)) {
      const vol = this.tokenVol[sym] ?? 0;
      if (vol === 0) continue;
      const drift = this.tokenDrift[sym] ?? 0;
      const shock = Math.exp((drift - 0.5 * vol * vol) * dt + vol * Math.sqrt(dt) * gaussian(this.rng));
      this.usd[sym] *= shock;
    }
    // Accrue fees on in-range positions.
    for (const p of this.positions) {
      const { token0, token1 } = this.findPair(p.pair);
      const currentTick = Math.round(priceToTick(this.rawPrice(token0, token1), token0, token1));
      if (currentTick < p.tickLower || currentTick > p.tickUpper) continue;
      const { amount0, amount1 } = this.positionAmounts(p);
      // Approximate fee APR: pool turnover × fee rate, concentrated boost.
      const feeRate = p.feeTier / 1_000_000;
      const turnover = 250; // pool trades ~250× TVL per year
      const apr = feeRate * turnover; // e.g. 0.0005*250 = 12.5%
      p.fees0 += amount0 * apr * dt;
      p.fees1 += amount1 * apr * dt;
    }
  }
}
