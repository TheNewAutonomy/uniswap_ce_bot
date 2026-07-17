import type { LivePosition } from '../types';
import { feeTierLabel, fmtDuration, fmtPct, fmtUsd } from '../lib/format';
import RangeBar from './RangeBar';

export default function PositionCard({ p }: { p: LivePosition }) {
  return (
    <div className="panel p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-100">{p.pair}</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-panel2 border border-border text-muted">
            {feeTierLabel(p.feeTier)}
          </span>
        </div>
        <span
          className={`text-[11px] px-2 py-0.5 rounded-full border ${
            p.inRange
              ? 'bg-good/10 text-good border-good/40'
              : 'bg-bad/10 text-bad border-bad/40'
          }`}
        >
          {p.inRange ? 'In Range' : 'Out of Range'}
        </span>
      </div>

      <RangeBar
        priceLower={p.priceLower}
        priceUpper={p.priceUpper}
        currentPrice={p.currentPrice}
        inRange={p.inRange}
      />

      <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <Metric label="Position Value" value={fmtUsd(p.valueUsd)} />
        <Metric label="Uncollected Fees" value={fmtUsd(p.uncollectedFeesUsd)} accent />
        <Metric
          label="Buffer to Edge"
          value={p.inRange ? fmtPct(p.distanceToBoundaryPct, 1) : '0%'}
        />
        <Metric
          label="IL Estimate"
          value={fmtPct(p.ilEstimate * 100, 3)}
          tone={p.ilEstimate < -0.005 ? 'bad' : 'normal'}
        />
        <Metric label="Position Age" value={fmtDuration(p.ageSeconds)} />
        <Metric label="Token ID" value={`#${p.tokenId}`} />
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  accent,
  tone = 'normal',
}: {
  label: string;
  value: string;
  accent?: boolean;
  tone?: 'normal' | 'bad';
}) {
  return (
    <div>
      <div className="label">{label}</div>
      <div
        className={`font-medium ${
          accent ? 'text-good' : tone === 'bad' ? 'text-bad' : 'text-slate-200'
        }`}
      >
        {value}
      </div>
    </div>
  );
}
