# Architecture

## Overview

claw-failover provides high-availability for OpenClaw by monitoring a primary gateway and automatically promoting a secondary node when the primary fails.

```
┌─────────────────┐         ┌─────────────────┐
│   Mac mini      │         │   Ubuntu Hub    │
│   (Primary)     │◀───────▶│   (Secondary)   │
│                 │  SSH    │                 │
│  ┌───────────┐  │  sync   │  ┌───────────┐  │
│  │ OpenClaw  │  │         │  │ OpenClaw  │  │
│  │ Gateway   │  │         │  │ Node/     │  │
│  └───────────┘  │         │  │ Standby   │  │
│                 │         │  └───────────┘  │
│  ┌───────────┐  │         │  ┌───────────┐  │
│  │ claw-     │  │         │  │ claw-     │  │
│  │ failover  │  │         │  │ failover  │  │
│  └───────────┘  │         │  └───────────┘  │
└─────────────────┘         └─────────────────┘
```

## Components

### State Machine

The daemon operates as a state machine with these states:

1. **INIT** — Discover gateways on the network
2. **NODE** — Monitor primary gateway health
3. **ELECTION** — Primary down; determine who takes over
4. **GATEWAY** — Running as failover gateway
5. **MIGRATE** — Primary returned; migrating state back

### Health Checker

Continuous monitoring with weighted checks:

| Check | Weight | Description |
|-------|--------|-------------|
| WebSocket Ping | 3 | WS connection failure |
| HTTP Health | 2 | /health endpoint failure |
| mDNS Gone | 5 | Bonjour service disappeared |
| TCP Refused | 4 | Connection refused |
| High Latency | 1 | Response >500ms |

Failover triggers when weighted score exceeds threshold within the failure window.

### Discovery

Gateway discovery chain:

1. **Bonjour** — Look for `_openclaw._tcp` service
2. **mDNS** — Resolve `.local` hostname
3. **Direct IP** — Try configured IP address

### Credential Store

Shared JSON file synchronized via SSH:

```json
{
  "version": 1,
  "credentials": { ... },
  "nodes": { ... },
  "sync": { "method": "ssh", "intervalMs": 300000 }
}
```

### Session Migration

On failover:
1. Export sessions, cron jobs, channel configs
2. Transfer to new gateway
3. Import and resume

On failback:
1. Export current state
2. Transfer back to primary
3. Primary resumes, secondary returns to NODE state

## Data Flow

```
Primary Gateway
       │
       │ health checks (5s interval)
       ▼
┌──────────────┐
│ Health Score │───▶ < threshold → continue monitoring
│ Calculation  │───▶ ≥ threshold → trigger failover
└──────────────┘
       │
       ▼ failover triggered
┌──────────────┐
│   Election   │───▶ lowest priority node wins
└──────────────┘
       │
       ▼ I win
┌──────────────┐
│ Session      │───▶ export from last known state
│ Migration    │───▶ import to new gateway
└──────────────┘
       │
       ▼
┌──────────────┐
│ New Gateway  │───▶ running, monitoring for primary return
└──────────────┘
```

## Failure Scenarios

### Primary Crash
1. Health checks fail
2. Score exceeds threshold
3. Election runs
4. Lowest priority available node becomes gateway
5. Sessions restored from last sync

### Network Partition
1. Secondary can't reach primary
2. Secondary promotes itself
3. When network heals, primary detected
4. State migrated back, secondary returns to monitoring

### Both Nodes Down
1. Sessions lost since last backup
2. Manual recovery required
3. Consider adding third node for quorum
