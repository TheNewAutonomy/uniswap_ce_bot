import type {
  AgentSettings,
  AgentState,
  AnalyticsSummary,
  PairConfig,
  RebalanceEvent,
  RebalanceProposal,
  WealthSnapshot,
} from './types';

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    headers: { 'content-type': 'application/json' },
    ...init,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getState: () => req<AgentState>('/state'),
  getHistory: (params: Record<string, string> = {}) =>
    req<RebalanceEvent[]>(`/history?${new URLSearchParams(params)}`),
  getProposalHistory: () => req<RebalanceProposal[]>('/proposals/history'),
  approve: (id: number) =>
    req<{ ok: boolean; reason?: string }>(`/proposals/${id}/approve`, { method: 'POST' }),
  reject: (id: number) =>
    req<{ ok: boolean; reason?: string }>(`/proposals/${id}/reject`, { method: 'POST' }),
  getWealth: (range: string) => req<WealthSnapshot[]>(`/analytics/wealth?range=${range}`),
  getFees: (range: string) =>
    req<{ day: string; fees: number; cumulative: number }[]>(`/analytics/fees?range=${range}`),
  getSummary: () => req<AnalyticsSummary>('/analytics/summary'),
  getPrices: (pair: string, range: string) =>
    req<{
      prices: { timestamp: string; price: number }[];
      rebalances: RebalanceEvent[];
      positions: { tick_lower: number; tick_upper: number; is_active: number }[];
    }>(`/prices?pair=${encodeURIComponent(pair)}&range=${range}`),
  getSettings: () => req<AgentSettings>('/settings'),
  saveSettings: (s: Partial<AgentSettings>) =>
    req<AgentSettings>('/settings', { method: 'POST', body: JSON.stringify(s) }),
  getPairs: () =>
    req<{ pairs: PairConfig[]; knownTokens: Record<string, any> }>('/pairs'),
  savePairs: (pairs: PairConfig[]) =>
    req<PairConfig[]>('/pairs', { method: 'POST', body: JSON.stringify(pairs) }),
  setMode: (mode: string) =>
    req<{ mode: string }>('/mode', { method: 'POST', body: JSON.stringify({ mode }) }),
  setStatus: (status: string) =>
    req<{ status: string }>('/status', { method: 'POST', body: JSON.stringify({ status }) }),
  setup: (data: { rpcUrl: string; walletAddress: string; pair: string; rangeWidthMultiplier?: number }) =>
    req<{ ok: boolean }>('/setup', { method: 'POST', body: JSON.stringify(data) }),
};
