import { useEffect, useState } from 'react';
import { api } from '../api';
import { useStore } from '../store';
import type { PairConfig } from '../types';

export default function SetupWizard() {
  const refreshState = useStore((s) => s.refreshState);
  const [rpcUrl, setRpcUrl] = useState('');
  const [walletAddress, setWalletAddress] = useState('');
  const [pair, setPair] = useState('ETH/USDC');
  const [rangeMult, setRangeMult] = useState(1);
  const [pairs, setPairs] = useState<PairConfig[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.getPairs().then((r) => {
      setPairs(r.pairs);
      if (r.pairs[0]) setPair(r.pairs[0].pair);
    });
    void api.getSettings().then((s) => setRpcUrl(s.rpcUrl));
  }, []);

  const submit = async () => {
    setError('');
    if (walletAddress && !/^0x[a-fA-F0-9]{40}$/.test(walletAddress)) {
      setError('Wallet address must be a valid 0x… address');
      return;
    }
    setBusy(true);
    try {
      await api.setup({ rpcUrl, walletAddress, pair, rangeWidthMultiplier: rangeMult });
      await refreshState();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Setup failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-lg mx-auto mt-8">
      <div className="panel p-6">
        <div className="text-accent font-bold text-xl mb-1">◆ Welcome to CLM Agent</div>
        <p className="text-sm text-muted mb-6">
          First-run setup. The agent will observe your wallet read-only and start in
          <span className="text-warn"> supervised</span> mode — no transaction executes without
          your approval.
        </p>

        <div className="space-y-4">
          <div>
            <div className="label mb-1">Arbitrum RPC URL</div>
            <input
              className="input"
              placeholder="https://arb-mainnet.g.alchemy.com/v2/…"
              value={rpcUrl}
              onChange={(e) => setRpcUrl(e.target.value)}
            />
          </div>
          <div>
            <div className="label mb-1">Wallet Address (public only)</div>
            <input
              className="input"
              placeholder="0x…"
              value={walletAddress}
              onChange={(e) => setWalletAddress(e.target.value)}
            />
            <div className="text-[11px] text-muted mt-1">
              The private key lives only in the server&apos;s .env — never entered here.
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="label mb-1">Initial Pair</div>
              <select className="input" value={pair} onChange={(e) => setPair(e.target.value)}>
                {pairs.map((p) => (
                  <option key={p.pair} value={p.pair}>
                    {p.pair}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="label mb-1">Range Width ×</div>
              <input
                type="number"
                step={0.1}
                className="input"
                value={rangeMult}
                onChange={(e) => setRangeMult(Number(e.target.value))}
              />
            </div>
          </div>

          {error && <div className="text-bad text-sm">{error}</div>}

          <button onClick={submit} disabled={busy} className="btn btn-accent w-full disabled:opacity-50">
            {busy ? 'Scanning wallet…' : 'Start Agent'}
          </button>
        </div>
      </div>
    </div>
  );
}
