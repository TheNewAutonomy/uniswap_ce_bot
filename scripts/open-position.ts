/**
 * Run-once deployment script: open the INITIAL Uniswap v3 position for the CLM
 * agent on Arbitrum One. The agent itself only monitors and rebalances existing
 * positions — this script creates the first one deliberately, under your control.
 *
 * Usage:
 *   tsx scripts/open-position.ts --pair ETH/USDC --notional 80 --range-pct 20 --slippage 1
 *     (prints a plan only — a DRY RUN by default)
 *
 *   tsx scripts/open-position.ts --pair ETH/USDC --notional 80 --range-pct 20 --slippage 1 --execute
 *     (actually wraps ETH, swaps to the target ratio, and mints the position)
 *
 * Requires in .env: SIMULATION_MODE=false, RPC_URL, AGENT_WALLET_PRIVATE_KEY.
 */
import { ENV } from '../agent/config.js';
import { DEFAULT_PAIRS } from '../agent/config.js';
import { OnchainMarket } from '../agent/chain.js';
import { nearestUsableTick, priceToTick, tickToPrice } from '../agent/range.js';

interface Args {
  pair: string;
  notional: number;
  rangePct: number;
  slippage: number;
  execute: boolean;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const notional = Number(get('--notional'));
  if (!Number.isFinite(notional) || notional <= 0) {
    throw new Error('Missing/invalid --notional <usd> (total USD to deploy).');
  }
  return {
    pair: get('--pair') ?? 'ETH/USDC',
    notional,
    rangePct: Number(get('--range-pct') ?? 20),
    slippage: Number(get('--slippage') ?? 1) / 100,
    execute: argv.includes('--execute'),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (ENV.simulationMode) {
    throw new Error('SIMULATION_MODE is true. Set SIMULATION_MODE=false in .env for live deployment.');
  }
  if (!ENV.privateKey) {
    throw new Error('AGENT_WALLET_PRIVATE_KEY is required to sign the mint transaction.');
  }

  const cfg = DEFAULT_PAIRS.find((p) => p.pair === args.pair);
  if (!cfg) {
    throw new Error(`Unknown pair "${args.pair}". Known: ${DEFAULT_PAIRS.map((p) => p.pair).join(', ')}`);
  }

  const market = new OnchainMarket();
  await market.init();

  const price = await market.getPrice(cfg.pair, DEFAULT_PAIRS);
  const currentTick = await market.getCurrentTick(cfg.pair, DEFAULT_PAIRS);

  // Symmetric range around the current price: rangePct is the FULL width.
  const half = args.rangePct / 100 / 2;
  const tickLower = nearestUsableTick(priceToTick(price * (1 - half), cfg.token0, cfg.token1), cfg.feeTier);
  const tickUpper = nearestUsableTick(priceToTick(price * (1 + half), cfg.token0, cfg.token1), cfg.feeTier);
  const priceLower = tickToPrice(tickLower, cfg.token0, cfg.token1);
  const priceUpper = tickToPrice(tickUpper, cfg.token0, cfg.token1);

  const portfolio = await market.getPortfolio(DEFAULT_PAIRS);

  console.log('─'.repeat(64));
  console.log(`CLM initial position — ${cfg.pair} (fee ${cfg.feeTier / 10_000}%)`);
  console.log('─'.repeat(64));
  console.log(`Wallet:            ${market.walletAddress}`);
  console.log(`Native ETH:        ${portfolio.nativeBalanceEth.toFixed(6)}`);
  for (const [sym, amt] of Object.entries(portfolio.tokenBalances)) {
    console.log(`  ${sym.padEnd(6)}:          ${amt}`);
  }
  console.log(`Current price:     ${price.toFixed(6)} ${cfg.token1.symbol}/${cfg.token0.symbol} (tick ${currentTick})`);
  console.log(`Target range:      [${priceLower.toFixed(6)}, ${priceUpper.toFixed(6)}]  ticks [${tickLower}, ${tickUpper}]  (~${args.rangePct}% wide)`);
  console.log(`Notional:          $${args.notional}`);
  console.log(`Slippage:          ${(args.slippage * 100).toFixed(2)}%`);
  console.log('─'.repeat(64));

  if (!args.execute) {
    console.log('DRY RUN — no transactions sent. Re-run with --execute to mint.');
    return;
  }

  console.log('Executing: wrap/swap to target ratio, then mint…');
  const pos = await market.openPosition({
    pairConfig: cfg,
    tickLower,
    tickUpper,
    notionalUsd: args.notional,
    slippageTolerance: args.slippage,
  });
  console.log(`✓ Minted position #${pos.tokenId}  liquidity=${pos.liquidity}`);
  console.log('The agent will now discover and manage this position on its next tick.');
}

main().catch((err) => {
  console.error('open-position failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
