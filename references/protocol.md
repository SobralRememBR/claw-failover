# Migration Protocol

## Overview

This document describes the protocol for migrating OpenClaw state between nodes during failover and failback.

## Failover Sequence

```
┌──────────────────────────────────────────────────────────────┐
│                    FAILOVER SEQUENCE                         │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  1. Primary fails health checks                              │
│     └─▶ Score exceeds threshold                              │
│                                                              │
│  2. Election starts                                          │
│     └─▶ All nodes check their priority                       │
│     └─▶ Lowest priority wins                                 │
│                                                              │
│  3. Winner announces leadership                              │
│     └─▶ Updates credential store                             │
│     └─▶ Notifies other nodes (if reachable)                  │
│                                                              │
│  4. Session recovery                                         │
│     └─▶ Load last synced sessions                            │
│     └─▶ Import cron jobs                                     │
│     └─▶ Restore channel configs                              │
│                                                              │
│  5. Gateway startup                                          │
│     └─▶ Start OpenClaw gateway                               │
│     └─▶ Resume message handling                              │
│                                                              │
│  6. Monitor for primary return                               │
│     └─▶ Check primary health periodically                    │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

## Failback Sequence

```
┌──────────────────────────────────────────────────────────────┐
│                    FAILBACK SEQUENCE                         │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  1. Primary returns                                          │
│     └─▶ Health checks pass                                   │
│                                                              │
│  2. State export                                             │
│     └─▶ Export current sessions                              │
│     └─▶ Export cron jobs                                     │
│     └─▶ Export channel state                                 │
│                                                              │
│  3. State transfer                                           │
│     └─▶ SCP export to primary                                │
│     └─▶ Verify transfer success                              │
│                                                              │
│  4. Primary import                                           │
│     └─▶ Primary imports state                                │
│     └─▶ Primary resumes as gateway                           │
│                                                              │
│  5. Secondary shutdown                                       │
│     └─▶ Stop local gateway                                   │
│     └─▶ Return to NODE state                                 │
│     └─▶ Resume monitoring                                    │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

## Export Format

### state.json

```json
{
  "exportedAt": "2026-02-01T10:30:00Z",
  "exportedBy": "ubuntu-hub",
  "version": 1,
  "sessions": [
    {
      "id": "session-123",
      "channel": "whatsapp",
      "userId": "+1234567890",
      "messages": [...],
      "createdAt": "...",
      "updatedAt": "..."
    }
  ],
  "cron": [
    {
      "id": "job-456",
      "schedule": { "kind": "every", "everyMs": 3600000 },
      "payload": { "kind": "systemEvent", "text": "..." },
      "enabled": true
    }
  ],
  "channels": {
    "whatsapp": {
      "dm": { "policy": "open" }
    }
  }
}
```

## Sync Protocol

### Credential Sync

Every 5 minutes (configurable):

1. Primary updates `~/.claw-failover-store.json`
2. SCP to all secondary nodes
3. Secondaries reload store

### Session Backup

Continuous (via OpenClaw internal):

1. Sessions persisted to `~/.openclaw/sessions/`
2. Synced via credential sync mechanism

## Error Handling

### Transfer Failure

If state transfer fails during failback:

1. Retry 3 times with exponential backoff
2. If still failing, stay as gateway
3. Alert via configured channels
4. Manual intervention required

### Partial State

If import partially succeeds:

1. Log which items failed
2. Continue with successful imports
3. Alert about failed items
4. Manual recovery for failed items

### Split Brain

If two nodes both think they're primary:

1. Compare `updatedAt` in credential store
2. Node with older claim yields
3. State merged (newer wins per-item)
4. Alert about conflict

## Message Continuity

### During Failover

- Messages may be lost during health check window
- Channels reconnect to new gateway
- Users may see brief disconnect

### Best Practices

1. Keep `failureWindowMs` short for faster failover
2. Keep `checkIntervalMs` short for faster detection
3. Trade-off: faster detection = more network overhead

## Future Improvements

- [ ] WebSocket-based state sync (lower latency)
- [ ] Raft consensus for multi-node quorum
- [ ] Automatic conflict resolution
- [ ] Message queue for zero-loss failover
