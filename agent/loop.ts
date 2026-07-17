import * as db from './db.js';
import { calculateRange } from './range.js';
import { evaluateTriggers } from './triggers.js';
import {
  buildLivePositions,
  buildProposal,
  computeVolatility,
  isStablePair,
} from './position-manager.js';
import { executeRebalance } from './executor.js';
import { emitEvent, logEvent } from './socket-server.js';
import { ENV } from './config.js';
import type { Market } from './market.js';
import type {
  AgentSettings,
  LivePosition,
  OperatingMode,
  PairConfig,
  PortfolioSummary,
  RebalanceProposal,
} from './types.js';

export interface AgentStateSnapshot {
  status: AgentSettings['status'];
  mode: OperatingMode;
  positions: LivePosition[];
  portfolio: PortfolioSummary | null;
  pendingProposals: RebalanceProposal[];
  lastUpdated: string | null;
  setupComplete: boolean;
}

export class AgentRuntime {
  private market: Market;
  private timer: NodeJS.Timeout | null = null;
  private positions: LivePosition[] = [];
  private portfolio: PortfolioSummary | null = null;
  private lastUpdated: string | null = null;
  private lastSnapshotAt = 0;
  private running = false;
  private seedAttempted = false;

  constructor(market: Market) {
    this.market = market;
  }

  async start(): Promise<void> {
    await this.market.init();
    const settings = await db.getSettings();
    if (ENV.simulationMode) {
      await this.seedSimulationIfEmpty();
    }
    logEvent('info', `Agent started in ${ENV.simulationMode ? 'SIMULATION' : 'LIVE'} mode (${settings.mode}).`);
    emitEvent({ type: 'status', status: settings.status, timestamp: new Date().toISOString() });
    await this.scheduleNext(settings.tickIntervalSeconds);
    // Run an immediate first tick.
    void this.tick();
  }

