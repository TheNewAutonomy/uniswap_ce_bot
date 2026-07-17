# CLM Agent — Concentrated Liquidity Manager

An autonomous **Concentrated Liquidity Manager** for Uniswap v3 on **Arbitrum One**, with a
real-time web UI. The agent monitors LP positions, detects when they need rebalancing, and
either executes automatically (**autonomous** mode) or proposes changes for operator approval
(**supervised** mode).

It ships with a fully functional **simulation mode** (the default) so you can run the entire
system end-to-end — positions, fees, impermanent loss, rebalances, charts — without a funded
wallet or RPC key. Switch to live mode by setting `SIMULATION_MODE=false` and providing a
private key.

---

## Features

- **Position monitoring loop** (every 30–60s): pool price, in/out-of-range, accrued fees, IL.
- **Rebalance triggers**: range exit, proximity warning, volatility spike, fee harvest, time-based.
- **Volatility-scaled range strategy** with optional trend bias and automatic fee-tier selection.
- **Two operating modes**: supervised (human-in-the-loop approval queue) and autonomous
  (with a daily gas budget circuit breaker).
- **Safety guards**: minimum wallet balance, gas-efficiency threshold, explicit gas limits,
  input validation, and API rate limiting.
- **Web UI**: dashboard, history, analytics, and settings — dark trading aesthetic, live updates
  over WebSocket.
- **Storage**: SQLite (dev) or PostgreSQL (prod) with a single code path.

---

## Architecture

```
┌────────────┐   WebSocket /agent-events   ┌──────────────────────────────┐
│  React UI  │ ◀─────────────────────────▶ │  Backend (Node + TypeScript)  │
│ (Vite/TS)  │   REST /api/*               │  ┌────────────────────────┐  │
└────────────┘ ──────────────────────────▶ │  │ Agent loop (loop.ts)   │  │
                                            │  │  ├ position-manager    │  │
                                            │  │  ├ triggers / range    │  │
                                            │  │  └ executor (guards)   │  │
                                            │  ├ Market interface       │  │
                                            │  │  ├ SimulatedMarket     │  │
                                            │  │  └ OnchainMarket (ethers)│ │
                                            │  └ db (sqlite | postgres) │  │
                                            └──────────────┬───────────────┘
                                                           │ ethers.js
                                                  Uniswap v3 @ Arbitrum One
```

### Project structure

```
agent/                Agent process + core logic
  index.ts            Bootstrap: DB, market, runtime, HTTP/WebSocket server
  loop.ts             Monitoring loop, mode handling, proposal lifecycle
  position-manager.ts Position fetch, metrics, volatility, proposal building
  executor.ts         Pre-flight safety guards + rebalance execution & logging
  market.ts           Market interface (venue abstraction)
  simulation.ts       SimulatedMarket — offline market with real CLMM math
  chain.ts            OnchainMarket — Uniswap v3 via ethers.js
  range.ts            Tick/price math + range calculation strategy
  triggers.ts         Rebalance trigger evaluation
  db.ts               Async DB layer (SQLite / PostgreSQL)
  socket-server.ts    Socket.io event emitter (namespace /agent-events)
  config.ts           Env, defaults, Arbitrum addresses, token list
  types.ts            Shared domain types
api/
  server.ts           Express REST API + validation + rate limiting
ui/                   React (Vite + TS + Tailwind) frontend
scripts/
  verify-exec.ts      Standalone check of the rebalance execution path
  open-position.ts    Run-once: open the initial on-chain position (live mode)
docker-compose.yml    agent + API + UI + PostgreSQL
Dockerfile            Backend image
```

---

## Quick start (simulation mode)

Requires **Node.js 20+**.

```bash
# 1. Backend
npm install
cp .env.example .env          # defaults to SIMULATION_MODE=true
npm run dev                   # starts API + WebSocket on :8080 and the agent loop

# 2. Frontend (in a second terminal)
cd ui
npm install
npm run dev                   # Vite dev server on :5173 (proxies /api to :8080)
```

Open <http://localhost:5173>. The agent seeds a simulated ETH/USDC position, begins ticking,
and (in supervised mode) will surface rebalance proposals you can approve or reject. Flip the
mode toggle in the header to autonomous to let it execute on its own.

Verify the execution path directly:

```bash
npm run verify
```

---

## Configuration (`.env`)

| Variable | Description |
|---|---|
| `SIMULATION_MODE` | `true` = offline simulated market (no key/RPC). `false` = live on Arbitrum. |
| `PORT` | API/WebSocket port (default `8080`). |
| `CORS_ORIGIN` | Comma-separated allowed origins for the API. |
| `RPC_URL` | Arbitrum One RPC (Alchemy/Infura/QuickNode). Required when live. |
| `CHAIN_ID` | `42161` for Arbitrum One. |
| `AGENT_WALLET_PRIVATE_KEY` | Hot-wallet key. **Live mode only.** Never logged or sent to the UI. |
| `WALLET_ADDRESS` | Public address to observe read-only (optional). |
| `DB_DRIVER` | `sqlite` or `postgres`. |
| `SQLITE_PATH` | SQLite file path (default `./data/clm.db`). |
| `DATABASE_URL` | PostgreSQL connection string (when `DB_DRIVER=postgres`). |
| `TICK_INTERVAL_SECONDS` | Monitoring loop interval (default `45`). |

> The private key is read only from `.env` on the server. It is never written to the database,
> never logged, and never transmitted to the frontend.

---

## Docker Compose (agent + API + UI + PostgreSQL)

```bash
cp .env.example .env          # edit as needed
docker compose up --build
```

- UI: <http://localhost:8088>
- API/WebSocket: <http://localhost:8080>
- PostgreSQL: `localhost:5432` (`clm` / `clm`)

