# Build Prompt: Concentrated Liquidity Manager (CLM) Agent with Web UI

## Project Overview

Build a **Concentrated Liquidity Manager (CLM) trading agent** with a web-based management interface. The agent actively manages liquidity positions on Uniswap v3 (or equivalent CLMM) deployed on a Layer 2 network, automatically rebalancing positions to keep them in-range and maximising fee income. The UI allows the operator to monitor positions, approve or reject proposed rebalances, and switch between supervised and fully autonomous modes.

---

## Target Network

Deploy on **Arbitrum One** as the primary target:
- Deep liquidity pools for major pairs (ETH/USDC, ETH/USDT, WBTC/ETH, ARB/ETH)
- Gas costs 10–50x lower than Ethereum mainnet, enabling frequent rebalancing without fee erosion
- Full Uniswap v3 deployment available at the canonical Arbitrum addresses
- Robust RPC infrastructure (Alchemy, Infura, QuickNode all supported)

Secondary consideration: **Base** (if stablecoin pairs are prioritised — deeper USDC liquidity).

---

## Technology Stack

### Backend / Agent
- **Runtime:** Node.js (TypeScript) or Python — choose based on preferred ecosystem
- **Blockchain interaction:** ethers.js v6 (Node) or web3.py / eth-brownie (Python)
- **Uniswap v3 SDK:** `@uniswap/v3-sdk` and `@uniswap/sdk-core` for position math, range calculation, and calldata generation
- **Price feeds:** Uniswap v3 on-chain TWAP (primary) + CoinGecko/CryptoCompare API (secondary cross-check)
- **Scheduler:** Node cron / APScheduler — tick every 30–60 seconds
- **Database:** SQLite (development) / PostgreSQL (production) — stores position history, trade log, wealth snapshots
- **WebSocket server:** Socket.io — real-time push of agent events, position updates, and pending proposals to the UI

### Frontend
- **Framework:** React (Vite) with TypeScript
- **Charts:** Recharts or lightweight-charts (TradingView library) for price and wealth charts
- **Wallet connection:** wagmi + viem for read-only wallet observation (the agent wallet itself is server-side; the UI wallet is for display and optional manual override signing)
- **Styling:** Tailwind CSS — dark terminal aesthetic appropriate for a trading tool
- **State:** Zustand for local UI state; Socket.io for live agent state

### Infrastructure
- Single VPS or home server (Ubuntu 22.04+), agent runs as a systemd service
- Nginx reverse proxy for the web UI
- Optional: Docker Compose for reproducible deployment

---

## Wallet Architecture

The agent uses a **dedicated hot wallet** (operator-provided private key, stored in `.env`, never in source code or UI):

```
AGENT_WALLET_PRIVATE_KEY=0x...
RPC_URL=https://arb-mainnet.g.alchemy.com/v2/YOUR_KEY
```

The UI connects to this wallet **read-only** via its public address — it displays balances, positions, and PnL but does not hold keys. In **supervised mode**, the agent prepares and signs transactions but holds them pending operator approval via the UI before broadcasting.

Operator provides wallet address on first-run setup screen. Agent monitors that address for token balances, open LP positions (via Uniswap v3 Position Manager NFT enumeration), and accrued fees.

---

## Agent Core Logic

### Position Monitoring Loop (runs every 30–60 seconds)

```
1. Fetch current pool price (sqrtPriceX96) from pool contract
2. Load all open positions for wallet from NonfungiblePositionManager
3. For each position:
   a. Calculate current tick vs position tickLower / tickUpper
   b. Calculate % distance from price to range boundaries
   c. Calculate accrued uncollected fees
   d. Calculate current IL vs hold value
4. Evaluate rebalance triggers (see below)
5. If trigger met → generate RebalanceProposal
6. In AUTONOMOUS mode → execute immediately
   In SUPERVISED mode → push proposal to UI queue, await approval
```

### Rebalance Triggers (configurable thresholds)

| Trigger | Default Threshold | Description |
|---|---|---|
| Range exit | Price outside tickLower–tickUpper | Position inactive, earning zero fees |
| Proximity warning | Price within 10% of range boundary | Proactive rebalance before exit |
| Volatility spike | 1h realised vol > 2× 24h average | Widen range to avoid rapid exits |
| Fee harvest | Uncollected fees > $X USD | Collect and optionally compound |
| Time-based | Every N hours regardless | Force range refresh in trending markets |

All thresholds must be configurable in the UI settings panel.

### Range Calculation Strategy

On each rebalance, the agent calculates a new price range using the following inputs:

