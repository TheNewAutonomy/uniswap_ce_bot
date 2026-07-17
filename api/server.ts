import express, { type Express, type Request, type Response } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import * as db from '../agent/db.js';
import { ENV, DEFAULT_PAIRS, TOKENS } from '../agent/config.js';
import type { AgentRuntime } from '../agent/loop.js';
import type { AgentSettings, PairConfig } from '../agent/types.js';

const feeTierSchema = z.union([
  z.literal(100),
  z.literal(500),
  z.literal(3000),
  z.literal(10000),
]);

const triggersSchema = z.object({
  proximityPct: z.number().min(0).max(100),
  volSpikeMultiplier: z.number().min(1).max(20),
  feeHarvestUsd: z.number().min(0),
  timeBasedHours: z.number().min(0).max(720),
});

const settingsSchema = z.object({
  rpcUrl: z.string().url().or(z.literal('')),
  tickIntervalSeconds: z.number().int().min(5).max(3600),
  triggers: triggersSchema,
  gasEfficiencyThreshold: z.number().min(0).max(10),
  slippageTolerance: z.number().min(0).max(0.5),
  autoCompound: z.boolean(),
  dailyGasBudgetUsd: z.number().min(0),
  minWalletBalanceEth: z.number().min(0),
  rangeVolMultiplier: z.number().min(0.1).max(10),
  minRangePct: z.number().min(0.1).max(100),
  maxRangePct: z.number().min(0.1).max(200),
  proposalTimeoutMinutes: z.number().min(1).max(1440),
  notificationWebhookUrl: z.string().url().or(z.literal('')),
});

const tokenSchema = z.object({
  symbol: z.string().min(1).max(12),
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  decimals: z.number().int().min(0).max(36),
});

const pairSchema = z.object({
  pair: z.string().min(1).max(20),
  token0: tokenSchema,
  token1: tokenSchema,
  feeTier: feeTierSchema,
  rangeWidthMultiplier: z.number().min(0.1).max(10).optional(),
  minPositionUsd: z.number().min(0).optional(),
  maxPositionUsd: z.number().min(0).optional(),
  enabled: z.boolean(),
});

