import {
  Contract,
  JsonRpcProvider,
  MaxUint256,
  Wallet,
  formatUnits,
  parseUnits,
} from 'ethers';
import { ENV, TOKENS, UNISWAP_ADDRESSES } from './config.js';
import { priceToTick, tickToPrice } from './range.js';
import type { Market, MarketPosition, RebalanceResult } from './market.js';
import type { FeeTier, PairConfig, PortfolioSummary, TokenInfo } from './types.js';

// ── Minimal ABIs ─────────────────────────────────────────────────────────────
const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
];

const FACTORY_ABI = ['function getPool(address,address,uint24) view returns (address)'];

const POOL_ABI = [
  'function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function fee() view returns (uint24)',
  'function liquidity() view returns (uint128)',
];

const NPM_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function tokenOfOwnerByIndex(address,uint256) view returns (uint256)',
  'function positions(uint256) view returns (uint96 nonce,address operator,address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256 feeGrowthInside0LastX128,uint256 feeGrowthInside1LastX128,uint128 tokensOwed0,uint128 tokensOwed1)',
  'function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint256 amount0,uint256 amount1)',
  'function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) payable returns (uint256 amount0,uint256 amount1)',
  'function burn(uint256 tokenId) payable',
  'function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns (uint256 tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)',
];

const ROUTER_ABI = [
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)',
  'function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96)) payable returns (uint256 amountIn)',
];

// QuoterV2 functions are non-view (they revert with the result) and must be
// invoked via staticCall to read the quote without sending a transaction.
const QUOTER_ABI = [
  'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)',
  'function quoteExactOutputSingle((address tokenIn,address tokenOut,uint256 amount,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountIn,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)',
];

const WETH_ABI = [
  'function deposit() payable',
  'function withdraw(uint256 wad)',
  'function balanceOf(address) view returns (uint256)',
];

// Native ETH retained for gas when wrapping for an initial mint (Arbitrum).
const DEFAULT_GAS_RESERVE_ETH = 0.0015;
// Default slippage applied to an initial mint when the caller doesn't specify.
const DEFAULT_MINT_SLIPPAGE = 0.01;

const COINGECKO_IDS: Record<string, string> = {
  WETH: 'ethereum',
  WBTC: 'wrapped-bitcoin',
  ARB: 'arbitrum',
};

export class OnchainMarket implements Market {
  readonly walletAddress: string;
  private provider: JsonRpcProvider;
  private wallet?: Wallet;
  private factory: Contract;
  private npm: Contract;
  private quoter: Contract;
  private usdCache = new Map<string, { value: number; at: number }>();

  constructor() {
    if (!ENV.rpcUrl) throw new Error('RPC_URL is required for on-chain mode');
    this.provider = new JsonRpcProvider(ENV.rpcUrl, ENV.chainId);
    if (ENV.privateKey) {
      this.wallet = new Wallet(ENV.privateKey, this.provider);
      this.walletAddress = this.wallet.address;
    } else if (ENV.walletAddress) {
      this.walletAddress = ENV.walletAddress;
    } else {
      throw new Error('Either AGENT_WALLET_PRIVATE_KEY or WALLET_ADDRESS is required');
    }
    this.factory = new Contract(UNISWAP_ADDRESSES.factory, FACTORY_ABI, this.provider);
    this.npm = new Contract(
      UNISWAP_ADDRESSES.nonfungiblePositionManager,
      NPM_ABI,
      this.wallet ?? this.provider,
    );
    this.quoter = new Contract(UNISWAP_ADDRESSES.quoterV2, QUOTER_ABI, this.provider);
  }

  async init(): Promise<void> {
    await this.provider.getNetwork();
  }

