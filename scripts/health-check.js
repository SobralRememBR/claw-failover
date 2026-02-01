#!/usr/bin/env node
/**
 * Dynamic Health Checker
 * Weighted health scoring for failover decisions
 */

const http = require('http');
const net = require('net');
const { GatewayDiscovery } = require('./discovery');

const HEALTH_WEIGHTS = {
  websocketPing: 3,
  httpHealth: 2,
  mdnsGone: 5,
  tcpRefused: 4,
  highLatency: 1
};

const DEFAULT_OPTIONS = {
  threshold: 10,
  windowMs: 30000,
  latencyThresholdMs: 500,
  checkTimeoutMs: 5000
};

class HealthChecker {
  constructor(gateway, options = {}) {
    this.gateway = gateway;
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.failures = [];
    this.discovery = new GatewayDiscovery();
    this.lastMdnsCheck = null;
    this.mdnsWasUp = true;
  }

  /**
   * Run all health checks and calculate weighted score
   */
  async check() {
    const now = Date.now();
    const checks = await this.runChecks();
    
    // Calculate weighted score from current failures
    let immediateScore = 0;
    for (const [check, failed] of Object.entries(checks)) {
      if (failed && HEALTH_WEIGHTS[check]) {
        immediateScore += HEALTH_WEIGHTS[check];
        this.failures.push({ check, timestamp: now, weight: HEALTH_WEIGHTS[check] });
      }
    }

    // Prune old failures outside window
    this.failures = this.failures.filter(
      f => now - f.timestamp < this.options.windowMs
    );

    // Calculate total score from failure window
    const windowScore = this.failures.reduce((sum, f) => sum + f.weight, 0);

    const shouldFailover = windowScore >= this.options.threshold;

    const result = {
      timestamp: new Date().toISOString(),
      gateway: {
        host: this.gateway?.host,
        ip: this.gateway?.ip,
        port: this.gateway?.port
      },
      checks,
      immediateScore,
      windowScore,
      threshold: this.options.threshold,
      shouldFailover,
      failureCount: this.failures.length,
      windowMs: this.options.windowMs
    };

    if (shouldFailover) {
      console.log(`[health] ⚠️  FAILOVER TRIGGERED - Score: ${windowScore}/${this.options.threshold}`);
    }

    return result;
  }

  /**
   * Run individual health checks
   */
  async runChecks() {
    const results = {
      tcpRefused: false,
      httpHealth: false,
      highLatency: false,
      websocketPing: false,
      mdnsGone: false
    };

    if (!this.gateway?.ip && !this.gateway?.host) {
      console.log('[health] No gateway configured');
      results.tcpRefused = true;
      results.mdnsGone = true;
      return results;
    }

    // Resolve IP if needed
    let ip = this.gateway.ip;
    if (!ip && this.gateway.host) {
      ip = await this.discovery.resolveHost(this.gateway.host);
      if (!ip) {
        console.log(`[health] Could not resolve ${this.gateway.host}`);
        results.tcpRefused = true;
        results.mdnsGone = true;
        return results;
      }
    }

    const port = this.gateway.port || 18789;

    // Run checks in parallel
    const [tcpResult, httpResult, mdnsResult] = await Promise.all([
      this.checkTCP(ip, port),
      this.checkHTTP(ip, port),
      this.checkMDNS()
    ]);

    // TCP check
    results.tcpRefused = !tcpResult.connected;
    results.highLatency = tcpResult.connected && tcpResult.latency > this.options.latencyThresholdMs;

    // HTTP check
    results.httpHealth = !httpResult;

    // mDNS check
    results.mdnsGone = mdnsResult.gone;

    // Log check results
    const status = Object.entries(results)
      .filter(([_, failed]) => failed)
      .map(([check]) => check);
    
    if (status.length > 0) {
      console.log(`[health] Failed checks: ${status.join(', ')}`);
    } else {
      console.log(`[health] All checks passed (latency: ${tcpResult.latency}ms)`);
    }

    return results;
  }

