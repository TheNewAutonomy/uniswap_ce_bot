import { SimulatedMarket } from '../agent/simulation.js';
import { DEFAULT_PAIRS } from '../agent/config.js';

async function main() {
  const m = new SimulatedMarket();
  await m.init();
  const cfg = DEFAULT_PAIRS[0];
  const tick = await m.getCurrentTick(cfg.pair, DEFAULT_PAIRS);
  const pos = await m.openPosition({
    pairConfig: cfg,
    tickLower: tick - 600,
    tickUpper: tick + 600,
    notionalUsd: 5000,
  });
  console.log('opened', pos.tokenId, 'value≈', (pos.amount0 * 3000 + pos.amount1).toFixed(2));

  // accrue some fees
  for (let i = 0; i < 50; i++) await m.advance(3600);
  const before = (await m.getPositions(DEFAULT_PAIRS))[0];
  console.log('fees after 50h:', before.uncollectedFees0.toFixed(6), before.uncollectedFees1.toFixed(4));

  const newTick = await m.getCurrentTick(cfg.pair, DEFAULT_PAIRS);
  const result = await m.executeRebalance({
    position: before,
    pairConfig: cfg,
    newTickLower: newTick - 400,
    newTickUpper: newTick + 400,
    slippageTolerance: 0.005,
    autoCompound: true,
  });
  console.log('rebalance result:', {
    tx: result.txHash.slice(0, 14) + '…',
    gasUsd: result.gasCostUsd.toFixed(2),
    feesUsd: result.feesCollectedUsd.toFixed(4),
    newTokenId: result.newTokenId,
  });
  const after = await m.getPositions(DEFAULT_PAIRS);
  console.log('positions after rebalance:', after.map((p) => `#${p.tokenId} [${p.tickLower},${p.tickUpper}]`).join(', '));
  console.log(after.length === 1 && after[0].tokenId !== before.tokenId ? 'PASS: position replaced' : 'FAIL');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
