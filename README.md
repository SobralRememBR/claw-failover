# 🦞 claw-failover

High-availability failover daemon for [OpenClaw](https://github.com/openclaw/openclaw).

Monitors your primary gateway and automatically promotes a secondary node when it fails. When the primary returns, state is migrated back seamlessly.

## Features

- **Automatic Failover** — Detects primary failure and promotes secondary
- **Bonjour Discovery** — Finds gateways on the network via mDNS
- **Weighted Health Checks** — TCP, HTTP, WebSocket, and mDNS monitoring
- **Credential Sync** — Keeps API keys in sync across nodes via SSH
- **Session Migration** — Transfers sessions, cron jobs, and configs
- **Graceful Failback** — Returns to primary when it recovers

## Quick Start

```bash
# Install
git clone https://github.com/openclaw/claw-failover
cd claw-failover
npm install
npm link  # Optional: adds 'claw-failover' to PATH

# Configure nodes
claw-failover nodes add mac-mini mac-mini.local 0 primary
claw-failover nodes add ubuntu-hub ubuntu-hub.local 1 server

# Import existing credentials
claw-failover sync import

# Start daemon
claw-failover start
```

## How It Works

```
┌─────────────────┐         ┌─────────────────┐
│   Mac mini      │◀───────▶│   Ubuntu Hub    │
│   (Primary)     │  health │   (Secondary)   │
│   priority: 0   │  checks │   priority: 1   │
└─────────────────┘         └─────────────────┘
         │                           │
         │ primary fails             │
         ▼                           ▼
┌─────────────────┐         ┌─────────────────┐
│   (offline)     │         │   Becomes       │
│                 │         │   Gateway       │
└─────────────────┘         └─────────────────┘
         │                           │
         │ primary returns           │
         ▼                           ▼
┌─────────────────┐         ┌─────────────────┐
│   Resumes as    │◀────────│   Migrates      │
│   Primary       │  state  │   Back to Node  │
└─────────────────┘         └─────────────────┘
```

## Commands

```bash
claw-failover start              # Start failover daemon
claw-failover discover scan      # Scan for gateways
claw-failover health             # Check primary health
claw-failover nodes list         # List configured nodes
claw-failover sync push          # Push credentials to nodes
claw-failover migrate export     # Export sessions
claw-failover install            # Install as system service
```

## Configuration

Nodes are stored in `~/.claw-failover-store.json`:

```json
{
  "nodes": {
    "mac-mini": { "priority": 0, "role": "primary", "host": "mac-mini.local" },
    "ubuntu-hub": { "priority": 1, "role": "server", "host": "ubuntu-hub.local" }
  },
  "credentials": {
    "anthropic": { "apiKey": "sk-ant-..." }
  }
}
```

Lower priority = higher preference for becoming primary.

## Health Scoring

| Check | Weight |
|-------|--------|
| mDNS Gone | 5 |
| TCP Refused | 4 |
| WebSocket Ping | 3 |
| HTTP /health | 2 |
| High Latency (>500ms) | 1 |

Failover triggers at score ≥10 within 30s window.

## Requirements

- Node.js 22.12+
- OpenClaw on all nodes
- SSH access between nodes

## License

MIT