1. **Current price** (mid-point)
2. **Short-term volatility estimate** — rolling 4h standard deviation of price returns, computed from on-chain TWAP snapshots stored in the database
3. **Trend bias** — optional: if price has moved directionally >X% in 24h, shift range asymmetrically in that direction
4. **Fee tier** — agent selects optimal fee tier (0.05%, 0.30%, 1.00%) based on current pair volatility:
   - Stablecoin pairs or tight pegs → 0.05%
   - Moderate volatility (ETH/USDC normal conditions) → 0.30%
   - High volatility or low-liquidity pairs → 1.00%

Range width formula (default):

```
rangePct = clamp(1.5 × 24hVolatility, minRange=2%, maxRange=40%)
tickLower = currentTick - (rangePct / 2) expressed in ticks
tickUpper = currentTick + (rangePct / 2) expressed in ticks
```

Round to nearest valid tick spacing for the selected fee tier.

### Rebalance Execution Steps

```
1. removeLiquidity (decreaseLiquidity + collect) — withdraw full position
2. Swap ~50% of one token to rebalance token ratio for new range
   (use Uniswap v3 Router, set slippage tolerance in settings, default 0.5%)
3. addLiquidity (mint) — open new position at calculated range
4. Log transaction hashes, gas cost, token amounts, range to database
```

Gas cost must be estimated before execution. If estimated gas cost > X% of accrued fees since last rebalance, skip rebalance and log the reason (configurable gas efficiency threshold).

---

## Operating Modes

### Supervised Mode (Human-in-the-Loop)

- Agent detects rebalance trigger → generates a **RebalanceProposal**
- Proposal is pushed via WebSocket to the UI and held in a pending queue
- Proposal expires after a configurable timeout (default: 15 minutes) — if no action taken, agent logs as skipped
- Operator sees proposal card in UI with:
  - Current range vs new proposed range (visual price chart overlay)
  - Estimated gas cost
  - Estimated fee income captured vs missed if delayed
  - Trigger reason
  - **Approve** / **Reject** buttons
- On Approve: agent signs and broadcasts transaction
- On Reject: agent logs rejection, does not retry until next trigger threshold is met

### Autonomous Mode

- Agent executes all rebalances automatically without UI interaction
- All actions are logged and visible in UI in real time
- Operator can switch mode at any time from UI (takes effect immediately)
- Optional: autonomous mode can have **daily spend limits** (max gas spend per day) as a circuit breaker

Mode toggle is a prominent switch in the UI header, colour-coded (amber = supervised, green = autonomous).

---

## Web UI — Page Structure

### 1. Dashboard (default view)

**Header bar:**
- Agent status indicator (running / paused / error) with coloured dot
- Current mode toggle: SUPERVISED ↔ AUTONOMOUS
- Wallet address (truncated, click to copy)
- Total portfolio value (USD)
- Last updated timestamp

**Pending Approvals Panel** (supervised mode only, hidden when empty):
- Card per pending proposal
- Shows: pair, current range, proposed range, trigger reason, gas estimate, time remaining before expiry
- Approve / Reject buttons per card
- Dismisses automatically on timeout

**Active Positions Grid:**
- One card per open LP position
- Shows: pair, fee tier, price range (tickLower–tickUpper in human-readable price), current price indicator on range bar, % in range, uncollected fees (token amounts + USD), current IL estimate, position age

**Price Chart:**
- TradingView lightweight chart or Recharts area chart
- Shows price history (1h / 24h / 7d toggle) with horizontal band overlays showing current LP range
- Historical range bands shown for closed positions (fainter colour)
- Rebalance events marked as vertical lines on the chart

### 2. History

**Rebalance Log table:**
- Timestamp, pair, action (rebalance / harvest / manual), old range, new range, gas cost (ETH + USD), fee income collected (USD), tx hash (linked to Arbiscan)
- Filterable by pair, date range, action type
- CSV export button

**Approval History** (supervised mode):
- Log of approved / rejected proposals with timestamp and reason if rejected

### 3. Analytics

**Wealth Over Time chart:**
- Area chart: total portfolio value in USD over time (daily snapshots)
- Overlaid line: equivalent hold value (what the tokens would be worth if never LPed)
- Gap between lines = LP performance (positive or negative)
- Time range: 7d / 30d / all-time

**Fee Income chart:**
- Bar chart of daily fee income in USD
- Running cumulative total

**Summary stats:**
- Total fees earned (all time)
- Total gas spent (all time)
- Net profit (fees − gas − IL)
- Best performing pair
- Average position active time (% of time in-range)

### 4. Settings

**Agent Configuration:**
- RPC URL
- Rebalance trigger thresholds (all values editable)
- Gas efficiency threshold (min fee/gas ratio)
- Default slippage tolerance
- Auto-compound fees on rebalance (toggle)
- Autonomous mode daily gas budget

