import { useEffect } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useStore } from './store';
import Header from './components/Header';
import SetupWizard from './components/SetupWizard';
import Dashboard from './pages/Dashboard';
import History from './pages/History';
import Analytics from './pages/Analytics';
import Settings from './pages/Settings';

const nav = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/history', label: 'History' },
  { to: '/analytics', label: 'Analytics' },
  { to: '/settings', label: 'Settings' },
];

export default function App() {
  const init = useStore((s) => s.init);
  const state = useStore((s) => s.state);

  useEffect(() => {
    void init();
  }, [init]);

  const showSetup = state && !state.setupComplete && !state.simulation;

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <div className="flex flex-1 min-h-0">
        <aside className="w-44 shrink-0 border-r border-border bg-panel/50 p-3 hidden md:block">
          <nav className="flex flex-col gap-1">
            {nav.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) =>
                  `px-3 py-2 rounded-md text-sm transition-colors ${
                    isActive
                      ? 'bg-accent/15 text-accent'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-panel2'
                  }`
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="mt-6 px-3 text-[10px] text-muted leading-relaxed">
            CLM Agent v1.0
            <br />
            Uniswap v3 · Arbitrum One
          </div>
        </aside>

        <main className="flex-1 min-w-0 overflow-auto p-4 md:p-6">
          {showSetup ? (
            <SetupWizard />
          ) : (
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/history" element={<History />} />
              <Route path="/analytics" element={<Analytics />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          )}
        </main>
      </div>
    </div>
  );
}
