import { useEffect, useState } from 'react';
import type { RebalanceProposal } from '../types';
import { fmtPrice, fmtUsd, triggerLabel } from '../lib/format';
import RangeBar from './RangeBar';
import { useStore } from '../store';

function useCountdown(expiresAt: string): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return 'expired';
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export default function ProposalCard({ p }: { p: RebalanceProposal }) {
  const { approve, reject } = useStore();
  const [busy, setBusy] = useState(false);
  const remaining = useCountdown(p.expiresAt);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel border-warn/40 p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-100">{p.pair}</span>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-warn/10 text-warn border border-warn/40">
            {triggerLabel(p.triggerReason)}
          </span>
        </div>
        <div className="text-xs text-muted">
          expires in <span className="text-warn font-semibold">{remaining}</span>
        </div>
      </div>

      <RangeBar
        priceLower={p.currentPriceLower}
        priceUpper={p.currentPriceUpper}
        currentPrice={p.currentPrice}
        inRange={p.currentPrice >= p.currentPriceLower && p.currentPrice <= p.currentPriceUpper}
        proposedLower={p.proposedPriceLower}
        proposedUpper={p.proposedPriceUpper}
      />

      <div className="grid grid-cols-3 gap-3 text-sm">
        <div>
          <div className="label">Current Range</div>
          <div className="text-slate-300">
            {fmtPrice(p.currentPriceLower)}–{fmtPrice(p.currentPriceUpper)}
          </div>
        </div>
        <div>
          <div className="label">Proposed Range</div>
          <div className="text-accent">
            {fmtPrice(p.proposedPriceLower)}–{fmtPrice(p.proposedPriceUpper)}
          </div>
        </div>
        <div>
          <div className="label">Est. Gas</div>
          <div className="text-slate-300">{fmtUsd(p.estimatedGasUsd)}</div>
        </div>
      </div>

      <div className="text-xs text-muted">
        Fees captured on rebalance:{' '}
        <span className="text-good">{fmtUsd(p.estimatedFeesCapturedUsd)}</span>
      </div>

      <div className="flex gap-2">
        <button
          disabled={busy}
          onClick={() => act(() => approve(p.id))}
          className="btn btn-good flex-1 disabled:opacity-50"
        >
          ✓ Approve
        </button>
        <button
          disabled={busy}
          onClick={() => act(() => reject(p.id))}
          className="btn btn-bad flex-1 disabled:opacity-50"
        >
          ✕ Reject
        </button>
      </div>
    </div>
  );
}
