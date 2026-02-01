# Configuration

## Config File

Create `~/.claw-failover.json`:

```json
{
  "nodes": {
    "mac-mini": {
      "priority": 0,
      "role": "primary",
      "host": "Elis-Mac-mini.local",
      "ip": "192.168.0.173",
      "user": "eli"
    },
    "ubuntu-hub": {
      "priority": 1,
      "role": "server",
      "host": "openclaw-hub.local",
      "ip": "192.168.0.161",
      "user": "openclaw"
    }
  },
  "health": {
    "checkIntervalMs": 5000,
    "failoverThreshold": 10,
    "failureWindowMs": 30000,
    "latencyThresholdMs": 500
  },
  "sync": {
    "method": "ssh",
    "intervalMs": 300000
  },
  "gateway": {
    "port": 18789
  }
}
```

## Node Configuration

| Field | Type | Description |
|-------|------|-------------|
| `priority` | number | Failover order (0 = highest priority) |
| `role` | string | `primary` or `server` |
| `host` | string | Hostname (preferably `.local`) |
| `ip` | string | Fallback IP address |
| `user` | string | SSH username for sync |

## Health Configuration

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `checkIntervalMs` | number | 5000 | How often to check health |
| `failoverThreshold` | number | 10 | Weighted score to trigger failover |
| `failureWindowMs` | number | 30000 | Time window for accumulating failures |
| `latencyThresholdMs` | number | 500 | Latency considered "high" |

## Sync Configuration

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `method` | string | `ssh` | Sync method (only `ssh` supported) |
| `intervalMs` | number | 300000 | How often to sync credentials |

## Environment Variables

| Variable | Description |
|----------|-------------|
| `CLAW_FAILOVER_CONFIG` | Path to config file |
| `CLAW_FAILOVER_LOG_LEVEL` | Log level (debug/info/warn/error) |
| `OPENCLAW_GATEWAY_TOKEN` | Gateway auth token |

## Health Weight Tuning

Adjust weights in `scripts/health-check.js`:

```javascript
const HEALTH_WEIGHTS = {
  websocketPing: 3,   // WS connection failure
  httpHealth: 2,      // /health endpoint failure
  mdnsGone: 5,        // mDNS service disappeared
  tcpRefused: 4,      // TCP connection refused
  highLatency: 1      // Response >500ms
};
```

Higher weights = more impact on failover decision.

## SSH Setup

For passwordless sync, set up SSH keys:

```bash
# On primary
ssh-keygen -t ed25519 -C "claw-failover"
ssh-copy-id openclaw@ubuntu-hub.local

# On secondary
ssh-keygen -t ed25519 -C "claw-failover"
ssh-copy-id eli@Elis-Mac-mini.local
```

## Adding a New Node

1. Install OpenClaw and claw-failover on new node
2. Add node to config on all existing nodes:
   ```json
   "new-node": {
     "priority": 2,
     "role": "server",
     "host": "new-node.local"
   }
   ```
3. Set up SSH keys between all nodes
4. Run `claw-credential-sync push` to sync
5. Start `claw-failover` on new node