  private async scheduleNext(seconds: number): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), Math.max(5, seconds) * 1000);
  }

  async getState(): Promise<AgentStateSnapshot> {
    const settings = await db.getSettings();
    const setupComplete = (await db.getSetting<boolean>('setup_complete')) ?? false;
    const pending = await db.getPendingProposals();
    return {
      status: settings.status,
      mode: settings.mode,
      positions: this.positions,
      portfolio: this.portfolio,
      pendingProposals: pending,
      lastUpdated: this.lastUpdated,
      setupComplete: setupComplete || this.positions.length > 0,
    };
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    let settings = await db.getSettings();
    try {
      if (settings.status === 'paused') {
        return;
      }
      const pairs = await db.getPairs();

      // Advance the simulated market (no-op on chain).
      if (this.market.advance) {
        await this.market.advance(settings.tickIntervalSeconds);
      }

      this.positions = await buildLivePositions(this.market, pairs, settings);
      this.portfolio = await this.market.getPortfolio(pairs);
      this.lastUpdated = new Date().toISOString();

      emitEvent({ type: 'positions', positions: this.positions, timestamp: this.lastUpdated });
      emitEvent({ type: 'portfolio', portfolio: this.portfolio, timestamp: this.lastUpdated });

      // Auto-seed: open an initial position when wallet has ETH but no position exists.
      if (this.positions.length === 0 && !ENV.simulationMode) {
        await this.maybeSeedLivePosition(pairs, settings);
        // Re-read positions in case seeding succeeded.
        this.positions = await buildLivePositions(this.market, pairs, settings);
      }

      await this.expireStaleProposals();
      await this.evaluateAndAct(pairs, settings);
      await this.maybeSnapshotWealth(pairs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logEvent('error', `Tick failed: ${msg}`);
      const s = await db.getSettings();
      if (s.status !== 'paused') {
        await db.saveSettings({ ...s, status: 'error' });
        emitEvent({ type: 'status', status: 'error', timestamp: new Date().toISOString() });
      }
    } finally {
      this.running = false;
      settings = await db.getSettings();
      await this.scheduleNext(settings.tickIntervalSeconds);
    }
  }

  /**
   * Opens an initial position when the wallet holds native ETH but no Uniswap v3
   * position exists yet. Uses 80% of spendable ETH (total minus gas reserve and
   * the configured minimum balance floor), capped at the pair's maxPositionUsd.
   * Skips silently if the spendable amount is below the pair's minPositionUsd.
   */
  private async maybeSeedLivePosition(pairs: PairConfig[], settings: AgentSettings): Promise<void> {
    if (this.seedAttempted) return;

    const portfolio = await this.market.getPortfolio(pairs);
    const ethPrice = await this.market.getEthUsd();
    // Transient price failure — retry next tick without locking the flag.
    if (!ethPrice || ethPrice <= 0) return;

    // Reserve ETH for gas (enough for ~4 Arbitrum transactions) plus the config floor.
    const GAS_RESERVE_ETH = 0.012;
    const spendableEth = Math.max(0, portfolio.nativeBalanceEth - settings.minWalletBalanceEth - GAS_RESERVE_ETH);

    // Include ERC-20 tokens already in the wallet (e.g. WETH + USDC left over from a
    // previous failed mint attempt) — portfolio.totalValueUsd captures these.
    const spendableUsd = spendableEth * ethPrice + portfolio.totalValueUsd;

    if (spendableUsd <= 0) {
      logEvent('warn', `Auto-seed waiting: no spendable funds in wallet (native ${portfolio.nativeBalanceEth.toFixed(4)} ETH + $${portfolio.totalValueUsd.toFixed(2)} tokens)`);
      return;
    }

    const cfg = pairs.find((p) => p.enabled);
    if (!cfg) return;

    const notionalUsd = Math.min(spendableUsd * 0.80, cfg.maxPositionUsd ?? Infinity);

    if (notionalUsd < (cfg.minPositionUsd ?? 10)) {
      logEvent('warn', `Auto-seed waiting: $${notionalUsd.toFixed(2)} deployable below pair minimum $${cfg.minPositionUsd ?? 10}`);
      return;
    }

    // Committed to attempting — mark so we don't loop endlessly if something later fails silently.
    this.seedAttempted = true;

    logEvent('info', `No positions found — auto-seeding ${cfg.pair} with $${notionalUsd.toFixed(2)} ($${portfolio.totalValueUsd.toFixed(2)} in tokens + ${spendableEth.toFixed(4)} ETH available)`);

    const vol24h = await computeVolatility(cfg.pair, 24);
    const currentTick = await this.market.getCurrentTick(cfg.pair, pairs);
    const currentPrice = await this.market.getPrice(cfg.pair, pairs);

    const range = calculateRange({
      currentTick,
      currentPrice,
      volatility24hPct: Math.max(vol24h, 4),
      trendBiasPct: 0,
      feeTier: cfg.feeTier,
      token0: cfg.token0,
      token1: cfg.token1,
      settings,
    });

    try {
      const pos = await this.market.openPosition({
        pairConfig: cfg,
        tickLower: range.tickLower,
        tickUpper: range.tickUpper,
        notionalUsd,
        slippageTolerance: settings.slippageTolerance,
      });
      logEvent('info', `Auto-seed complete: ${cfg.pair} position #${pos.tokenId} opened at range [$${range.priceLower.toFixed(2)}, $${range.priceUpper.toFixed(2)}]`);
      emitEvent({ type: 'status', status: 'running', timestamp: new Date().toISOString() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logEvent('error', `Auto-seed failed for ${cfg.pair}: ${msg}`);
      // Reset flag so a transient error (e.g. RPC blip) retries next tick.
      this.seedAttempted = false;
    }
  }

  private async evaluateAndAct(pairs: PairConfig[], settings: AgentSettings): Promise<void> {
    const pending = await db.getPendingProposals();
    const pendingPairs = new Set(pending.map((p) => p.pair));

    for (const position of this.positions) {
      const cfg = pairs.find((c) => c.pair === position.pair && c.enabled);
      if (!cfg) continue;
      if (pendingPairs.has(position.pair)) continue; // already awaiting decision

      const vol24h = await computeVolatility(cfg.pair, 24);
      const vol1h = await computeVolatility(cfg.pair, 1);
      const hit = evaluateTriggers({
        position,
        settings,
        volatility1hPct: vol1h,
        volatility24hPct: vol24h,
      });
      if (!hit) continue;

      const proposalData = await buildProposal({
        market: this.market,
        position,
        cfg,
        pairs,
        settings,
        reason: hit.reason,
      });

      if (settings.mode === 'AUTONOMOUS') {
        const proposal: RebalanceProposal = { ...proposalData, id: -1 };
        await executeRebalance({
          market: this.market,
          position,
          cfg,
          pairs,
          settings,
          proposal,
          enforceDailyBudget: true,
        });
      } else {
        const created = await db.insertProposal(proposalData);
        pendingPairs.add(position.pair);
        emitEvent({
          type: 'proposal_new',
          proposal: created,
          timestamp: new Date().toISOString(),
        });
        logEvent('info', `Proposal #${created.id} created for ${cfg.pair} (${hit.reason}): ${hit.detail}`);
      }
    }
  }

  private async expireStaleProposals(): Promise<void> {
    const pending = await db.getPendingProposals();
    const now = Date.now();
    for (const p of pending) {
      if (new Date(p.expiresAt).getTime() <= now) {
        await db.updateProposalStatus(p.id, 'expired', new Date().toISOString());
        await db.insertRebalanceEvent({
          timestamp: new Date().toISOString(),
          pair: p.pair,
          triggerReason: p.triggerReason,
          action: 'rebalance',
          oldTickLower: p.currentTickLower,
          oldTickUpper: p.currentTickUpper,
          newTickLower: p.proposedTickLower,
          newTickUpper: p.proposedTickUpper,
          gasCostEth: 0,
          gasCostUsd: 0,
          feesCollectedUsd: 0,
          txHash: null,
          status: 'expired',
        });
        emitEvent({
          type: 'proposal_resolved',
          proposal: { ...p, status: 'expired', resolvedAt: new Date().toISOString() },
          timestamp: new Date().toISOString(),
        });
        logEvent('warn', `Proposal #${p.id} (${p.pair}) expired.`);
      }
    }
  }

  async approveProposal(id: number): Promise<{ ok: boolean; reason?: string }> {
    const proposal = await db.getProposal(id);
    if (!proposal || proposal.status !== 'pending') {
      return { ok: false, reason: 'Proposal not found or already resolved' };
    }
    const pairs = await db.getPairs();
    const settings = await db.getSettings();
    const cfg = pairs.find((c) => c.pair === proposal.pair);
    const position = this.positions.find((p) => p.pair === proposal.pair);
    if (!cfg || !position) return { ok: false, reason: 'No matching active position' };

    await db.updateProposalStatus(id, 'approved', new Date().toISOString());
    emitEvent({
      type: 'proposal_resolved',
      proposal: { ...proposal, status: 'approved', resolvedAt: new Date().toISOString() },
      timestamp: new Date().toISOString(),
    });
    const result = await executeRebalance({
      market: this.market,
      position,
      cfg,
      pairs,
      settings,
      proposal,
      enforceDailyBudget: false,
    });
    return { ok: result.ok, reason: result.reason };
  }

  async rejectProposal(id: number): Promise<{ ok: boolean; reason?: string }> {
    const proposal = await db.getProposal(id);
    if (!proposal || proposal.status !== 'pending') {
      return { ok: false, reason: 'Proposal not found or already resolved' };
    }
    await db.updateProposalStatus(id, 'rejected', new Date().toISOString());
    await db.insertRebalanceEvent({
      timestamp: new Date().toISOString(),
      pair: proposal.pair,
      triggerReason: proposal.triggerReason,
      action: 'rebalance',
      oldTickLower: proposal.currentTickLower,
      oldTickUpper: proposal.currentTickUpper,
      newTickLower: proposal.proposedTickLower,
      newTickUpper: proposal.proposedTickUpper,
      gasCostEth: 0,
      gasCostUsd: 0,
      feesCollectedUsd: 0,
      txHash: null,
      status: 'rejected',
    });
    emitEvent({
      type: 'proposal_resolved',
      proposal: { ...proposal, status: 'rejected', resolvedAt: new Date().toISOString() },
      timestamp: new Date().toISOString(),
    });
    logEvent('info', `Proposal #${id} (${proposal.pair}) rejected by operator.`);
    return { ok: true };
  }

  async setMode(mode: OperatingMode): Promise<void> {
    const settings = await db.getSettings();
    await db.saveSettings({ ...settings, mode });
    emitEvent({ type: 'mode', mode, timestamp: new Date().toISOString() });
    logEvent('info', `Operating mode switched to ${mode}.`);
  }

  async setStatus(status: AgentSettings['status']): Promise<void> {
    const settings = await db.getSettings();
    await db.saveSettings({ ...settings, status });
    emitEvent({ type: 'status', status, timestamp: new Date().toISOString() });
  }

  private async maybeSnapshotWealth(pairs: PairConfig[]): Promise<void> {
    const now = Date.now();
    // Hourly snapshots (more frequent in simulation for a livelier chart).
    const interval = ENV.simulationMode ? 60 * 1000 : 3600 * 1000;
    if (now - this.lastSnapshotAt < interval) return;
    this.lastSnapshotAt = now;
    if (!this.portfolio) return;

    // Total portfolio = loose wallet tokens + value locked in active LP positions.
    const lpValueUsd = this.positions.reduce((s, p) => s + (p.valueUsd ?? 0), 0);
    const totalValueUsd = this.portfolio.totalValueUsd + lpValueUsd;

    // Hold baseline: set once from the wallet balances at the time of first LP deposit
    // so the chart compares "deployed to LP" vs "held those same tokens".
    // If no baseline exists yet but we have LP positions, derive it from the LP token
    // amounts plus whatever remains in the wallet (best approximation at this point).
    let baseline = await db.getSetting<Record<string, number>>('hold_baseline');
    if (!baseline) {
      // Seed baseline from actual wallet tokens; LP amounts will be approximated next cycle
      baseline = { ...this.portfolio.tokenBalances };
      // Add LP constituent tokens so the hold comparison reflects deployed capital
      for (const pos of this.positions) {
        // amount0 / amount1 fields are in human units (already decimal-adjusted)
        // We store them as the LP's underlying tokens for the hold comparison
        const cfg = pairs.find((p) => p.pair === pos.pair);
        if (cfg) {
          baseline[cfg.token0.symbol] = (baseline[cfg.token0.symbol] ?? 0) + (pos as any).amount0;
          baseline[cfg.token1.symbol] = (baseline[cfg.token1.symbol] ?? 0) + (pos as any).amount1;
        }
      }
      await db.setSetting('hold_baseline', baseline);
    }
    let holdValueUsd = 0;
    for (const [sym, amt] of Object.entries(baseline)) {
      holdValueUsd += amt * (await this.market.tokenPriceUsd(sym));
    }
    await db.insertWealthSnapshot({
      timestamp: new Date().toISOString(),
      totalValueUsd,
      holdValueUsd,
      tokenBalances: this.portfolio.tokenBalances,
    });
  }

  private async seedSimulationIfEmpty(): Promise<void> {
    const existing = await this.market.getPositions(await db.getPairs());
    if (existing.length > 0) return;
    const pairs = await db.getPairs();
    const settings = await db.getSettings();
    const enabled = pairs.filter((p) => p.enabled);

    // Backfill 24h of price history so charts and volatility have data.
    for (const cfg of enabled) {
      const price = await this.market.getPrice(cfg.pair, pairs);
      const points = 144; // every 10 min over 24h
      for (let i = points; i >= 0; i--) {
        const t = new Date(Date.now() - i * 10 * 60 * 1000).toISOString();
        const noise = 1 + (Math.sin(i / 6) * 0.01 + (Math.random() - 0.5) * 0.01);
        await db.insertPriceSnapshot(cfg.pair, price * noise, t);
      }
    }

    // Open one centred position per enabled pair.
    for (const cfg of enabled) {
      const currentTick = await this.market.getCurrentTick(cfg.pair, pairs);
      const currentPrice = await this.market.getPrice(cfg.pair, pairs);
      const vol = await computeVolatility(cfg.pair, 24);
      const range = calculateRange({
        currentTick,
        currentPrice,
        volatility24hPct: Math.max(vol, 6),
        trendBiasPct: 0,
        feeTier: cfg.feeTier,
        token0: cfg.token0,
        token1: cfg.token1,
        settings,
        rangeWidthMultiplier: cfg.rangeWidthMultiplier ?? 1,
      });
      await this.market.openPosition({
        pairConfig: cfg,
        tickLower: range.tickLower,
        tickUpper: range.tickUpper,
        notionalUsd: 5000,
      });
      logEvent('info', `Seeded simulated ${cfg.pair} position at ticks [${range.tickLower}, ${range.tickUpper}].`);
    }
    await db.setSetting('setup_complete', true);
  }
}