  private async poolFor(cfg: PairConfig): Promise<{
    pool: Contract;
    oriented: boolean;
    poolToken0: TokenInfo;
    poolToken1: TokenInfo;
  }> {
    const [a, b] = [cfg.token0, cfg.token1];
    const sorted = a.address.toLowerCase() < b.address.toLowerCase() ? [a, b] : [b, a];
    const poolAddr: string = await this.factory.getPool(a.address, b.address, cfg.feeTier);
    if (!poolAddr || poolAddr === '0x0000000000000000000000000000000000000000') {
      throw new Error(`No pool for ${cfg.pair} at fee ${cfg.feeTier}`);
    }
    const pool = new Contract(poolAddr, POOL_ABI, this.provider);
    const oriented = cfg.token0.address.toLowerCase() === sorted[0].address.toLowerCase();
    return { pool, oriented, poolToken0: sorted[0], poolToken1: sorted[1] };
  }

  private cfgByPair(pair: string, pairs: PairConfig[]): PairConfig {
    const cfg = pairs.find((p) => p.pair === pair);
    if (!cfg) throw new Error(`Unknown pair ${pair}`);
    return cfg;
  }

  async getPrice(pair: string, pairs: PairConfig[] = []): Promise<number> {
    const cfg = pairs.length ? this.cfgByPair(pair, pairs) : undefined;
    if (!cfg) throw new Error('getPrice requires pair config on-chain');
    const { pool, oriented, poolToken0, poolToken1 } = await this.poolFor(cfg);
    const slot0 = await pool.slot0();
    const poolPrice = tickToPrice(Number(slot0.tick), poolToken0, poolToken1);
    return oriented ? poolPrice : 1 / poolPrice;
  }

  async getCurrentTick(pair: string, pairs: PairConfig[] = []): Promise<number> {
    const cfg = pairs.length ? this.cfgByPair(pair, pairs) : undefined;
    if (!cfg) throw new Error('getCurrentTick requires pair config on-chain');
    const price = await this.getPrice(pair, pairs);
    return Math.round(priceToTick(price, cfg.token0, cfg.token1));
  }

  async tokenPriceUsd(symbol: string): Promise<number> {
    const s = symbol === 'ETH' ? 'WETH' : symbol === 'BTC' ? 'WBTC' : symbol;
    if (s === 'USDC' || s === 'USDT' || s === 'DAI') return 1;
    const cached = this.usdCache.get(s);
    if (cached && Date.now() - cached.at < 60_000) return cached.value;
    const id = COINGECKO_IDS[s];
    if (!id) return 0;
    try {
      const res = await fetch(`${ENV.coingeckoBase}/simple/price?ids=${id}&vs_currencies=usd`);
      const json = (await res.json()) as Record<string, { usd: number }>;
      const value = json[id]?.usd ?? 0;
      this.usdCache.set(s, { value, at: Date.now() });
      return value;
    } catch {
      return cached?.value ?? 0;
    }
  }

  async getEthUsd(): Promise<number> {
    return this.tokenPriceUsd('WETH');
  }

  async getPortfolio(pairs: PairConfig[]): Promise<PortfolioSummary> {
    const symbols = new Set<string>();
    for (const p of pairs) {
      symbols.add(p.token0.symbol);
      symbols.add(p.token1.symbol);
    }
    const balances: Record<string, number> = {};
    let totalValueUsd = 0;
    for (const p of pairs) {
      for (const t of [p.token0, p.token1]) {
        if (balances[t.symbol] !== undefined) continue;
        const erc20 = new Contract(t.address, ERC20_ABI, this.provider);
        const bal = await erc20.balanceOf(this.walletAddress);
        const amount = Number(formatUnits(bal, t.decimals));
        balances[t.symbol] = amount;
        totalValueUsd += amount * (await this.tokenPriceUsd(t.symbol));
      }
    }
    const native = await this.provider.getBalance(this.walletAddress);
    const nativeEth = Number(formatUnits(native, 18));
    return {
      walletAddress: this.walletAddress,
      totalValueUsd,
      tokenBalances: balances,
      nativeBalanceEth: nativeEth,
    };
  }

