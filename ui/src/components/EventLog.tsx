import { useEffect, useRef } from 'react';
import { useStore } from '../store';

export default function EventLog() {
  const logs = useStore((s) => s.logs);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [logs]);

  const color = (lvl: string) =>
    lvl === 'error' ? 'text-bad' : lvl === 'warn' ? 'text-warn' : 'text-slate-400';

  return (
    <div className="panel p-3 flex flex-col h-full min-h-0">
      <div className="text-xs font-semibold text-slate-300 mb-2">Agent Activity</div>
      <div ref={ref} className="flex-1 overflow-auto text-[11px] leading-relaxed space-y-0.5">
        {logs.length === 0 && <div className="text-muted">Waiting for events…</div>}
        {logs.map((l, i) => (
          <div key={i} className="flex gap-2">
            <span className="text-muted shrink-0">
              {new Date(l.timestamp).toLocaleTimeString([], { hour12: false })}
            </span>
            <span className={color(l.level)}>{l.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
