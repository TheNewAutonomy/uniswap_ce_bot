import { create } from 'zustand';
import { io, type Socket } from 'socket.io-client';
import { api } from './api';
import type { AgentEvent, AgentState, LivePosition, PortfolioSummary, RebalanceProposal } from './types';

interface LogLine {
  level: 'info' | 'warn' | 'error';
  message: string;
  timestamp: string;
}

interface StoreState {
  connected: boolean;
  state: AgentState | null;
  positions: LivePosition[];
  portfolio: PortfolioSummary | null;
  pendingProposals: RebalanceProposal[];
  logs: LogLine[];
  init: () => Promise<void>;
  refreshState: () => Promise<void>;
  setMode: (mode: 'SUPERVISED' | 'AUTONOMOUS') => Promise<void>;
  setStatus: (status: 'running' | 'paused') => Promise<void>;
  approve: (id: number) => Promise<void>;
  reject: (id: number) => Promise<void>;
}

let socket: Socket | null = null;

export const useStore = create<StoreState>((set, get) => ({
  connected: false,
  state: null,
  positions: [],
  portfolio: null,
  pendingProposals: [],
  logs: [],

  init: async () => {
    await get().refreshState();
    if (socket) return;
    socket = io('/agent-events', { path: '/socket.io', transports: ['websocket', 'polling'] });

    socket.on('connect', () => set({ connected: true }));
    socket.on('disconnect', () => set({ connected: false }));

    socket.on('history', (events: AgentEvent[]) => {
      const logs = events
        .filter((e): e is Extract<AgentEvent, { type: 'log' }> => e.type === 'log')
        .slice(-100);
      set({ logs });
    });

    socket.on('event', (event: AgentEvent) => {
      handleEvent(event, set, get);
    });
  },

  refreshState: async () => {
    const state = await api.getState();
    set({
      state,
      positions: state.positions,
      portfolio: state.portfolio,
      pendingProposals: state.pendingProposals,
    });
  },

  setMode: async (mode) => {
    await api.setMode(mode);
    const state = get().state;
    if (state) set({ state: { ...state, mode } });
  },

  setStatus: async (status) => {
    await api.setStatus(status);
    const state = get().state;
    if (state) set({ state: { ...state, status } });
  },

  approve: async (id) => {
    await api.approve(id);
    set({ pendingProposals: get().pendingProposals.filter((p) => p.id !== id) });
  },

  reject: async (id) => {
    await api.reject(id);
    set({ pendingProposals: get().pendingProposals.filter((p) => p.id !== id) });
  },
}));

function handleEvent(
  event: AgentEvent,
  set: (partial: Partial<StoreState>) => void,
  get: () => StoreState,
) {
  switch (event.type) {
    case 'log':
      set({ logs: [...get().logs, event].slice(-100) });
      break;
    case 'positions':
      set({ positions: event.positions });
      break;
    case 'portfolio':
      set({ portfolio: event.portfolio });
      break;
    case 'proposal_new':
      set({ pendingProposals: [event.proposal, ...get().pendingProposals] });
      break;
    case 'proposal_resolved':
      set({ pendingProposals: get().pendingProposals.filter((p) => p.id !== event.proposal.id) });
      break;
    case 'status': {
      const s = get().state;
      if (s) set({ state: { ...s, status: event.status } });
      break;
    }
    case 'mode': {
      const s = get().state;
      if (s) set({ state: { ...s, mode: event.mode } });
      break;
    }
    default:
      break;
  }
}
