# claw-failover

OpenClaw failover daemon for high-availability multi-node setups.

## What It Does

- **Health Monitoring**: Continuously monitors the primary gateway with weighted health checks
- **Automatic Failover**: Promotes a secondary node to gateway when primary fails
- **Credential Sync**: Keeps API keys synchronized across all nodes via SSH
- **Session Migration**: Exports/imports sessions, cron jobs, and channel configs during failover
- **Graceful Failback**: Returns to primary when it recovers, migrating state back

## Installation

```bash
# Clone and install
cd ~/git/claw-failover
npm install

# Install as system service
npm run install-service
```

## Quick Start

```bash
# Run failover daemon
npm start

# Or directly
node scripts/claw-failover.js
```

## Configuration

Create `~/.claw-failover.json`:

```json
{
  "nodes": {
    "mac-mini": {
      "priority": 0,
      "host": "Elis-Mac-mini.local",
      "role": "primary"
    },
    "ubuntu-hub": {
      "priority": 1,
      "host": "openclaw-hub.local",
      "role": "server"
    }
  },
  "health": {
    "checkIntervalMs": 5000,
    "failoverThreshold": 10,
    "failureWindowMs": 30000
  },
  "sync": {
    "method": "ssh",
    "intervalMs": 300000
  }
}
```

## Commands

| Command | Description |
|---------|-------------|
| `claw-failover` | Run the failover daemon |
| `claw-credential-sync` | Manually sync credentials to all nodes |
| `claw-session-migrate` | Manually migrate sessions between nodes |

## States

```
INIT → NODE (monitoring) → ELECTION → GATEWAY (failover) → MIGRATE → NODE
```

- **INIT**: Discover gateways on network
- **NODE**: Monitor primary gateway health
- **ELECTION**: Primary down, determine who takes over
- **GATEWAY**: Running as failover gateway
- **MIGRATE**: Primary returned, migrating state back

## Health Weights

| Check | Weight | Description |
|-------|--------|-------------|
| WebSocket Ping | 3 | WS connection failure |
| HTTP Health | 2 | /health endpoint failure |
| mDNS Gone | 5 | Bonjour service disappeared |
| TCP Refused | 4 | Connection refused |
| High Latency | 1 | Response >500ms |

Failover triggers when weighted score exceeds threshold (default: 10).

## Requirements

- Node.js >= 22.12.0
- OpenClaw installed on all nodes
- SSH access between nodes (for credential sync)