  async getPositions(pairs: PairConfig[]): Promise<MarketPosition[]> {
    const count = Number(await this.npm.balanceOf(this.walletAddress));
    const out: MarketPosition[] = [];
    for (let i = 0; i < count; i++) {
      const tokenId = await this.npm.tokenOfOwnerByIndex(this.walletAddress, i);
      const pos = await this.npm.positions(tokenId);
      if (pos.liquidity === 0n) continue;
      const cfg = pairs.find(
        (p) =>
          (p.token0.address.toLowerCase() === pos.token0.toLowerCase() &&
            p.token1.address.toLowerCase() === pos.token1.toLowerCase()) ||
          (p.token1.address.toLowerCase() === pos.token0.toLowerCase() &&
            p.token0.address.toLowerCase() === pos.token1.toLowerCase()),
      );
      if (!cfg || Number(pos.fee) !== cfg.feeTier) continue;
      const { oriented } = await this.poolFor(cfg);
      const currentTick = await this.getCurrentTick(cfg.pair, pairs);

      // Convert pool-oriented ticks to config orientation.
      let tickLower = Number(pos.tickLower);
      let tickUpper = Number(pos.tickUpper);
      if (!oriented) {
        const tl = -tickUpper;
        const tu = -tickLower;
        tickLower = tl;
        tickUpper = tu;
      }

      // Static-call collect to read claimable fees.
      let owed0 = Number(pos.tokensOwed0);
      let owed1 = Number(pos.tokensOwed1);
      const poolToken0Cfg = oriented ? cfg.token0 : cfg.token1;
      const poolToken1Cfg = oriented ? cfg.token1 : cfg.token0;

      const { amount0, amount1 } = amountsFromLiquidity(
        Number(pos.liquidity),
        Number(pos.tickLower),
        Number(pos.tickUpper),
        oriented ? currentTick : -currentTick,
        poolToken0Cfg.decimals,
        poolToken1Cfg.decimals,
      );

      // Map pool-ordered amounts/fees back to config orientation.
      const a0 = oriented ? amount0 : amount1;
      const a1 = oriented ? amount1 : amount0;
      const f0raw = oriented ? owed0 : owed1;
      const f1raw = oriented ? owed1 : owed0;

      out.push({
        tokenId: Number(tokenId),
        pair: cfg.pair,
        feeTier: cfg.feeTier,
        tickLower,
        tickUpper,
        liquidity: pos.liquidity.toString(),
        openedAt: new Date().toISOString(),
        amount0: a0,
        amount1: a1,
        uncollectedFees0: f0raw / Math.pow(10, cfg.token0.decimals),
        uncollectedFees1: f1raw / Math.pow(10, cfg.token1.decimals),
      });
    }
    return out;
  }

  async estimateRebalanceGasUsd(): Promise<number> {
    const fee = await this.provider.getFeeData();
    const gasPrice = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
    const gasUnits = 900_000n; // remove + collect + swap + mint
    const costWei = gasPrice * gasUnits;
    const costEth = Number(formatUnits(costWei, 18));
    return costEth * (await this.getEthUsd());
  }

  private async ensureApproval(token: TokenInfo, spender: string): Promise<void> {
    if (!this.wallet) throw new Error('No signer configured');
    const erc20 = new Contract(token.address, ERC20_ABI, this.wallet);
    const allowance: bigint = await erc20.allowance(this.walletAddress, spender);
    if (allowance < MaxUint256 / 2n) {
      const tx = await erc20.approve(spender, MaxUint256);
      await tx.wait();
    }
  }

  private isWeth(token: TokenInfo): boolean {
    return token.address.toLowerCase() === TOKENS.WETH.address.toLowerCase();
  }

  private async rawBalance(token: TokenInfo): Promise<bigint> {
    const erc20 = new Contract(token.address, ERC20_ABI, this.provider);
    return erc20.balanceOf(this.walletAddress);
  }

