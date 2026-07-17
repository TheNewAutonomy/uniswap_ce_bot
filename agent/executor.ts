import * as db from './db.js';
import { logEvent, emitEvent } from './socket-server.js';
import type { Market } from './market.js';
import type {
  AgentSettings,
  LivePosition,
  PairConfig,
  RebalanceProposal,
  RebalanceStatus,
} from './types.js';

export interface ExecutionDecision {
  ok: boolean;
  status: RebalanceStatus;
  reason?: string;
}

/** Sum of gas (USD) spent on executed rebalances since UTC midnight. */
export async function gasSpentTodayUsd(): Promise<number> {
  const events = await db.getRebalanceEvents(1000);
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  return events
    .filter((e) => e.status === 'executed' && new Date(e.timestamp) >= startOfDay)
    .reduce((sum, e) => sum + e.gasCostUsd, 0);
}

/** Pre-flight safety checks shared by supervised + autonomous execution. */
export async function preflight(args: {
  market: Market;
  proposal: Pick<RebalanceProposal, 'triggerReason' | 'estimatedGasUsd' | 'estimatedFeesCapturedUsd'>;
  settings: AgentSettings;
  pairs: PairConfig[];
  enforceDailyBudget: boolean;
}): Promise<ExecutionDecision> {
  const { market, proposal, settings, pairs, enforceDailyBudget } = args;

  // 1) Minimum wallet balance (protect against gas drain).
  const portfolio = await market.getPortfolio(pairs);
  const gasEth = proposal.estimatedGasUsd / (await market.getEthUsd() || 1);
  if (portfolio.nativeBalanceEth - gasEth < settings.minWalletBalanceEth) {
    return {
      ok: false,
      status: 'skipped_gas',
      reason: `Wallet ETH ${portfolio.nativeBalanceEth.toFixed(4)} would fall below minimum ${settings.minWalletBalanceEth}`,
    };
  }

  // 2) Daily gas budget circuit breaker (autonomous mode).
  if (enforceDailyBudget) {
    const spent = await gasSpentTodayUsd();
    if (spent + proposal.estimatedGasUsd > settings.dailyGasBudgetUsd) {
      return {
        ok: false,
        status: 'skipped_gas',
        reason: `Daily gas budget reached ($${spent.toFixed(2)} + $${proposal.estimatedGasUsd.toFixed(2)} > $${settings.dailyGasBudgetUsd})`,
      };
    }
  }

  // 3) Gas efficiency: skip if gas > X% of accrued fees (except when out of range).
  if (proposal.triggerReason !== 'range_exit') {
    const fees = proposal.estimatedFeesCapturedUsd;
    if (fees > 0 && proposal.estimatedGasUsd > settings.gasEfficiencyThreshold * fees) {
      return {
        ok: false,
        status: 'skipped_gas',
        reason: `Gas $${proposal.estimatedGasUsd.toFixed(2)} > ${(settings.gasEfficiencyThreshold * 100).toFixed(0)}% of fees $${fees.toFixed(2)}`,
      };
    }
  }

  return { ok: true, status: 'executed' };
}

/** Execute an approved/triggered rebalance, logging the outcome to the DB. */
export async function executeRebalance(args: {
  market: Market;
  position: LivePosition;
  cfg: PairConfig;
  pairs: PairConfig[];
  settings: AgentSettings;
  proposal: RebalanceProposal;
  enforceDailyBudget: boolean;
}): Promise<ExecutionDecision> {
  const { market, position, cfg, pairs, settings, proposal, enforceDailyBudget } = args;

  const decision = await preflight({ market, proposal, settings, pairs, enforceDailyBudget });
  if (!decision.ok) {
    await db.insertRebalanceEvent({
      timestamp: new Date().toISOString(),
      pair: cfg.pair,
      triggerReason: proposal.triggerReason,
      action: 'rebalance',
      oldTickLower: position.tickLower,
      oldTickUpper: position.tickUpper,
      newTickLower: proposal.proposedTickLower,
      newTickUpper: proposal.proposedTickUpper,
      gasCostEth: 0,
      gasCostUsd: 0,
      feesCollectedUsd: 0,
      txHash: null,
      status: decision.status,
    });
    logEvent('warn', `Rebalance skipped (${cfg.pair}): ${decision.reason}`);
    return decision;
  }

  try {
    const marketPos = (await market.getPositions(pairs)).find(
      (p) => p.tokenId === position.tokenId,
    );
    if (!marketPos) throw new Error(`Position ${position.tokenId} not found`);

    logEvent('info', `Executing rebalance for ${cfg.pair} (${proposal.triggerReason})…`);
    const result = await market.executeRebalance({
      position: marketPos,
      pairConfig: cfg,
      newTickLower: proposal.proposedTickLower,
      newTickUpper: proposal.proposedTickUpper,
      slippageTolerance: settings.slippageTolerance,
      autoCompound: settings.autoCompound,
    });

    await db.closePosition(position.tokenId, new Date().toISOString());
    await db.insertRebalanceEvent({
      timestamp: new Date().toISOString(),
      pair: cfg.pair,
      triggerReason: proposal.triggerReason,
      action: 'rebalance',
      oldTickLower: position.tickLower,
      oldTickUpper: position.tickUpper,
      newTickLower: proposal.proposedTickLower,
      newTickUpper: proposal.proposedTickUpper,
      gasCostEth: result.gasCostEth,
      gasCostUsd: result.gasCostUsd,
      feesCollectedUsd: result.feesCollectedUsd,
      txHash: result.txHash,
      status: 'executed',
    });

    emitEvent({
      type: 'rebalance',
      pair: cfg.pair,
      message: `Rebalanced ${cfg.pair} → ticks [${proposal.proposedTickLower}, ${proposal.proposedTickUpper}], gas $${result.gasCostUsd.toFixed(2)}, fees $${result.feesCollectedUsd.toFixed(2)}`,
      timestamp: new Date().toISOString(),
    });
    logEvent('info', `Rebalance complete for ${cfg.pair} (tx ${result.txHash.slice(0, 10)}…)`);
    await maybeNotify(settings, `Rebalanced ${cfg.pair}. Gas $${result.gasCostUsd.toFixed(2)}.`);
    return { ok: true, status: 'executed' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logEvent('error', `Rebalance failed for ${cfg.pair}: ${msg}`);
    await db.insertRebalanceEvent({
      timestamp: new Date().toISOString(),
      pair: cfg.pair,
      triggerReason: proposal.triggerReason,
      action: 'rebalance',
      oldTickLower: position.tickLower,
      oldTickUpper: position.tickUpper,
      newTickLower: proposal.proposedTickLower,
      newTickUpper: proposal.proposedTickUpper,
      gasCostEth: 0,
      gasCostUsd: 0,
      feesCollectedUsd: 0,
      txHash: null,
      status: 'skipped_gas',
    });
    return { ok: false, status: 'skipped_gas', reason: msg };
  }
}

async function maybeNotify(settings: AgentSettings, message: string): Promise<void> {
  if (!settings.notificationWebhookUrl) return;
  try {
    await fetch(settings.notificationWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: `[CLM Agent] ${message}` }),
    });
  } catch {
    // best-effort
  }
}
