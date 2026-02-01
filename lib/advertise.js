#!/usr/bin/env node
/**
 * Bonjour Service Advertiser
 * Publishes OpenClaw gateway presence on the network
 */

const os = require('os');
const { Bonjour } = require('bonjour-service');
// Match OpenClaw's Bonjour service type (docs.openclaw.ai/gateway/bonjour)
const SERVICE_TYPE = 'openclaw-gw';

const DEFAULT_PORT = 18789;

class ServiceAdvertiser {
  constructor(options = {}) {
    this.options = {
      name: options.name || `openclaw-${os.hostname().split('.')[0]}`,
      port: options.port || DEFAULT_PORT,
      txt: options.txt || {}
    };
    this.bonjour = null;
    this.service = null;
  }

  /**
   * Start advertising the gateway service
   */
  start() {
    if (this.bonjour) {
      console.log('[advertise] Already advertising');
      return;
    }

    this.bonjour = new Bonjour();

    const txtRecord = {
      version: '1',
      role: this.options.txt.role || 'gateway',
      priority: String(this.options.txt.priority || 0),
      hostname: os.hostname(),
      ...this.options.txt
    };

    this.service = this.bonjour.publish({
      name: this.options.name,
      type: SERVICE_TYPE,
      port: this.options.port,
      txt: txtRecord
    });

    this.service.on('up', () => {
      console.log(`[advertise] Publishing _${SERVICE_TYPE}._tcp as "${this.options.name}" on port ${this.options.port}`);
    });

    this.service.on('error', (err) => {
      console.error(`[advertise] Error: ${err.message}`);
    });

    return this.service;
  }

  /**
   * Stop advertising
   */
  stop() {
    if (this.service) {
      this.service.stop();
      this.service = null;
    }
    if (this.bonjour) {
      this.bonjour.destroy();
      this.bonjour = null;
    }
    console.log('[advertise] Stopped advertising');
  }

  /**
   * Update TXT record (e.g., when role changes)
   */
  updateTxt(newTxt) {
    if (!this.service) {
      console.log('[advertise] Not currently advertising');
      return;
    }

    // bonjour-service doesn't support live TXT updates,
    // so we need to restart the service
    const wasRunning = !!this.service;
    this.stop();
    
    this.options.txt = { ...this.options.txt, ...newTxt };
    
    if (wasRunning) {
      this.start();
    }
  }

  /**
   * Get current service info
   */
  getInfo() {
    return {
      advertising: !!this.service,
      name: this.options.name,
      type: SERVICE_TYPE,
      port: this.options.port,
      txt: this.options.txt
    };
  }
}

// CLI
if (require.main === module) {
  const advertiser = new ServiceAdvertiser({
    name: process.argv[2] || undefined,
    port: parseInt(process.argv[3]) || DEFAULT_PORT,
    txt: {
      role: process.argv[4] || 'gateway'
    }
  });

  advertiser.start();

  console.log('[advertise] Advertising service (Ctrl+C to stop)...');
  console.log('[advertise] Info:', JSON.stringify(advertiser.getInfo(), null, 2));

  process.on('SIGINT', () => {
    advertiser.stop();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    advertiser.stop();
    process.exit(0);
  });
}

module.exports = { ServiceAdvertiser };