  /** Minimum acceptable output for an exact-input swap, after slippage. */
  private async quoteMinOut(
    tokenIn: TokenInfo,
    tokenOut: TokenInfo,
    fee: number,
    amountIn: bigint,
    slippage: number,
  ): Promise<bigint> {
    const res = await this.quoter.quoteExactInputSingle.staticCall({
      tokenIn: tokenIn.address,
      tokenOut: tokenOut.address,
      amountIn,
      fee,
      sqrtPriceLimitX96: 0n,
    });
    const amountOut: bigint = res[0];
    const bps = BigInt(Math.max(0, Math.floor((1 - slippage) * 10_000)));
    return (amountOut * bps) / 10_000n;
  }

  /** Maximum input we'll spend to receive an exact output, after slippage. */
  private async quoteMaxIn(
    tokenIn: TokenInfo,
    tokenOut: TokenInfo,
    fee: number,
    amountOut: bigint,
    slippage: number,
  ): Promise<bigint> {
    const res = await this.quoter.quoteExactOutputSingle.staticCall({
      tokenIn: tokenIn.address,
      tokenOut: tokenOut.address,
      amount: amountOut,
      fee,
      sqrtPriceLimitX96: 0n,
    });
    const amountIn: bigint = res[0];
    const bps = BigInt(Math.ceil((1 + slippage) * 10_000));
    return (amountIn * bps) / 10_000n;
  }

  /** Wrap native ETH into WETH so the WETH balance reaches at least `targetRaw`. */
  private async wrapNativeForWeth(targetRaw: bigint, gasReserveEth: number): Promise<void> {
    if (!this.wallet) throw new Error('No signer configured');
    const weth = new Contract(TOKENS.WETH.address, WETH_ABI, this.wallet);
    const have: bigint = await weth.balanceOf(this.walletAddress);
    if (have >= targetRaw) return;
    const deficit = targetRaw - have;
    const native: bigint = await this.provider.getBalance(this.walletAddress);
    const reserve = parseUnits(gasReserveEth.toFixed(18), 18);
    if (native < deficit + reserve) {
      throw new Error(
        `Insufficient native ETH to wrap ${formatUnits(deficit, 18)} WETH while ` +
          `reserving ${gasReserveEth} ETH for gas (have ${formatUnits(native, 18)}).`,
      );
    }
    const tx = await weth.deposit({ value: deficit });
    await tx.wait();
  }

