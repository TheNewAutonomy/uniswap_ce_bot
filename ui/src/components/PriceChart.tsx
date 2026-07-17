import { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api';
import { fmtPrice } from '../lib/format';

const RANGES = ['1h', '24h', '7d'];

export default function PriceChart({ pair }: { pair: string }) {
  const [range, setRange] = useState('24h');
  const [data, setData] = useState<{ t: number; price: number; label: string }[]>([]);
  const [activeRange, setActiveRange] = useState<{ lower: number; upper: number } | null>(null);
  const [rebalances, setRebalances] = useState<number[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await api.getPrices(pair, range);
        if (cancelled) return;
        const points = res.prices.map((p) => ({
          t: new Date(p.timestamp).getTime(),
          price: p.price,
          label: new Date(p.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        }));
        setData(points);
        setRebalances(res.rebalances.map((r) => new Date(r.timestamp).getTime()));
        const active = res.positions.find((p) => p.is_active);
        if (active && points.length) {
          // Approximate price band from ticks using the latest known price scale.
          const lastPrice = points[points.length - 1].price;
          const span = active.tick_upper - active.tick_lower;
          // Reconstruct band proportionally around the latest price midpoint.
          setActiveRange({
            lower: lastPrice * Math.pow(1.0001, -span / 2),
            upper: lastPrice * Math.pow(1.0001, span / 2),
          });
        } else {
          setActiveRange(null);
        }
      } catch {
        /* ignore */
      }
    };
    void load();
    const timer = setInterval(load, 8000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [pair, range]);

  return (
    <div className="panel p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="text-sm font-semibold text-slate-200">{pair} Price</div>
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
      <div style={{ width: '100%', height: 260 }}>
        <ResponsiveContainer>
          <AreaChart data={data} margin={{ top: 5, right: 8, left: 8, bottom: 0 }}>
            <defs>
              <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#22d3ee" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#22d3ee" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#1e2a38" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={40} stroke="#1e2a38" />
            <YAxis
              domain={['auto', 'auto']}
              tick={{ fontSize: 10, fill: '#64748b' }}
              width={56}
              stroke="#1e2a38"
              tickFormatter={(v) => fmtPrice(v)}
            />
            <Tooltip
              contentStyle={{ background: '#0f1620', border: '1px solid #1e2a38', fontSize: 12 }}
              labelStyle={{ color: '#64748b' }}
              formatter={(v: number) => [fmtPrice(v), 'Price']}
            />
            {activeRange && (
              <ReferenceArea
                y1={activeRange.lower}
                y2={activeRange.upper}
                fill="#34d399"
                fillOpacity={0.08}
                stroke="#34d399"
                strokeOpacity={0.3}
                strokeDasharray="3 3"
              />
            )}
            {rebalances.map((t, i) => (
              <ReferenceLine key={i} x={data.find((d) => d.t >= t)?.label} stroke="#fbbf24" strokeOpacity={0.5} />
            ))}
            <Area
              type="monotone"
              dataKey="price"
              stroke="#22d3ee"
              strokeWidth={1.5}
              fill="url(#priceFill)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
