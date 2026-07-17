import { useStore } from '../store';
import PositionCard from '../components/PositionCard';
import ProposalCard from '../components/ProposalCard';
import PriceChart from '../components/PriceChart';
import EventLog from '../components/EventLog';
import { fmtUsd } from '../lib/format';

export default function Dashboard() {
  const { positions, pendingProposals, portfolio, state } = useStore();
  const pairs = Array.from(new Set(positions.map((p) => p.pair)));
  const totalFees = positions.reduce((s, p) => s + p.uncollectedFeesUsd, 0);
  const inRange = positions.filter((p) => p.inRange).length;
  const lpValue = positions.reduce((s, p) => s + p.valueUsd, 0);
  const walletValue = portfolio?.totalValueUsd ?? 0;
  const combinedValue = lpValue + walletValue;

  return (
    <div className="space-y-6">
      {state && !state.setupComplete && state.simulation && (
        <div className="panel border-accent/40 p-3 text-sm text-accent">
          Running in simulation mode — seeding initial positions. Live data will appear shortly.
        </div>
      )}

      {/* Summary stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard
          label="Portfolio Value"
          value={fmtUsd(combinedValue)}
          sub={`LP ${fmtUsd(lpValue)} + wallet ${fmtUsd(walletValue)}`}
        />
        <StatCard label="Open Positions" value={`${positions.length}`} sub={`${inRange} in range`} />
        <StatCard label="Uncollected Fees" value={fmtUsd(totalFees)} accent />
        <StatCard
          label="Native Balance"
          value={`${(portfolio?.nativeBalanceEth ?? 0).toFixed(4)} ETH`}
        />
      </div>

      {/* Pending approvals (supervised) */}
      {state?.mode === 'SUPERVISED' && pendingProposals.length > 0 && (
        <section>
          <h2 className="text-sm font-semibold text-warn mb-3 flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-warn animate-pulse" />
            Pending Approvals ({pendingProposals.length})
          </h2>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {pendingProposals.map((p) => (
              <ProposalCard key={p.id} p={p} />
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Positions */}
        <section className="xl:col-span-2 space-y-4">
          <h2 className="text-sm font-semibold text-slate-300">Active Positions</h2>
          {positions.length === 0 ? (
            <div className="panel p-8 text-center text-muted text-sm">
              No active positions yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {positions.map((p) => (
                <PositionCard key={p.tokenId} p={p} />
              ))}
            </div>
          )}

          {pairs.map((pair) => (
            <PriceChart key={pair} pair={pair} />
          ))}
        </section>

        {/* Event log */}
        <section className="h-[640px]">
          <EventLog />
        </section>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
}) {
  return (
    <div className="panel p-4">
      <div className="label">{label}</div>
      <div className={`stat-value ${accent ? 'text-good' : ''}`}>{value}</div>
      {sub && <div className="text-xs text-muted mt-0.5">{sub}</div>}
    </div>
  );
}