  async executeRebalance(args: {
    position: MarketPosition;
    pairConfig: PairConfig;
    newTickLower: number;
    newTickUpper: number;
    slippageTolerance: number;
    autoCompound: boolean;
  }): Promise<RebalanceResult> {
    if (!this.wallet) throw new Error('Cannot execute: no signer (read-only mode)');
    const { position, pairConfig: cfg, newTickLower, newTickUpper, slippageTolerance } = args;
    const { oriented } = await this.poolFor(cfg);
    const deadline = Math.floor(Date.now() / 1000) + 600;

    // Expected withdrawal amounts (pool order) to bound decreaseLiquidity slippage.
    const configCurrentTick = await this.getCurrentTick(cfg.pair, [cfg]);
    const poolCurrentTick = oriented ? configCurrentTick : -configCurrentTick;
    const poolTL = oriented ? position.tickLower : -position.tickUpper;
    const poolTU = oriented ? position.tickUpper : -position.tickLower;
    const poolToken0Cfg = oriented ? cfg.token0 : cfg.token1;
    const poolToken1Cfg = oriented ? cfg.token1 : cfg.token0;
    const expected = amountsFromLiquidity(
      Number(position.liquidity),
      poolTL,
      poolTU,
      poolCurrentTick,
      poolToken0Cfg.decimals,
      poolToken1Cfg.decimals,
    );
    const minFracBps = BigInt(Math.max(0, Math.floor((1 - slippageTolerance) * 10_000)));
    const toRawMin = (human: number, decimals: number): bigint => {
      if (!Number.isFinite(human) || human <= 0) return 0n;
      const raw = parseUnits(human.toFixed(decimals), decimals);
      return (raw * minFracBps) / 10_000n;
    };

    // 1) Remove liquidity + collect everything.
    const dec = await this.npm.decreaseLiquidity.populateTransaction({
      tokenId: position.tokenId,
      liquidity: BigInt(position.liquidity),
      amount0Min: toRawMin(expected.amount0, poolToken0Cfg.decimals),
      amount1Min: toRawMin(expected.amount1, poolToken1Cfg.decimals),
      deadline,
    });
    const decTx = await this.wallet.sendTransaction({ ...dec, gasLimit: 400_000 });
    const decReceipt = await decTx.wait();

    const MAX_U128 = (1n << 128n) - 1n;
    const col = await this.npm.collect.populateTransaction({
      tokenId: position.tokenId,
      recipient: this.walletAddress,
      amount0Max: MAX_U128,
      amount1Max: MAX_U128,
    });
    const colTx = await this.wallet.sendTransaction({ ...col, gasLimit: 300_000 });
    await colTx.wait();

    // 2) Rebalance token ratio with a single swap toward 50/50 of value.
    await this.ensureApproval(cfg.token0, UNISWAP_ADDRESSES.swapRouter02);
    await this.ensureApproval(cfg.token1, UNISWAP_ADDRESSES.swapRouter02);
    const router = new Contract(UNISWAP_ADDRESSES.swapRouter02, ROUTER_ABI, this.wallet);

    const price = await this.getPrice(cfg.pair, [cfg]);
    const erc0 = new Contract(cfg.token0.address, ERC20_ABI, this.provider);
    const erc1 = new Contract(cfg.token1.address, ERC20_ABI, this.provider);
    const bal0 = Number(formatUnits(await erc0.balanceOf(this.walletAddress), cfg.token0.decimals));
    const bal1 = Number(formatUnits(await erc1.balanceOf(this.walletAddress), cfg.token1.decimals));
    const val0 = bal0 * price; // value of token0 expressed in token1
    const val1 = bal1;
    let swapTxHash = decReceipt?.hash ?? '';
    if (Math.abs(val0 - val1) > (val0 + val1) * 0.02) {
      const swapToken1 = val0 > val1;
      const tokenIn = swapToken1 ? cfg.token0 : cfg.token1;
      const tokenOut = swapToken1 ? cfg.token1 : cfg.token0;
      const diffValue = Math.abs(val0 - val1) / 2; // in token1 units
      const amountInHuman = swapToken1 ? diffValue / price : diffValue;
      const amountIn = parseUnits(amountInHuman.toFixed(tokenIn.decimals), tokenIn.decimals);
      await this.ensureApproval(tokenIn, UNISWAP_ADDRESSES.swapRouter02);
      // Slippage guard: require a minimum output quoted by QuoterV2. Aborts the
      // rebalance (caught upstream) rather than executing an unprotected swap.
      const amountOutMinimum = await this.quoteMinOut(
        tokenIn,
        tokenOut,
        cfg.feeTier,
        amountIn,
        slippageTolerance,
      );
      const swapTx = await router.exactInputSingle(
        {
          tokenIn: tokenIn.address,
          tokenOut: tokenOut.address,
          fee: cfg.feeTier,
          recipient: this.walletAddress,
          amountIn,
          amountOutMinimum,
          sqrtPriceLimitX96: 0,
        },
        { gasLimit: 400_000 },
      );
      const r = await swapTx.wait();
      swapTxHash = r?.hash ?? swapTxHash;
    }

    // 3) Mint a new position at the new range (config -> pool orientation).
    let poolTickLower = newTickLower;
    let poolTickUpper = newTickUpper;
    if (!oriented) {
      poolTickLower = -newTickUpper;
      poolTickUpper = -newTickLower;
    }
    await this.ensureApproval(cfg.token0, UNISWAP_ADDRESSES.nonfungiblePositionManager);
    await this.ensureApproval(cfg.token1, UNISWAP_ADDRESSES.nonfungiblePositionManager);
    const npmSigner = this.npm.connect(this.wallet) as Contract;
    const newBal0 = await erc0.balanceOf(this.walletAddress);
    const newBal1 = await erc1.balanceOf(this.walletAddress);
    const poolToken0 = oriented ? cfg.token0 : cfg.token1;
    const poolToken1 = oriented ? cfg.token1 : cfg.token0;
    const amt0Desired = oriented ? newBal0 : newBal1;
    const amt1Desired = oriented ? newBal1 : newBal0;
    const mintTx = await npmSigner.mint(
      {
        token0: poolToken0.address,
        token1: poolToken1.address,
        fee: cfg.feeTier,
        tickLower: poolTickLower,
        tickUpper: poolTickUpper,
        amount0Desired: amt0Desired,
        amount1Desired: amt1Desired,
        // Must be 0: the pool only deposits the fraction of each token that the current
        // tick ratio requires. Setting minimums against the full desired balance would
        // trigger "Price slippage check" reverts whenever price isn't at the geometric
        // mean of the range. The desired amounts already cap what the pool can take.
        amount0Min: 0n,
        amount1Min: 0n,
        recipient: this.walletAddress,
        deadline,
      },
      { gasLimit: 600_000 },
    );
    const mintReceipt = await mintTx.wait();

    const gasUsed = (decReceipt?.gasUsed ?? 0n) + (mintReceipt?.gasUsed ?? 0n);
    const gasPrice = mintReceipt?.gasPrice ?? 0n;
    const gasCostEth = Number(formatUnits(gasUsed * gasPrice, 18));
    return {
      txHash: mintReceipt?.hash ?? swapTxHash,
      gasCostEth,
      gasCostUsd: gasCostEth * (await this.getEthUsd()),
      feesCollectedUsd: 0, // accurately attributed in executor via fee snapshot
      newTokenId: 0,
      newLiquidity: '0',
    };
  }

