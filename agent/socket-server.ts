import type { Server as HttpServer } from 'node:http';
import { Server as IOServer } from 'socket.io';
import { ENV } from './config.js';
import type {
  AgentStatus,
  LivePosition,
  PortfolioSummary,
  RebalanceProposal,
} from './types.js';

// Namespace for live agent events, as specified: `/agent-events`.
export const AGENT_NAMESPACE = '/agent-events';

export type AgentEvent =
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string; timestamp: string }
  | { type: 'status'; status: AgentStatus; timestamp: string }
  | { type: 'positions'; positions: LivePosition[]; timestamp: string }
  | { type: 'portfolio'; portfolio: PortfolioSummary; timestamp: string }
  | { type: 'proposal_new'; proposal: RebalanceProposal; timestamp: string }
  | { type: 'proposal_resolved'; proposal: RebalanceProposal; timestamp: string }
  | { type: 'rebalance'; pair: string; message: string; timestamp: string }
  | { type: 'mode'; mode: 'SUPERVISED' | 'AUTONOMOUS'; timestamp: string };

let io: IOServer | null = null;

/** A small ring buffer of recent events so newly-connected clients get context. */
const recentEvents: AgentEvent[] = [];
const MAX_RECENT = 200;

export function initSocketServer(server: HttpServer): IOServer {
  io = new IOServer(server, {
    cors: { origin: ENV.corsOrigin, methods: ['GET', 'POST'] },
  });

  io.of(AGENT_NAMESPACE).on('connection', (socket) => {
    socket.emit('history', recentEvents);
  });

  return io;
}

export function emitEvent(event: AgentEvent): void {
  recentEvents.push(event);
  if (recentEvents.length > MAX_RECENT) recentEvents.shift();
  io?.of(AGENT_NAMESPACE).emit('event', event);
}

export function logEvent(level: 'info' | 'warn' | 'error', message: string): void {
  const ev: AgentEvent = { type: 'log', level, message, timestamp: new Date().toISOString() };
  // Mirror to stdout for operators tailing logs.
  const line = `[${ev.timestamp}] ${level.toUpperCase()} ${message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  emitEvent(ev);
}
