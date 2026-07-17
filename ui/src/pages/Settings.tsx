import { useEffect, useState } from 'react';
import { api } from '../api';
import type { AgentSettings, PairConfig } from '../types';
import { feeTierLabel } from '../lib/format';

export default function Settings() {
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [pairs, setPairs] = useState<PairConfig[]>([]);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void api.getSettings().then(setSettings);
    void api.getPairs().then((r) => setPairs(r.pairs));
  }, []);

  if (!settings) return <div className="text-muted">Loading…</div>;

  const update = (patch: Partial<AgentSettings>) => setSettings({ ...settings, ...patch });
  const updateTrigger = (patch: Partial<AgentSettings['triggers']>) =>
    setSettings({ ...settings, triggers: { ...settings.triggers, ...patch } });

  const flash = (msg: string) => {
    setSaved(msg);
    setTimeout(() => setSaved(''), 2000);
  };

  const saveSettings = async () => {
    setError('');
    try {
      await api.saveSettings({
        rpcUrl: settings.rpcUrl,
        tickIntervalSeconds: settings.tickIntervalSeconds,
        triggers: settings.triggers,
        gasEfficiencyThreshold: settings.gasEfficiencyThreshold,
        slippageTolerance: settings.slippageTolerance,
        autoCompound: settings.autoCompound,
        dailyGasBudgetUsd: settings.dailyGasBudgetUsd,
        minWalletBalanceEth: settings.minWalletBalanceEth,
        rangeVolMultiplier: settings.rangeVolMultiplier,
        minRangePct: settings.minRangePct,
        maxRangePct: settings.maxRangePct,
        proposalTimeoutMinutes: settings.proposalTimeoutMinutes,
        notificationWebhookUrl: settings.notificationWebhookUrl,
      });
      flash('Settings saved');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
    }
  };

  const savePairs = async () => {
    setError('');
    try {
      await api.savePairs(pairs);
      flash('Pairs saved');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
    }
  };

  const updatePair = (idx: number, patch: Partial<PairConfig>) => {
    setPairs(pairs.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold text-slate-100">Settings</h1>
        <div className="flex-1" />
        {saved && <span className="text-good text-sm">{saved}</span>}
        {error && <span className="text-bad text-sm">{error}</span>}
      </div>

      <Section title="Agent Configuration">
        <Field label="RPC URL">
          <input className="input" value={settings.rpcUrl} onChange={(e) => update({ rpcUrl: e.target.value })} />
        </Field>
        <Grid>
          <NumField label="Tick interval (s)" value={settings.tickIntervalSeconds} onChange={(v) => update({ tickIntervalSeconds: v })} />
          <NumField label="Gas efficiency (fee ratio)" step={0.05} value={settings.gasEfficiencyThreshold} onChange={(v) => update({ gasEfficiencyThreshold: v })} />
          <NumField label="Slippage tolerance" step={0.001} value={settings.slippageTolerance} onChange={(v) => update({ slippageTolerance: v })} />
          <NumField label="Daily gas budget (USD)" value={settings.dailyGasBudgetUsd} onChange={(v) => update({ dailyGasBudgetUsd: v })} />
          <NumField label="Min wallet balance (ETH)" step={0.001} value={settings.minWalletBalanceEth} onChange={(v) => update({ minWalletBalanceEth: v })} />
          <NumField label="Proposal timeout (min)" value={settings.proposalTimeoutMinutes} onChange={(v) => update({ proposalTimeoutMinutes: v })} />
        </Grid>
        <label className="flex items-center gap-2 text-sm text-slate-300 mt-2">
          <input
            type="checkbox"
            checked={settings.autoCompound}
            onChange={(e) => update({ autoCompound: e.target.checked })}
          />
          Auto-compound fees on rebalance
        </label>
      </Section>

      <Section title="Rebalance Triggers">
        <Grid>
          <NumField label="Proximity warning (% of range)" value={settings.triggers.proximityPct} onChange={(v) => updateTrigger({ proximityPct: v })} />
          <NumField label="Vol spike multiplier (×)" step={0.1} value={settings.triggers.volSpikeMultiplier} onChange={(v) => updateTrigger({ volSpikeMultiplier: v })} />
          <NumField label="Fee harvest threshold (USD)" value={settings.triggers.feeHarvestUsd} onChange={(v) => updateTrigger({ feeHarvestUsd: v })} />
          <NumField label="Time-based refresh (hours)" value={settings.triggers.timeBasedHours} onChange={(v) => updateTrigger({ timeBasedHours: v })} />
        </Grid>
      </Section>

      <Section title="Range Strategy">
        <Grid>
          <NumField label="Vol multiplier (k)" step={0.1} value={settings.rangeVolMultiplier} onChange={(v) => update({ rangeVolMultiplier: v })} />
          <NumField label="Min range width (%)" value={settings.minRangePct} onChange={(v) => update({ minRangePct: v })} />
          <NumField label="Max range width (%)" value={settings.maxRangePct} onChange={(v) => update({ maxRangePct: v })} />
        </Grid>
      </Section>

      <Section title="Notifications">
        <Field label="Webhook URL (Discord/Slack)">
          <input
            className="input"
            placeholder="https://discord.com/api/webhooks/…"
            value={settings.notificationWebhookUrl}
            onChange={(e) => update({ notificationWebhookUrl: e.target.value })}
          />
        </Field>
      </Section>

      <button onClick={saveSettings} className="btn btn-accent">
        Save Agent Settings
      </button>

      <Section title="Managed Pairs">
        <div className="space-y-3">
          {pairs.map((p, i) => (
            <div key={p.pair} className="flex flex-wrap items-center gap-3 p-3 rounded-md bg-panel2 border border-border">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={p.enabled}
                  onChange={(e) => updatePair(i, { enabled: e.target.checked })}
                />
                <span className="font-medium text-slate-200 w-24">{p.pair}</span>
              </label>
              <div>
                <div className="label">Fee tier</div>
                <select
                  className="input w-28"
                  value={p.feeTier}
                  onChange={(e) => updatePair(i, { feeTier: Number(e.target.value) as PairConfig['feeTier'] })}
                >
                  {[100, 500, 3000, 10000].map((t) => (
                    <option key={t} value={t}>
                      {feeTierLabel(t)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="label">Range mult.</div>
                <input
                  type="number"
                  step={0.1}
                  className="input w-24"
                  value={p.rangeWidthMultiplier ?? 1}
                  onChange={(e) => updatePair(i, { rangeWidthMultiplier: Number(e.target.value) })}
                />
              </div>
              <div>
                <div className="label">Min size $</div>
                <input
                  type="number"
                  className="input w-28"
                  value={p.minPositionUsd ?? 0}
                  onChange={(e) => updatePair(i, { minPositionUsd: Number(e.target.value) })}
                />
              </div>
              <div>
                <div className="label">Max size $</div>
                <input
                  type="number"
                  className="input w-28"
                  value={p.maxPositionUsd ?? 0}
                  onChange={(e) => updatePair(i, { maxPositionUsd: Number(e.target.value) })}
                />
              </div>
            </div>
          ))}
        </div>
        <button onClick={savePairs} className="btn btn-accent mt-3">
          Save Pairs
        </button>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="panel p-4">
      <h2 className="text-sm font-semibold text-slate-200 mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">{children}</div>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-2">
      <div className="label mb-1">{label}</div>
      {children}
    </div>
  );
}

function NumField({
  label,
  value,
  onChange,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
}) {
  return (
    <div>
      <div className="label mb-1">{label}</div>
      <input
        type="number"
        step={step}
        className="input"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}