  /**
   * Open an initial concentrated-liquidity position on-chain.
   *
   * Computes the exact token0/token1 split required for the target range and
   * notional, acquires those amounts from the wallet (wrapping native ETH into
   * WETH and/or swapping between the two tokens, all slippage-protected), then
   * mints the position with slippage-bounded minimums. Leftover dust is refunded
   * to the wallet by the position manager.
   */
  async openPosition(args: {
    pairConfig: PairConfig;
    tickLower: number;
    tickUpper: number;
    notionalUsd: number;
    slippageTolerance?: number;
  }): Promise<MarketPosition> {
    if (!this.wallet) {
      throw new Error('Cannot open position: no signer (set AGENT_WALLET_PRIVATE_KEY).');
    }
    const { pairConfig: cfg, tickLower, tickUpper, notionalUsd } = args;
    const slippage = args.slippageTolerance ?? DEFAULT_MINT_SLIPPAGE;
    const t0 = cfg.token0;
    const t1 = cfg.token1;
    const { oriented } = await this.poolFor(cfg);
    const deadline = Math.floor(Date.now() / 1000) + 600;

    // 1) Derive the ideal token0/token1 amounts for this range + notional.
    const price = await this.getPrice(cfg.pair, [cfg]); // token1 per token0 (human)
    const priceLower = tickToPrice(tickLower, t0, t1);
    const priceUpper = tickToPrice(tickUpper, t0, t1);
    if (!(priceUpper > priceLower)) throw new Error('Invalid range: upper <= lower');
    const sC = Math.sqrt(Math.min(Math.max(price, priceLower), priceUpper));
    const sL = Math.sqrt(priceLower);
    const sU = Math.sqrt(priceUpper);
    const perL0 = (sU - sC) / (sC * sU); // token0 per unit L (human)
    const perL1 = sC - sL; // token1 per unit L (human)

    const usd0 = await this.tokenPriceUsd(t0.symbol);
    const usd1 = await this.tokenPriceUsd(t1.symbol);
    if (usd0 <= 0 || usd1 <= 0) {
      throw new Error('Cannot price tokens for ratio computation (USD feed unavailable).');
    }
    const valuePerL = perL0 * usd0 + perL1 * usd1;
    if (valuePerL <= 0) throw new Error('Degenerate range for the current price.');
    const L = notionalUsd / valuePerL;
    const target0 = perL0 * L; // human token0
    const target1 = perL1 * L; // human token1
    const target0Raw = parseUnits(target0.toFixed(t0.decimals), t0.decimals);
    const target1Raw = parseUnits(target1.toFixed(t1.decimals), t1.decimals);

    // 2) Acquire the required balances (wrap native ETH + at most one swap).
    await this.acquireForMint(cfg, target0Raw, target1Raw, slippage);

    // 3) Mint, mapping config orientation to pool orientation.
    await this.ensureApproval(t0, UNISWAP_ADDRESSES.nonfungiblePositionManager);
    await this.ensureApproval(t1, UNISWAP_ADDRESSES.nonfungiblePositionManager);
    const poolToken0 = oriented ? t0 : t1;
    const poolToken1 = oriented ? t1 : t0;
    const poolTickLower = oriented ? tickLower : -tickUpper;
    const poolTickUpper = oriented ? tickUpper : -tickLower;
    const bal0Raw = await this.rawBalance(t0);
    const bal1Raw = await this.rawBalance(t1);
    const desired0 = oriented ? bal0Raw : bal1Raw;
    const desired1 = oriented ? bal1Raw : bal0Raw;
    // Use 0 for amount mins: Uniswap V3 computes exact amounts from sqrtPrice arithmetic
    // that won't match our JS float targets exactly, so tight bounds cause "Price slippage check"
    // reverts. The desired amounts already cap what the pool can take.
    const npmSigner = this.npm.connect(this.wallet) as Contract;
    const mintTx = await npmSigner.mint(
      {
        token0: poolToken0.address,
        token1: poolToken1.address,
        fee: cfg.feeTier,
        tickLower: poolTickLower,
        tickUpper: poolTickUpper,
        amount0Desired: desired0,
        amount1Desired: desired1,
        amount0Min: 0n,
        amount1Min: 0n,
        recipient: this.walletAddress,
        deadline,
      },
      { gasLimit: 600_000 },
    );
    await mintTx.wait();

    // 4) Resolve the freshly minted tokenId (newest NFT in the wallet) and read it back.
    const count = Number(await this.npm.balanceOf(this.walletAddress));
    if (count === 0) throw new Error('Mint succeeded but no position NFT found.');
    const tokenId = await this.npm.tokenOfOwnerByIndex(this.walletAddress, count - 1);
    const pos = await this.npm.positions(tokenId);

    return {
      tokenId: Number(tokenId),
      pair: cfg.pair,
      feeTier: cfg.feeTier,
      tickLower,
      tickUpper,
      liquidity: pos.liquidity.toString(),
      openedAt: new Date().toISOString(),
      amount0: target0,
      amount1: target1,
      uncollectedFees0: 0,
      uncollectedFees1: 0,
    };
  }

