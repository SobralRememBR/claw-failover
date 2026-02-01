#!/usr/bin/env node
/**
 * Dynamic Health Checker
 * Weighted health scoring for failover decisions
 */

const http = require('http');
const net = require('net');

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
  latencyThresholdMs: 500
};

class HealthChecker {
  constructor(gateway, options = {}) {
    this.gateway = gateway;
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.failures = [];
  }

  /**
   * Run all health checks and calculate weighted score
   */
  async check() {
    const now = Date.now();
    const checks = await this.runChecks();
    
    // Calculate weighted score from failures
    let score = 0;
    for (const [check, failed] of Object.entries(checks)) {
      if (failed && HEALTH_WEIGHTS[check]) {
        score += HEALTH_WEIGHTS[check];
        this.failures.push({ check, timestamp: now });
      }
    }

    // Prune old failures outside window
    this.failures = this.failures.filter(
      f => now - f.timestamp < this.options.windowMs
    );

    // Calculate total score from failure window
    const windowScore = this.failures.reduce((sum, f) => {
      return sum + (HEALTH_WEIGHTS[f.check] || 0);
    }, 0);

    const shouldFailover = windowScore >= this.options.threshold;

    return {
      checks,
      score: windowScore,
      threshold: this.options.threshold,
      shouldFailover,
      failureCount: this.failures.length
    };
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

    if (!this.gateway?.ip) {
      results.tcpRefused = true;
      return results;
    }

    // TCP check
    const tcpResult = await this.checkTCP();
    results.tcpRefused = !tcpResult.connected;
    results.highLatency = tcpResult.latency > this.options.latencyThresholdMs;

    if (results.tcpRefused) {
      // If TCP fails, skip HTTP checks
      results.httpHealth = true;
      return results;
    }

    // HTTP health check
    results.httpHealth = !(await this.checkHTTP());

    // WebSocket check (simplified)
    results.websocketPing = !(await this.checkWebSocket());

    return results;
  }

  /**
   * TCP connection check with latency measurement
   */
  checkTCP() {
    return new Promise((resolve) => {
      const start = Date.now();
      const socket = new net.Socket();
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve({ connected: false, latency: Infinity });
      }, 5000);

      socket.connect(this.gateway.port || 18789, this.gateway.ip, () => {
        clearTimeout(timeout);
        const latency = Date.now() - start;
        socket.destroy();
        resolve({ connected: true, latency });
      });

      socket.on('error', () => {
        clearTimeout(timeout);
        resolve({ connected: false, latency: Infinity });
      });
    });
  }

  /**
   * HTTP /health endpoint check
   */
  checkHTTP() {
    return new Promise((resolve) => {
      const req = http.get({
        hostname: this.gateway.ip,
        port: this.gateway.port || 18789,
        path: '/health',
        timeout: 5000
      }, (res) => {
        resolve(res.statusCode === 200);
      });

      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    });
  }

  /**
   * WebSocket ping check
   */
  async checkWebSocket() {
    // TODO: Implement actual WebSocket ping
    // For now, rely on TCP check
    return true;
  }

  /**
   * Get current failure stats
   */
  getStats() {
    return {
      gateway: this.gateway,
      failureCount: this.failures.length,
      recentFailures: this.failures.slice(-10)
    };
  }
}

// CLI
if (require.main === module) {
  const gateway = {
    ip: process.argv[2] || '192.168.0.173',
    port: parseInt(process.argv[3]) || 18789
  };

  const checker = new HealthChecker(gateway);
  
  checker.check().then(result => {
    console.log('[health] Result:', JSON.stringify(result, null, 2));
  });
}

module.exports = { HealthChecker, HEALTH_WEIGHTS };
