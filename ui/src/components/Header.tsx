import { useState } from 'react';
import { useStore } from '../store';
import { fmtUsd, timeAgo, truncAddr } from '../lib/format';

export default function Header() {
  const { state, portfolio, connected, setMode, setStatus } = useStore();
  const [copied, setCopied] = useState(false);

  const status = state?.status ?? 'paused';
  const mode = state?.mode ?? 'SUPERVISED';
  const statusColor =
    status === 'running' ? 'bg-good' : status === 'error' ? 'bg-bad' : 'bg-warn';

  const copyAddr = () => {
    if (!portfolio?.walletAddress) return;
    navigator.clipboard.writeText(portfolio.walletAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <header className="border-b border-border bg-panel px-4 md:px-6 py-3 flex items-center gap-4 flex-wrap">
      <div className="flex items-center gap-2">
        <div className="text-accent font-bold tracking-tight text-lg">◆ CLM</div>
        <span className="text-xs text-muted hidden sm:inline">Concentrated Liquidity Manager</span>
      </div>

      <div className="flex items-center gap-2 ml-2">
        <span className={`h-2.5 w-2.5 rounded-full ${statusColor} ${status === 'running' ? 'animate-pulse' : ''}`} />
        <span className="text-xs capitalize text-slate-300">{status}</span>
        {state?.simulation && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent border border-accent/30">
            SIM
          </span>
        )}
      </div>

      <ModeToggle mode={mode} onChange={(m) => setMode(m)} />

      <div className="flex-1" />

      <button
        onClick={() => setStatus(status === 'paused' ? 'running' : 'paused')}
        className="btn border-border text-slate-300 hover:bg-panel2"
        title="Pause/resume the monitoring loop"
      >
        {status === 'paused' ? '▶ Resume' : '⏸ Pause'}
      </button>

      <div className="text-right">
        <div className="label">Portfolio</div>
        <div className="text-lg font-semibold text-slate-100">
          {fmtUsd(portfolio?.totalValueUsd)}
        </div>
      </div>

      <button onClick={copyAddr} className="text-right group" title="Click to copy">
        <div className="label">Wallet</div>
        <div className="text-sm text-slate-300 group-hover:text-accent">
          {copied ? 'Copied!' : truncAddr(portfolio?.walletAddress ?? '')}
        </div>
      </button>

      <div className="text-right hidden lg:block">
        <div className="label">Updated</div>
        <div className="text-sm text-slate-400">
          {state?.lastUpdated ? timeAgo(state.lastUpdated) : '—'}
        </div>
      </div>

      <span
        className={`h-2 w-2 rounded-full ${connected ? 'bg-good' : 'bg-muted'}`}
        title={connected ? 'Live connection' : 'Disconnected'}
      />
    </header>
  );
}

function ModeToggle({
  mode,
  onChange,
}: {
  mode: 'SUPERVISED' | 'AUTONOMOUS';
  onChange: (m: 'SUPERVISED' | 'AUTONOMOUS') => void;
}) {
  const isAuto = mode === 'AUTONOMOUS';
  return (
    <button
      onClick={() => onChange(isAuto ? 'SUPERVISED' : 'AUTONOMOUS')}
      className={`flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-semibold transition-colors ${
        isAuto
          ? 'bg-good/15 text-good border-good/40'
          : 'bg-warn/15 text-warn border-warn/40'
      }`}
      title="Toggle operating mode"
    >
      <span className={`h-2 w-2 rounded-full ${isAuto ? 'bg-good' : 'bg-warn'}`} />
      {mode}
      <span className="text-muted font-normal">⇄</span>
    </button>
  );
}
