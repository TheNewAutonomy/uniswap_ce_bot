import { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  ComposedChart,
  CartesianGrid,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api';
import type { AnalyticsSummary, WealthSnapshot } from '../types';
import { fmtPct, fmtUsd } from '../lib/format';

const RANGES = ['7d', '30d', 'all'];

export default function Analytics() {
  const [range, setRange] = useState('all');
  const [wealth, setWealth] = useState<WealthSnapshot[]>([]);
  const [fees, setFees] = useState<{ day: string; fees: number; cumulative: number }[]>([]);
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);

  useEffect(() => {
    const load = () => {
      void api.getWealth(range).then(setWealth);
      void api.getFees(range).then(setFees);
      void api.getSummary().then(setSummary);
    };
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [range]);

  const wealthData = wealth.map((w) => ({
    label: new Date(w.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit' }),
    total: w.totalValueUsd,
    hold: w.holdValueUsd,
  }));

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold text-slate-100">Analytics</h1>
        <div className="flex-1" />
        <div className="flex gap-1">
          {RANGES.map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`text-xs px-2 py-1 rounded ${
                range === r ? 'bg-accent/15 text-accent' : 'text-muted hover:text-slate-300'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        <Stat label="Total Fees" value={fmtUsd(summary?.totalFeesUsd)} accent />
        <Stat label="Total Gas" value={fmtUsd(summary?.totalGasUsd)} />
        <Stat
          label="Net Profit"
          value={fmtUsd(summary?.netProfitUsd)}
          tone={(summary?.netProfitUsd ?? 0) >= 0 ? 'good' : 'bad'}
        />
        <Stat label="Best Pair" value={summary?.bestPair ?? '—'} />
        <Stat label="Avg In-Range" value={fmtPct(summary?.avgInRangePct, 1)} />
        <Stat label="Rebalances" value={`${summary?.rebalanceCount ?? 0}`} />
      </div>

      <div className="panel p-4">
        <div className="text-sm font-semibold text-slate-200 mb-3">
          Wealth Over Time <span className="text-muted font-normal">· total portfolio (LP + wallet) vs hold</span>
        </div>
        <div style={{ width: '100%', height: 300 }}>
          <ResponsiveContainer>
            <AreaChart data={wealthData} margin={{ top: 5, right: 8, left: 8, bottom: 0 }}>
              <defs>
                <linearGradient id="lpFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#34d399" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="#34d399" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#1e2a38" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={50} stroke="#1e2a38" />
              <YAxis
                tick={{ fontSize: 10, fill: '#64748b' }}
                width={64}
                stroke="#1e2a38"
                tickFormatter={(v) => fmtUsd(v, 0)}
                domain={['auto', 'auto']}
              />
              <Tooltip
                contentStyle={{ background: '#0f1620', border: '1px solid #1e2a38', fontSize: 12 }}
                formatter={(v: number) => fmtUsd(v)}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Area
                type="monotone"
                dataKey="total"
                name="Portfolio (LP + Wallet)"
                stroke="#34d399"
                strokeWidth={1.5}
                fill="url(#lpFill)"
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="hold"
                name="Hold Value"
                stroke="#94a3b8"
                strokeWidth={1.5}
                strokeDasharray="4 4"
                dot={false}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="panel p-4">
        <div className="text-sm font-semibold text-slate-200 mb-3">
          Fee Income <span className="text-muted font-normal">· daily + cumulative</span>
        </div>
        <div style={{ width: '100%', height: 260 }}>
          <ResponsiveContainer>
            <ComposedChart data={fees} margin={{ top: 5, right: 8, left: 8, bottom: 0 }}>
              <CartesianGrid stroke="#1e2a38" vertical={false} />
              <XAxis dataKey="day" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={30} stroke="#1e2a38" />
              <YAxis tick={{ fontSize: 10, fill: '#64748b' }} width={56} stroke="#1e2a38" tickFormatter={(v) => fmtUsd(v, 0)} />
              <Tooltip
                contentStyle={{ background: '#0f1620', border: '1px solid #1e2a38', fontSize: 12 }}
                formatter={(v: number) => fmtUsd(v)}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="fees" name="Daily Fees" fill="#22d3ee" isAnimationActive={false} />
              <Line type="monotone" dataKey="cumulative" name="Cumulative" stroke="#fbbf24" dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  accent,
  tone,
}: {
  label: string;
  value: string;
  accent?: boolean;
  tone?: 'good' | 'bad';
}) {
  const color = accent ? 'text-good' : tone === 'good' ? 'text-good' : tone === 'bad' ? 'text-bad' : 'text-slate-100';
  return (
    <div className="panel p-3">
      <div className="label">{label}</div>
      <div className={`text-lg font-semibold ${color}`}>{value}</div>
    </div>
  );
}
