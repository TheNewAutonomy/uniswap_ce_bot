import { createServer } from 'node:http';
import { ENV } from './config.js';
import { initDb } from './db.js';
import { initSocketServer, logEvent } from './socket-server.js';
import { AgentRuntime } from './loop.js';
import { SimulatedMarket } from './simulation.js';
import { OnchainMarket } from './chain.js';
import { createApiServer } from '../api/server.js';
import type { Market } from './market.js';

async function main(): Promise<void> {
  await initDb();

  let market: Market;
  if (ENV.simulationMode) {
    market = new SimulatedMarket(ENV.walletAddress || undefined);
  } else {
    market = new OnchainMarket();
  }

  const runtime = new AgentRuntime(market);
  const app = createApiServer(runtime);
  const server = createServer(app);
  initSocketServer(server);

  server.listen(ENV.port, () => {
    logEvent('info', `CLM Agent API + WebSocket listening on :${ENV.port}`);
    logEvent('info', `Wallet under management: ${market.walletAddress}`);
  });

  await runtime.start();

  const shutdown = () => {
    logEvent('warn', 'Shutting down…');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
