# claw-failover

OpenClaw failover daemon for high-availability multi-node setups.

## What It Does

- **Health Monitoring**: Continuously monitors the primary gateway with weighted health checks
- **Automatic Failover**: Promotes a secondary node to gateway when primary fails
- **Credential Sync**: Keeps API keys synchronized across all nodes via SSH
- **Session Migration**: Exports/imports sessions, cron jobs, and channel configs during failover
- **Graceful Failback**: Returns to primary when it recovers, migrating state back
- **Bonjour Discovery**: Automatically discovers gateways on the network via mDNS

## Installation

```bash
# Clone and install
cd ~/git/claw-failover
npm install

# Link CLI globally (optional)
npm link

# Install as system service
claw-failover install
```

## Quick Start

```bash
# Add nodes to the failover cluster
claw-failover nodes add mac-mini Elis-Mac-mini.local 0 primary
claw-failover nodes add ubuntu-hub openclaw-hub.local 1 server

# Import credentials from OpenClaw config
claw-failover sync import

# Start the failover daemon
claw-failover start
```

## Commands

| Command | Description |
|---------|-------------|
| `claw-failover start` | Start the failover daemon |
| `claw-failover discover [scan\|watch]` | Discover gateways on network |
| `claw-failover health [host]` | Check gateway health |
| `claw-failover nodes [list\|add\|remove]` | Manage cluster nodes |
| `claw-failover sync [push\|pull\|import]` | Sync credentials |
| `claw-failover migrate [export\|import\|transfer]` | Session migration |
| `claw-failover install` | Install as system service |
| `claw-failover store` | View credential store |

## Configuration

Nodes are stored in `~/.claw-failover-store.json`:

```json
{
  "version": 1,
  "credentials": {
    "anthropic": { "apiKey": "sk-ant-..." },
    "openai": { "apiKey": "sk-..." }
  },
  "nodes": {
    "mac-mini": {
      "priority": 0,
      "role": "primary",
      "host": "Elis-Mac-mini.local"
    },
    "ubuntu-hub": {
      "priority": 1,
      "role": "server", 
      "host": "openclaw-hub.local"
    }
  }
}
```

## States

```
INIT → NODE (monitoring) → ELECTION → GATEWAY (failover) → MIGRATE → NODE
```

- **INIT**: Discover gateways on network
- **NODE**: Monitor primary gateway health
- **ELECTION**: Primary down, determine who takes over (lowest priority wins)
- **GATEWAY**: Running as failover gateway
- **MIGRATE**: Primary returned, migrating state back

## Health Weights

| Check | Weight | Description |
|-------|--------|-------------|
| mDNS Gone | 5 | Bonjour service disappeared |
| TCP Refused | 4 | Connection refused |
| WebSocket Ping | 3 | WS connection failure |
| HTTP Health | 2 | /health endpoint failure |
| High Latency | 1 | Response >500ms |

Failover triggers when weighted score exceeds threshold (default: 10) within the failure window (default: 30s).

## Discovery

Gateways are discovered via:

1. **Bonjour/mDNS** — Look for `_openclaw._tcp` services
2. **Hostname resolution** — Try `.local` hostnames
3. **Direct IP** — Fall back to configured IPs

```bash
# Scan network for gateways
claw-failover discover scan

# Watch for gateway changes
claw-failover discover watch
```

## Session Migration

On failover, the daemon:
1. Loads sessions from last credential sync
2. Imports cron jobs
3. Starts gateway on failover node

On failback:
1. Exports current sessions
2. Transfers to primary via SSH
3. Stops local gateway
4. Returns to monitoring mode

```bash
# Manual export
claw-failover migrate export

# Transfer to node
claw-failover migrate transfer ubuntu-hub

# Pull from primary
claw-failover migrate pull mac-mini
```

## System Services

### macOS (launchd)
```bash
claw-failover install    # Install
claw-failover uninstall  # Uninstall
launchctl start ai.openclaw.failover
```

### Linux (systemd)
```bash
claw-failover install    # Install
claw-failover uninstall  # Uninstall
systemctl --user start claw-failover
```

## Requirements

- Node.js >= 22.12.0
- OpenClaw installed on all nodes
- SSH access between nodes (for credential sync and migration)

## Files

| Path | Description |
|------|-------------|
| `~/.claw-failover-store.json` | Credentials and node config |
| `~/.openclaw/failover-export/` | Session export directory |
| `/tmp/claw-failover.log` | Daemon log (macOS) |

## Architecture

See `references/architecture.md` for detailed system design.
