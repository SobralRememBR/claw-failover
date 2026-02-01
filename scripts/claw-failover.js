#!/usr/bin/env node
/**
 * claw-failover - OpenClaw Failover Daemon
 * 
 * Monitors primary gateway health and automatically promotes
 * secondary nodes when primary fails.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { FailoverStateMachine, STATES } = require('../lib/state-machine');
const { LeaderElection } = require('../lib/election');
const { CredentialStore } = require('../lib/store');
const { ServiceAdvertiser } = require('../lib/advertise');
const { HealthChecker } = require('./health-check');
const { GatewayDiscovery } = require('./discovery');
const { SessionMigration } = require('./session-migrate');

const CONFIG_PATH = path.join(os.homedir(), '.claw-failover.json');

const DEFAULT_CONFIG = {
  checkIntervalMs: 5000,
  failoverThreshold: 10,
  failureWindowMs: 30000,
  primaryReturnCheckMs: 10000
};

class FailoverDaemon {
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...this.loadConfig(), ...config };
    this.store = new CredentialStore();
    this.stateMachine = new FailoverStateMachine();
    this.election = new LeaderElection(this.store);
    this.discovery = new GatewayDiscovery(this.store);
    this.migration = new SessionMigration(this.store);
    this.healthChecker = null;
    this.advertiser = null;
    this.primaryGateway = null;
    this.checkInterval = null;
    this.stopping = false;
  }

  loadConfig() {
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      }
    } catch (err) {
      console.error(`[daemon] Failed to load config: ${err.message}`);
    }
    return {};
  }

  async start() {
    console.log('╔════════════════════════════════════════════╗');
    console.log('║       🦞 claw-failover daemon v0.1.0       ║');
    console.log('╚════════════════════════════════════════════╝');
    console.log(`[daemon] Host: ${os.hostname()}`);
    console.log(`[daemon] Config: ${JSON.stringify(this.config, null, 2)}`);
    console.log('');

    this.setupEventHandlers();
    await this.init();
  }

  setupEventHandlers() {
    this.stateMachine.on('transition', ({ from, to, event }) => {
      console.log(`[daemon] State: ${from} → ${to} (${event})`);
    });

    this.stateMachine.on('node', () => this.startMonitoring());
    this.stateMachine.on('election', () => this.runElection());
    this.stateMachine.on('gateway', () => this.becomeGateway());
    this.stateMachine.on('migrate', () => this.migrateBack());
    this.stateMachine.on('shutdown', () => this.shutdown());
  }

  async init() {
    console.log('[daemon] 🔍 Discovering gateways...');
    
    try {
      // First try Bonjour discovery
      const services = await this.discovery.discoverAll(3000);
      
      if (services.length > 0) {
        console.log(`[daemon] Found ${services.length} gateway(s) via Bonjour`);
        
        // Find the primary (by TXT record or first available)
        this.primaryGateway = services.find(s => s.txt?.role === 'primary') || services[0];
        console.log(`[daemon] Primary: ${this.primaryGateway.host}:${this.primaryGateway.port}`);
        
        this.stateMachine.transition('gatewayFound', { gateway: this.primaryGateway });
      } else {
        // Fall back to configured primary
        this.primaryGateway = await this.discovery.findPrimary();
        
        if (this.primaryGateway) {
          console.log(`[daemon] Found primary via config: ${this.primaryGateway.host}`);
          this.stateMachine.transition('gatewayFound', { gateway: this.primaryGateway });
        } else {
          console.log('[daemon] ⚠️  No primary gateway found!');
          this.stateMachine.transition('noGateway');
        }
      }
    } catch (err) {
      console.error(`[daemon] Discovery failed: ${err.message}`);
      this.stateMachine.transition('noGateway');
    }
  }

  startMonitoring() {
    console.log('[daemon] 👁️  Starting health monitoring...');
    
    this.healthChecker = new HealthChecker(this.primaryGateway, {
      threshold: this.config.failoverThreshold,
      windowMs: this.config.failureWindowMs
    });

    this.checkInterval = setInterval(async () => {
      if (this.stopping) return;

      try {
        const health = await this.healthChecker.check();
        
        if (health.shouldFailover) {
          console.log(`[daemon] 🚨 Failover triggered! Score: ${health.windowScore}/${health.threshold}`);
          this.stopInterval();
          this.stateMachine.transition('primaryDown', { health });
        }
      } catch (err) {
        console.error(`[daemon] Health check error: ${err.message}`);
      }
    }, this.config.checkIntervalMs);

    console.log(`[daemon] Checking every ${this.config.checkIntervalMs}ms, threshold: ${this.config.failoverThreshold}`);
  }

  async runElection() {
    console.log('[daemon] 🗳️  Running leader election...');
    
    try {
      const failedNodes = this.primaryGateway?.id ? [this.primaryGateway.id] : [];
      const result = await this.election.startElection(failedNodes);
      
      if (result?.isMe) {
        console.log('[daemon] 🎉 I won the election!');
        this.stateMachine.transition('iWin');
      } else if (result?.winner) {
        console.log(`[daemon] ${result.winner} won the election`);
        this.stateMachine.transition('otherWins');
      } else {
        console.log('[daemon] Election inconclusive, becoming gateway anyway');
        this.stateMachine.transition('iWin');
      }
    } catch (err) {
      console.error(`[daemon] Election error: ${err.message}`);
      // If election fails, try to become gateway anyway
      this.stateMachine.transition('iWin');
    }
  }

  async becomeGateway() {
    console.log('[daemon] 🚀 Becoming failover gateway...');
    
    try {
      // Start advertising ourselves as the gateway
      this.advertiser = new ServiceAdvertiser({
        txt: {
          role: 'failover-gateway',
          priority: String(this.election.priority?.getLocalPriority() || 99),
          failoverFrom: this.primaryGateway?.host || 'unknown'
        }
      });
      this.advertiser.start();

      // Announce leadership
      this.election.announceLeadership();

      // Try to restore sessions from last known state
      try {
        await this.migration.importState();
        console.log('[daemon] Restored sessions from backup');
      } catch (err) {
        console.log(`[daemon] No sessions to restore: ${err.message}`);
      }

      // TODO: Actually start OpenClaw gateway here
      console.log('[daemon] ⚠️  TODO: Start openclaw gateway command');

      // Monitor for primary return
      this.monitorPrimaryReturn();

    } catch (err) {
      console.error(`[daemon] Failed to become gateway: ${err.message}`);
    }
  }

  monitorPrimaryReturn() {
    console.log('[daemon] 👀 Monitoring for primary return...');
    
    this.checkInterval = setInterval(async () => {
      if (this.stopping) return;

      try {
        const primaryBack = await this.discovery.checkPrimary(this.primaryGateway);
        
        if (primaryBack) {
          console.log('[daemon] 🎊 Primary is back!');
          this.stopInterval();
          this.stateMachine.transition('primaryReturns');
        }
      } catch (err) {
        console.error(`[daemon] Primary check error: ${err.message}`);
      }
    }, this.config.primaryReturnCheckMs);
  }

  async migrateBack() {
    console.log('[daemon] 📦 Migrating state back to primary...');
    
    try {
      // Export current state
      await this.migration.exportState();
      
      // Transfer to primary
      const nodes = this.store.getNodesByPriority();
      const primary = nodes.find(n => n.role === 'primary') || nodes[0];
      
      if (primary) {
        await this.migration.transferTo(primary);
        console.log('[daemon] State transferred to primary');
      }

      // Stop advertising
      if (this.advertiser) {
        this.advertiser.stop();
        this.advertiser = null;
      }

      // TODO: Stop OpenClaw gateway here
      console.log('[daemon] ⚠️  TODO: Stop openclaw gateway command');

      console.log('[daemon] ✅ Migration complete');
      this.stateMachine.transition('migrationComplete');

    } catch (err) {
      console.error(`[daemon] Migration failed: ${err.message}`);
      this.stateMachine.transition('migrationFailed');
    }
  }

  stopInterval() {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
  }

  shutdown() {
    console.log('[daemon] 👋 Shutting down...');
    this.stopping = true;
    this.stopInterval();
    
    if (this.advertiser) {
      this.advertiser.stop();
    }
    
    process.exit(0);
  }

  getStatus() {
    return {
      state: this.stateMachine.getState(),
      primaryGateway: this.primaryGateway,
      isGateway: this.stateMachine.isGateway(),
      health: this.healthChecker?.getStats() || null,
      history: this.stateMachine.getHistory()
    };
  }
}

// Main
if (require.main === module) {
  const daemon = new FailoverDaemon();
  
  process.on('SIGINT', () => {
    console.log('\n[daemon] Received SIGINT');
    daemon.shutdown();
  });

  process.on('SIGTERM', () => {
    console.log('\n[daemon] Received SIGTERM');
    daemon.shutdown();
  });

  daemon.start().catch(err => {
    console.error(`[daemon] Fatal error: ${err.message}`);
    console.error(err.stack);
    process.exit(1);
  });
}

module.exports = { FailoverDaemon };