export function createApiServer(runtime: AgentRuntime): Express {
  const app = express();
  app.use(cors({ origin: ENV.corsOrigin }));
  app.use(express.json({ limit: '256kb' }));

  // Rate limit the local API to mitigate abuse if the port is exposed.
  app.use(
    '/api',
    rateLimit({ windowMs: 60_000, max: 300, standardHeaders: true, legacyHeaders: false }),
  );

  const wrap =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response) => {
      fn(req, res).catch((err) => {
        console.error('API error:', err);
        res.status(500).json({ error: err instanceof Error ? err.message : 'Internal error' });
      });
    };

  app.get('/api/health', (_req, res) => res.json({ ok: true, simulation: ENV.simulationMode }));

  app.get(
    '/api/state',
    wrap(async (_req, res) => {
      const state = await runtime.getState();
      res.json({ ...state, simulation: ENV.simulationMode });
    }),
  );

  app.get(
    '/api/positions',
    wrap(async (_req, res) => {
      const state = await runtime.getState();
      res.json(state.positions);
    }),
  );

  app.get(
    '/api/history',
    wrap(async (req, res) => {
      const pair = req.query.pair as string | undefined;
      const action = req.query.action as string | undefined;
      const from = req.query.from as string | undefined;
      const to = req.query.to as string | undefined;
      let events = await db.getRebalanceEvents(1000);
      if (pair) events = events.filter((e) => e.pair === pair);
      if (action) events = events.filter((e) => e.action === action);
      if (from) events = events.filter((e) => new Date(e.timestamp) >= new Date(from));
      if (to) events = events.filter((e) => new Date(e.timestamp) <= new Date(to));
      res.json(events);
    }),
  );

  app.get(
    '/api/proposals',
    wrap(async (_req, res) => {
      res.json(await db.getPendingProposals());
    }),
  );

  app.get(
    '/api/proposals/history',
    wrap(async (_req, res) => {
      res.json(await db.getProposals(200));
    }),
  );

  app.post(
    '/api/proposals/:id/approve',
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Invalid id' });
        return;
      }
      const result = await runtime.approveProposal(id);
      res.status(result.ok ? 200 : 409).json(result);
    }),
  );

  app.post(
    '/api/proposals/:id/reject',
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Invalid id' });
        return;
      }
      const result = await runtime.rejectProposal(id);
      res.status(result.ok ? 200 : 409).json(result);
    }),
  );

  app.get(
    '/api/analytics/wealth',
    wrap(async (req, res) => {
      const range = (req.query.range as string) ?? 'all';
      const since = rangeToIso(range);
      const snapshots = await db.getWealthSnapshots(since);
      res.json(snapshots);
    }),
  );

  app.get(
    '/api/analytics/fees',
    wrap(async (req, res) => {
      const range = (req.query.range as string) ?? '30d';
      const since = rangeToIso(range);
      const events = await db.getRebalanceEvents(2000);
      const filtered = events.filter(
        (e) => e.status === 'executed' && (!since || new Date(e.timestamp) >= new Date(since)),
      );
      const byDay = new Map<string, number>();
      for (const e of filtered) {
        const day = e.timestamp.slice(0, 10);
        byDay.set(day, (byDay.get(day) ?? 0) + e.feesCollectedUsd);
      }
      let cumulative = 0;
      const series = Array.from(byDay.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([day, fees]) => {
          cumulative += fees;
          return { day, fees, cumulative };
        });
      res.json(series);
    }),
  );

  app.get(
    '/api/analytics/summary',
    wrap(async (_req, res) => {
      const events = await db.getRebalanceEvents(5000);
      const executed = events.filter((e) => e.status === 'executed');
      const totalFees = executed.reduce((s, e) => s + e.feesCollectedUsd, 0);
      const totalGas = executed.reduce((s, e) => s + e.gasCostUsd, 0);
      const byPair = new Map<string, number>();
      for (const e of executed) byPair.set(e.pair, (byPair.get(e.pair) ?? 0) + e.feesCollectedUsd);
      let bestPair = '—';
      let bestFees = -1;
      for (const [pair, fees] of byPair) {
        if (fees > bestFees) {
          bestFees = fees;
          bestPair = pair;
        }
      }
      const state = await runtime.getState();
      const avgInRange =
        state.positions.length > 0
          ? (state.positions.filter((p) => p.inRange).length / state.positions.length) * 100
          : 0;
      const ilUsd = state.positions.reduce((s, p) => s + p.ilEstimate * p.valueUsd, 0);
      res.json({
        totalFeesUsd: totalFees,
        totalGasUsd: totalGas,
        netProfitUsd: totalFees - totalGas + ilUsd,
        bestPair,
        avgInRangePct: avgInRange,
        rebalanceCount: executed.length,
      });
    }),
  );

  app.get(
    '/api/prices',
    wrap(async (req, res) => {
      const pair = (req.query.pair as string) ?? DEFAULT_PAIRS[0].pair;
      const range = (req.query.range as string) ?? '24h';
      const since = rangeToIso(range) ?? new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const prices = await db.getPriceHistory(pair, since);
      const events = (await db.getRebalanceEvents(1000)).filter(
        (e) => e.pair === pair && new Date(e.timestamp) >= new Date(since),
      );
      const positions = (await db.getAllPositions()).filter((p) => p.pair === pair);
      res.json({ prices, rebalances: events, positions });
    }),
  );

  app.get(
    '/api/settings',
    wrap(async (_req, res) => {
      const settings = await db.getSettings();
      res.json(settings);
    }),
  );

  app.post(
    '/api/settings',
    wrap(async (req, res) => {
      const parsed = settingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings', details: parsed.error.flatten() });
        return;
      }
      const current = await db.getSettings();
      const next: AgentSettings = { ...current, ...parsed.data };
      await db.saveSettings(next);
      res.json(next);
    }),
  );

  app.get(
    '/api/pairs',
    wrap(async (_req, res) => {
      res.json({ pairs: await db.getPairs(), knownTokens: TOKENS });
    }),
  );

  app.post(
    '/api/pairs',
    wrap(async (req, res) => {
      const parsed = z.array(pairSchema).safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid pairs', details: parsed.error.flatten() });
        return;
      }
      await db.savePairs(parsed.data as PairConfig[]);
      res.json(parsed.data);
    }),
  );

  app.post(
    '/api/mode',
    wrap(async (req, res) => {
      const parsed = z.object({ mode: z.enum(['SUPERVISED', 'AUTONOMOUS']) }).safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid mode' });
        return;
      }
      await runtime.setMode(parsed.data.mode);
      res.json({ mode: parsed.data.mode });
    }),
  );

  app.post(
    '/api/status',
    wrap(async (req, res) => {
      const parsed = z
        .object({ status: z.enum(['running', 'paused']) })
        .safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid status' });
        return;
      }
      await runtime.setStatus(parsed.data.status);
      res.json({ status: parsed.data.status });
    }),
  );

  app.post(
    '/api/setup',
    wrap(async (req, res) => {
      const parsed = z
        .object({
          rpcUrl: z.string().url().or(z.literal('')),
          walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).or(z.literal('')),
          pair: z.string(),
          rangeWidthMultiplier: z.number().min(0.1).max(10).optional(),
        })
        .safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid setup', details: parsed.error.flatten() });
        return;
      }
      const settings = await db.getSettings();
      if (parsed.data.rpcUrl) {
        await db.saveSettings({ ...settings, rpcUrl: parsed.data.rpcUrl });
      }
      const pairs = await db.getPairs();
      const next = pairs.map((p) => ({
        ...p,
        enabled: p.pair === parsed.data.pair ? true : p.enabled,
        rangeWidthMultiplier:
          p.pair === parsed.data.pair
            ? parsed.data.rangeWidthMultiplier ?? p.rangeWidthMultiplier
            : p.rangeWidthMultiplier,
      }));
      await db.savePairs(next);
      await db.setSetting('setup_complete', true);
      res.json({ ok: true });
    }),
  );

  return app;
}

function rangeToIso(range: string): string | undefined {
  const now = Date.now();
  switch (range) {
    case '1h':
      return new Date(now - 3600 * 1000).toISOString();
    case '24h':
    case '1d':
      return new Date(now - 24 * 3600 * 1000).toISOString();
    case '7d':
      return new Date(now - 7 * 24 * 3600 * 1000).toISOString();
    case '30d':
      return new Date(now - 30 * 24 * 3600 * 1000).toISOString();
    case 'all':
    default:
      return undefined;
  }
}
