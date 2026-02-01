#!/usr/bin/env node
/**
 * claw-failover - OpenClaw Failover Daemon
 * 
 * Monitors primary gateway health and automatically promotes
 * secondary nodes when primary fails.
 */

const { FailoverStateMachine, STATES } = require('../lib/state-machine');
const { LeaderElection } = require('../lib/election');
const { CredentialStore } = require('../lib/store');
const { HealthChecker } = require('./health-check');
const { GatewayDiscovery } = require('./discovery');

const DEFAULT_CONFIG = {
  checkIntervalMs: 5000,
  failoverThreshold: 10,
  failureWindowMs: 30000
};

class FailoverDaemon {
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.store = new CredentialStore();
    this.stateMachine = new FailoverStateMachine();
    this.election = new LeaderElection(this.store);
    this.healthChecker = null;
    this.discovery = new GatewayDiscovery();
    this.primaryGateway = null;
    this.checkInterval = null;
  }

  async start() {
    console.log('[daemon] Starting claw-failover daemon...');
    this.setupEventHandlers();
    await this.init();
  }

  setupEventHandlers() {
    this.stateMachine.on('node', () => this.startMonitoring());
    this.stateMachine.on('election', () => this.runElection());
    this.stateMachine.on('gateway', () => this.becomeGateway());
    this.stateMachine.on('migrate', () => this.migrateBack());
    this.stateMachine.on('shutdown', () => this.shutdown());
  }

  async init() {
    console.log('[daemon] Discovering gateways...');
    
    try {
      this.primaryGateway = await this.discovery.findPrimary();
      
      if (this.primaryGateway) {
        console.log(`[daemon] Found primary: ${this.primaryGateway.host}`);
        this.stateMachine.transition('gatewayFound', { gateway: this.primaryGateway });
      } else {
        console.log('[daemon] No primary gateway found');
        this.stateMachine.transition('noGateway');
      }
    } catch (err) {
      console.error(`[daemon] Discovery failed: ${err.message}`);
      this.stateMachine.transition('noGateway');
    }
  }

  startMonitoring() {
    console.log('[daemon] Starting health monitoring...');
    
    this.healthChecker = new HealthChecker(this.primaryGateway, {
      threshold: this.config.failoverThreshold,
      windowMs: this.config.failureWindowMs
    });

    this.checkInterval = setInterval(async () => {
      const health = await this.healthChecker.check();
      
      if (health.shouldFailover) {
        console.log(`[daemon] Failover triggered! Score: ${health.score}`);
        clearInterval(this.checkInterval);
        this.stateMachine.transition('primaryDown', { health });
      }
    }, this.config.checkIntervalMs);
  }

  async runElection() {
    console.log('[daemon] Running election...');
    
    const result = await this.election.startElection([this.primaryGateway?.id]);
    
    if (result?.isMe) {
      this.stateMachine.transition('iWin');
    } else {
      console.log(`[daemon] ${result?.winner} won the election`);
      this.stateMachine.transition('otherWins');
    }
  }

  async becomeGateway() {
    console.log('[daemon] Becoming gateway...');
    
    // TODO: Start OpenClaw gateway
    // TODO: Import sessions from last known state
    // TODO: Restore channel configurations
    
    this.election.announceLeadership();
    
    // Monitor for primary return
    this.monitorPrimaryReturn();
  }

  monitorPrimaryReturn() {
    console.log('[daemon] Monitoring for primary return...');
    
    this.checkInterval = setInterval(async () => {
      const primaryBack = await this.discovery.checkPrimary(this.primaryGateway);
      
      if (primaryBack) {
        console.log('[daemon] Primary is back!');
        clearInterval(this.checkInterval);
        this.stateMachine.transition('primaryReturns');
      }
    }, this.config.checkIntervalMs);
  }

  async migrateBack() {
    console.log('[daemon] Migrating state back to primary...');
    
    try {
      // TODO: Export current sessions
      // TODO: Export cron jobs
      // TODO: Transfer to primary
      // TODO: Stop local gateway
      
      console.log('[daemon] Migration complete');
      this.stateMachine.transition('migrationComplete');
    } catch (err) {
      console.error(`[daemon] Migration failed: ${err.message}`);
      this.stateMachine.transition('migrationFailed');
    }
  }

  shutdown() {
    console.log('[daemon] Shutting down...');
    if (this.checkInterval) clearInterval(this.checkInterval);
    process.exit(0);
  }
}

// Main
if (require.main === module) {
  const daemon = new FailoverDaemon();
  
  process.on('SIGINT', () => daemon.shutdown());
  process.on('SIGTERM', () => daemon.shutdown());
  
  daemon.start().catch(err => {
    console.error(`[daemon] Fatal error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { FailoverDaemon };