For live trading, set `SIMULATION_MODE=false`, `RPC_URL`, and `AGENT_WALLET_PRIVATE_KEY` in your
environment (or `.env`) before `docker compose up`.

---

## First-run experience

On first launch in **live** mode (no wallet configured), the UI shows a setup wizard:

1. Enter your RPC URL and paste your **public** wallet address.
2. Pick the first pair and an initial range-width multiplier.
3. The agent scans the wallet for existing Uniswap v3 positions and imports them.
4. It starts in **supervised** mode — you must explicitly switch to autonomous.

In **simulation** mode the wizard is skipped and a demo position is seeded automatically.

---

## Live mode & safety

> ⚠️ **Live execution moves real funds.** The on-chain executor (`chain.ts`) builds real
> `decreaseLiquidity` / `collect` / swap / `mint` transactions with explicit gas limits and
> slippage guards. Validate it against an Arbitrum fork (e.g. Anvil/Foundry) or a small test
> position before entrusting meaningful capital.

The agent only **monitors and rebalances existing positions** — it never opens the first one
on its own. Create the initial position deliberately with the run-once deploy script, then let
the agent manage it.

### Going live (runbook)

1. **Fund the wallet (Arbitrum One).** For `ETH/USDC` you can fund with **ETH only** — the deploy
   script wraps the needed ETH into WETH and swaps the rest to USDC for you. Keep enough native
   ETH for gas (the agent enforces a floor of `minWalletBalanceEth`, default `0.005`). Both
   tokens are needed for a centred position; the script sources them from your ETH.
2. **Configure `.env`:** `SIMULATION_MODE=false`, a real `RPC_URL`, and `AGENT_WALLET_PRIVATE_KEY`.
3. **Open the initial position** (dry run first — prints a plan, sends nothing):

```bash
npm run open-position -- --pair ETH/USDC --notional 80 --range-pct 20 --slippage 1
npm run open-position -- --pair ETH/USDC --notional 80 --range-pct 20 --slippage 1 --execute
```

4. **Start the agent** (`npm run dev` / `npm start`). It defaults to **supervised** mode: review
   and approve/reject each rebalance proposal from the UI.
5. **Switch to autonomous** when you're confident — toggle in the UI header or `POST /api/mode`
   `{ "mode": "AUTONOMOUS" }`. The daily gas budget and per-swap slippage guards stay in force.

> 💡 At ~$100 of capital the economics are thin: the `fee_harvest` ($25) trigger rarely fires and
> the gas-efficiency guard will skip most non–range-exit rebalances. It's a valid functional test,
> not a meaningful yield run.

Built-in protections:

- **Minimum wallet balance** — refuses to execute if native ETH would drop below the floor.
- **Daily gas budget** — autonomous-mode circuit breaker.
- **Gas-efficiency threshold** — skips a rebalance when estimated gas exceeds a configurable
  fraction of accrued fees (bypassed only on range-exit, where staying out is worse).
- **Slippage guards** — every swap (initial mint ratio + rebalance) is quoted via QuoterV2 and
  sent with an `amountOutMinimum` / `amountInMaximum` bound; `decreaseLiquidity` uses
  slippage-bounded `amount*Min`. A failed quote aborts the action rather than swapping unprotected.
- **Explicit gas limits** on every outbound transaction.
- **Input validation** (zod) on all settings and **rate limiting** on the API.

---

## API reference

| Method | Path | Description |
|---|---|---|
| GET | `/api/state` | Status, mode, portfolio, positions, pending proposals |
| GET | `/api/positions` | Active positions with live metrics |
| GET | `/api/history` | Rebalance log (filters: `pair`, `action`, `from`, `to`) |
| GET | `/api/proposals` | Pending proposals (supervised) |
| GET | `/api/proposals/history` | All proposals |
| POST | `/api/proposals/:id/approve` | Approve & execute a proposal |
| POST | `/api/proposals/:id/reject` | Reject a proposal |
| GET | `/api/analytics/wealth` | Wealth snapshot series (`range`) |
| GET | `/api/analytics/fees` | Daily + cumulative fee income |
| GET | `/api/analytics/summary` | Aggregate stats |
| GET | `/api/prices` | Price history + rebalance markers (`pair`, `range`) |
| GET/POST | `/api/settings` | Read / update agent configuration |
| GET/POST | `/api/pairs` | Read / update managed pairs |
| POST | `/api/mode` | Switch `SUPERVISED` ⇄ `AUTONOMOUS` |
| POST | `/api/status` | `running` / `paused` |
| POST | `/api/setup` | First-run setup |

WebSocket namespace: **`/agent-events`** — emits `log`, `status`, `positions`, `portfolio`,
`proposal_new`, `proposal_resolved`, `rebalance`, and `mode` events.

---

## Uniswap v3 addresses (Arbitrum One)

| Contract | Address |
|---|---|
| NonfungiblePositionManager | `0xC36442b4a4522E871399CD717aBDD847Ab11FE88` |
| SwapRouter02 | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` |
| Factory | `0x1F98431c8aD98523631AE4a59f267346ea31F984` |
| Quoter V2 | `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` |

---

## Production deployment notes

- Run the backend as a `systemd` service (or the provided Docker image) and put **Nginx** in
  front of the UI (the `ui/` image already bundles an Nginx config that proxies `/api` and
  `/socket.io` to the backend).
- Use PostgreSQL (`DB_DRIVER=postgres`) for durable history.
- Keep `.env` permissions tight (`chmod 600`) and never commit it.

## Out of scope (v1)

Multi-wallet support, mobile app, cross-chain, GMX/perp IL hedging, MEV/Flashbots protection,
and social/copy trading — all noted for a future v2.
