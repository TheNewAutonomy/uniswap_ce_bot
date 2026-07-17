import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { RebalanceEvent, RebalanceProposal } from '../types';
import { fmtPrice, fmtUsd, timeAgo, triggerLabel } from '../lib/format';

const ARBISCAN = 'https://arbiscan.io/tx/';

export default function History() {
  const [events, setEvents] = useState<RebalanceEvent[]>([]);
  const [proposals, setProposals] = useState<RebalanceProposal[]>([]);
  const [pairFilter, setPairFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');

  useEffect(() => {
    void api.getHistory().then(setEvents);
    void api.getProposalHistory().then(setProposals);
    const t = setInterval(() => {
      void api.getHistory().then(setEvents);
      void api.getProposalHistory().then(setProposals);
    }, 10000);
    return () => clearInterval(t);
  }, []);

  const pairs = useMemo(() => Array.from(new Set(events.map((e) => e.pair))), [events]);
  const filtered = events.filter(
    (e) => (!pairFilter || e.pair === pairFilter) && (!actionFilter || e.action === actionFilter),
  );

  const exportCsv = () => {
    const header = [
      'timestamp',
      'pair',
      'action',
      'trigger',
      'old_range',
      'new_range',
      'gas_eth',
      'gas_usd',
      'fees_usd',
      'status',
      'tx_hash',
    ];
    const rows = filtered.map((e) => [
      e.timestamp,
      e.pair,
      e.action,
      e.triggerReason,
      `${e.oldTickLower}-${e.oldTickUpper}`,
      `${e.newTickLower}-${e.newTickUpper}`,
      e.gasCostEth.toFixed(6),
      e.gasCostUsd.toFixed(2),
      e.feesCollectedUsd.toFixed(2),
      e.status,
      e.txHash ?? '',
    ]);
    const csv = [header, ...rows].map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clm-history-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const statusColor = (s: string) =>
    ({
      executed: 'text-good',
      rejected: 'text-bad',
      expired: 'text-muted',
      skipped_gas: 'text-warn',
      approved: 'text-good',
    })[s] ?? 'text-slate-300';

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-lg font-semibold text-slate-100">Rebalance Log</h1>
        <div className="flex-1" />
        <select className="input w-auto" value={pairFilter} onChange={(e) => setPairFilter(e.target.value)}>
          <option value="">All pairs</option>
          {pairs.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <select
          className="input w-auto"
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
        >
          <option value="">All actions</option>
          <option value="rebalance">Rebalance</option>
          <option value="harvest">Harvest</option>
          <option value="manual">Manual</option>
        </select>
        <button onClick={exportCsv} className="btn btn-accent">
          Export CSV
        </button>
      </div>

      <div className="panel overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted border-b border-border">
              <th className="px-3 py-2 font-medium">Time</th>
              <th className="px-3 py-2 font-medium">Pair</th>
              <th className="px-3 py-2 font-medium">Trigger</th>
              <th className="px-3 py-2 font-medium">Old → New Ticks</th>
              <th className="px-3 py-2 font-medium text-right">Gas</th>
              <th className="px-3 py-2 font-medium text-right">Fees</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Tx</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-muted">
                  No rebalance events yet.
                </td>
              </tr>
            )}
            {filtered.map((e) => (
              <tr key={e.id} className="border-b border-border/50 hover:bg-panel2/50">
                <td className="px-3 py-2 text-muted whitespace-nowrap">{timeAgo(e.timestamp)}</td>
                <td className="px-3 py-2 text-slate-200">{e.pair}</td>
                <td className="px-3 py-2 text-slate-400">{triggerLabel(e.triggerReason)}</td>
                <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                  [{e.oldTickLower}, {e.oldTickUpper}] → [{e.newTickLower}, {e.newTickUpper}]
                </td>
                <td className="px-3 py-2 text-right text-slate-300">
                  {e.gasCostUsd > 0 ? fmtUsd(e.gasCostUsd) : '—'}
                </td>
                <td className="px-3 py-2 text-right text-good">
                  {e.feesCollectedUsd > 0 ? fmtUsd(e.feesCollectedUsd) : '—'}
                </td>
                <td className={`px-3 py-2 ${statusColor(e.status)}`}>{e.status}</td>
                <td className="px-3 py-2">
                  {e.txHash ? (
                    <a
                      href={`${ARBISCAN}${e.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent hover:underline"
                    >
                      {e.txHash.slice(0, 8)}…
                    </a>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <h2 className="text-sm font-semibold text-slate-300 mb-3">Approval History</h2>
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted border-b border-border">
                <th className="px-3 py-2 font-medium">Created</th>
                <th className="px-3 py-2 font-medium">Pair</th>
                <th className="px-3 py-2 font-medium">Trigger</th>
                <th className="px-3 py-2 font-medium">Proposed Range</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Resolved</th>
              </tr>
            </thead>
            <tbody>
              {proposals.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-muted">
                    No proposals yet.
                  </td>
                </tr>
              )}
              {proposals.map((p) => (
                <tr key={p.id} className="border-b border-border/50 hover:bg-panel2/50">
                  <td className="px-3 py-2 text-muted">{timeAgo(p.createdAt)}</td>
                  <td className="px-3 py-2 text-slate-200">{p.pair}</td>
                  <td className="px-3 py-2 text-slate-400">{triggerLabel(p.triggerReason)}</td>
                  <td className="px-3 py-2 text-slate-400">
                    {fmtPrice(p.proposedPriceLower)}–{fmtPrice(p.proposedPriceUpper)}
                  </td>
                  <td className={`px-3 py-2 ${statusColor(p.status)}`}>{p.status}</td>
                  <td className="px-3 py-2 text-muted">
                    {p.resolvedAt ? timeAgo(p.resolvedAt) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