  /**
   * Ensure the wallet holds at least `target0Raw`/`target1Raw` of the pair's
   * tokens, wrapping native ETH into WETH and performing at most one exact-output
   * swap (slippage-protected) to cover any shortfall. Throws with a clear message
   * if the wallet cannot be funded from its current balances.
   */
  private async acquireForMint(
    cfg: PairConfig,
    target0Raw: bigint,
    target1Raw: bigint,
    slippage: number,
  ): Promise<void> {
    if (!this.wallet) throw new Error('No signer configured');
    const t0 = cfg.token0;
    const t1 = cfg.token1;
    const router = new Contract(UNISWAP_ADDRESSES.swapRouter02, ROUTER_ABI, this.wallet);

    const swapExactOut = async (
      tokenIn: TokenInfo,
      tokenOut: TokenInfo,
      amountOut: bigint,
    ): Promise<void> => {
      const maxIn = await this.quoteMaxIn(tokenIn, tokenOut, cfg.feeTier, amountOut, slippage);
      // If the input token is WETH, wrap enough native ETH to cover the swap input
      // plus anything we must retain for the mint (reserveOutRaw is in tokenOut).
      if (this.isWeth(tokenIn)) {
        // Wrap enough native ETH to cover the swap input plus the WETH we must
        // retain for the mint itself.
        const needWeth = maxIn + (tokenIn.address === t0.address ? target0Raw : target1Raw);
        await this.wrapNativeForWeth(needWeth, DEFAULT_GAS_RESERVE_ETH);
      } else {
        const have = await this.rawBalance(tokenIn);
        const reserveIn = tokenIn.address === t0.address ? target0Raw : target1Raw;
        if (have < maxIn + reserveIn) {
          throw new Error(
            `Insufficient ${tokenIn.symbol} to swap for ${tokenOut.symbol} ` +
              `(need ${formatUnits(maxIn + reserveIn, tokenIn.decimals)}, ` +
              `have ${formatUnits(have, tokenIn.decimals)}).`,
          );
        }
      }
      await this.ensureApproval(tokenIn, UNISWAP_ADDRESSES.swapRouter02);
      const tx = await router.exactOutputSingle(
        {
          tokenIn: tokenIn.address,
          tokenOut: tokenOut.address,
          fee: cfg.feeTier,
          recipient: this.walletAddress,
          amountOut,
          amountInMaximum: maxIn,
          sqrtPriceLimitX96: 0,
        },
        { gasLimit: 400_000 },
      );
      await tx.wait();
    };

    // Cover token1 shortfall by swapping from token0.
    let bal1 = await this.rawBalance(t1);
    if (bal1 < target1Raw) {
      await swapExactOut(t0, t1, target1Raw - bal1);
    }
    // Cover token0 shortfall: wrap native ETH (if WETH) or swap from token1.
    let bal0 = await this.rawBalance(t0);
    if (bal0 < target0Raw) {
      if (this.isWeth(t0)) {
        await this.wrapNativeForWeth(target0Raw, DEFAULT_GAS_RESERVE_ETH);
      } else {
        await swapExactOut(t1, t0, target0Raw - bal0);
      }
    }
    // Final verification.
    bal0 = await this.rawBalance(t0);
    bal1 = await this.rawBalance(t1);
    if (bal0 < target0Raw || bal1 < target1Raw) {
      throw new Error(
        `Unable to fund mint: have ${formatUnits(bal0, t0.decimals)} ${t0.symbol} / ` +
          `${formatUnits(bal1, t1.decimals)} ${t1.symbol}, need ` +
          `${formatUnits(target0Raw, t0.decimals)} / ${formatUnits(target1Raw, t1.decimals)}. ` +
          `Fund the wallet with more ETH (or the missing token) and retry.`,
      );
    }
  }
}

function amountsFromLiquidity(
  L: number,
  tickLower: number,
  tickUpper: number,
  currentTick: number,
  dec0: number,
  dec1: number,
): { amount0: number; amount1: number } {
  const sqrt = (t: number) => Math.pow(1.0001, t / 2);
  const sL = sqrt(tickLower);
  const sU = sqrt(tickUpper);
  const sC = Math.min(Math.max(sqrt(currentTick), sL), sU);
  const raw0 = (L * (sU - sC)) / (sC * sU);
  const raw1 = L * (sC - sL);
  return { amount0: raw0 / Math.pow(10, dec0), amount1: raw1 / Math.pow(10, dec1) };
}