**Position Configuration:**
- Active pairs to manage (add / remove)
- Per-pair: fee tier override, range width multiplier, min/max position size USD

**Notifications** (optional, nice to have):
- Webhook URL for Discord/Slack alerts on rebalance, range exit, errors

---

## Database Schema (simplified)

```sql
-- Wealth snapshots (taken every hour)
CREATE TABLE wealth_snapshots (
  id INTEGER PRIMARY KEY,
  timestamp DATETIME,
  total_value_usd DECIMAL,
  hold_value_usd DECIMAL,
  token_balances JSON
);

-- LP positions
CREATE TABLE positions (
  id INTEGER PRIMARY KEY,
  token_id INTEGER,           -- Uniswap NFT token ID
  pair TEXT,
  fee_tier INTEGER,
  tick_lower INTEGER,
  tick_upper INTEGER,
  liquidity TEXT,
  opened_at DATETIME,
  closed_at DATETIME,
  is_active BOOLEAN
);

-- Rebalance events
CREATE TABLE rebalance_events (
  id INTEGER PRIMARY KEY,
  timestamp DATETIME,
  pair TEXT,
  trigger_reason TEXT,
  old_tick_lower INTEGER,
  old_tick_upper INTEGER,
  new_tick_lower INTEGER,
  new_tick_upper INTEGER,
  gas_cost_eth DECIMAL,
  gas_cost_usd DECIMAL,
  fees_collected_usd DECIMAL,
  tx_hash TEXT,
  status TEXT              -- 'executed', 'approved', 'rejected', 'expired', 'skipped_gas'
);

-- Pending proposals (supervised mode queue)
CREATE TABLE proposals (
  id INTEGER PRIMARY KEY,
  created_at DATETIME,
  expires_at DATETIME,
  pair TEXT,
  trigger_reason TEXT,
  proposed_tick_lower INTEGER,
  proposed_tick_upper INTEGER,
  estimated_gas_usd DECIMAL,
  status TEXT,             -- 'pending', 'approved', 'rejected', 'expired'
  resolved_at DATETIME
);
```

---

## Key Uniswap v3 Contract Addresses (Arbitrum One)

```
NonfungiblePositionManager: 0xC36442b4a4522E871399CD717aBDD847Ab11FE88
SwapRouter02:               0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45
Factory:                    0x1F98431c8aD98523631AE4a59f267346ea31F984
Quoter V2:                  0x61fFE014bA17989E743c5F6cB21bF9697530B21e
```

Use the Uniswap v3 subgraph on The Graph (Arbitrum endpoint) for historical pool data.

---

## Security Requirements

- Private key stored only in `.env` file, never logged, never sent to frontend
- Frontend receives only signed transaction previews and read-only position data
- Input validation on all settings (prevent injection into RPC calls)
- Rate limiting on the local API (prevent external abuse if port exposed)
- Agent should refuse to execute if wallet balance would fall below a configurable minimum (protect against gas drain)
- All outbound transactions must include explicit gas limits (never rely on estimation alone in production)

---

## Deliverables

1. `/agent/` — Agent process (TypeScript or Python)
   - `index.ts` — main loop
   - `position-manager.ts` — position fetch, range calculation
   - `executor.ts` — transaction construction and signing
   - `db.ts` — database access layer
   - `socket-server.ts` — WebSocket event emitter

2. `/api/` — REST + WebSocket API layer
   - `GET /positions` — active positions
   - `GET /history` — rebalance log
   - `GET /proposals` — pending proposals (supervised mode)
   - `POST /proposals/:id/approve`
   - `POST /proposals/:id/reject`
   - `GET /analytics/wealth` — wealth snapshot series
   - `POST /settings` — update agent config
   - WebSocket namespace `/agent-events`

3. `/ui/` — React frontend (Vite + TypeScript)
   - All pages described above
   - Responsive down to tablet (1024px minimum)
   - Dark theme, terminal/trading aesthetic

4. `/docker-compose.yml` — Compose file for agent + API + UI + PostgreSQL

5. `README.md` — Setup, `.env` configuration, deployment instructions, first-run walkthrough

---

## First-Run Experience

On first launch, if no wallet address is configured:
1. Show setup wizard: enter RPC URL, paste wallet address (public only), set first pair and initial parameters
2. Agent scans wallet for existing Uniswap v3 positions and imports them
3. Agent enters SUPERVISED mode by default — operator must explicitly switch to AUTONOMOUS
4. Show a banner until the first position is successfully monitored

---

## Non-Goals (out of scope for v1)

- Multi-wallet support
- Mobile app
- Cross-chain (Arbitrum only for v1)
- GMX perpetuals integration (future v2 — IL hedging layer)
- MEV protection / Flashbots integration (future v2)
- Social/copy trading features