  /**
   * TCP connection check with latency measurement
   */
  checkTCP(ip, port) {
    return new Promise((resolve) => {
      const start = Date.now();
      const socket = new net.Socket();
      
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve({ connected: false, latency: Infinity });
      }, this.options.checkTimeoutMs);

      socket.connect(port, ip, () => {
        clearTimeout(timeout);
        const latency = Date.now() - start;
        socket.destroy();
        resolve({ connected: true, latency });
      });

      socket.on('error', (err) => {
        clearTimeout(timeout);
        resolve({ connected: false, latency: Infinity, error: err.code });
      });
    });
  }

  /**
   * HTTP /health endpoint check
   */
  checkHTTP(ip, port) {
    return new Promise((resolve) => {
      const req = http.get({
        hostname: ip,
        port: port,
        path: '/health',
        timeout: this.options.checkTimeoutMs
      }, (res) => {
        // Consume response to free socket
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 400);
      });

      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    });
  }

  /**
   * mDNS presence check
   * Returns { gone: true } if service disappeared
   */
  async checkMDNS() {
    const now = Date.now();
    
    // Only check mDNS every 10 seconds to reduce overhead
    if (this.lastMdnsCheck && now - this.lastMdnsCheck < 10000) {
      return { gone: !this.mdnsWasUp };
    }
    
    this.lastMdnsCheck = now;

    try {
      // Quick scan for our gateway
      const services = await this.discovery.discoverAll(1500);
      
      const found = services.some(s => 
        s.host === this.gateway.host ||
        s.ip === this.gateway.ip ||
        s.id === this.gateway.id
      );

      // Track state changes
      if (this.mdnsWasUp && !found) {
        console.log('[health] mDNS service disappeared!');
      } else if (!this.mdnsWasUp && found) {
        console.log('[health] mDNS service reappeared');
      }

      this.mdnsWasUp = found;
      return { gone: !found };

    } catch (err) {
      console.log(`[health] mDNS check error: ${err.message}`);
      return { gone: false }; // Don't penalize on error
    }
  }

  /**
   * Get current failure stats
   */
  getStats() {
    const now = Date.now();
    const recentFailures = this.failures.filter(
      f => now - f.timestamp < this.options.windowMs
    );

    return {
      gateway: this.gateway,
      windowMs: this.options.windowMs,
      threshold: this.options.threshold,
      currentScore: recentFailures.reduce((sum, f) => sum + f.weight, 0),
      failureCount: recentFailures.length,
      recentFailures: recentFailures.slice(-10).map(f => ({
        check: f.check,
        weight: f.weight,
        age: `${Math.round((now - f.timestamp) / 1000)}s ago`
      }))
    };
  }

  /**
   * Reset failure history
   */
  reset() {
    this.failures = [];
    this.mdnsWasUp = true;
    console.log('[health] Failure history reset');
  }
}

// CLI
if (require.main === module) {
  const gateway = {
    host: process.argv[2] || 'Elis-Mac-mini.local',
    ip: process.argv[3] || null,
    port: parseInt(process.argv[4]) || 18789
  };

  const checker = new HealthChecker(gateway, {
    threshold: 10,
    windowMs: 30000
  });

  const command = process.argv[5] || 'once';

  switch (command) {
    case 'once':
      checker.check().then(result => {
        console.log('\n[health] Result:', JSON.stringify(result, null, 2));
        process.exit(result.shouldFailover ? 1 : 0);
      });
      break;

    case 'watch':
      console.log('[health] Watching health (Ctrl+C to stop)...\n');
      setInterval(async () => {
        await checker.check();
        console.log('[health] Stats:', JSON.stringify(checker.getStats(), null, 2));
        console.log('---');
      }, 5000);
      break;

    default:
      console.log('Usage: health-check [host] [ip] [port] [once|watch]');
      process.exit(1);
  }
}

module.exports = { HealthChecker, HEALTH_WEIGHTS };
