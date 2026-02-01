#!/usr/bin/env node
/**
 * Gateway Discovery
 * Discovers OpenClaw gateways via: Bonjour → .local → IP fallback
 */

const dns = require('dns').promises;
const net = require('net');
const { CredentialStore } = require('../lib/store');

const DEFAULT_PORT = 18789;
const DISCOVERY_TIMEOUT_MS = 5000;

class GatewayDiscovery {
  constructor(store = new CredentialStore()) {
    this.store = store;
    this.bonjour = null;
  }

  /**
   * Find primary gateway using discovery chain
   */
  async findPrimary() {
    const nodes = this.store.getNodesByPriority();
    const primary = nodes.find(n => n.role === 'primary') || nodes[0];
    
    if (!primary) {
      console.log('[discovery] No nodes configured');
      return null;
    }

    console.log(`[discovery] Looking for primary: ${primary.host}`);

    // Try discovery chain
    const methods = [
      () => this.tryBonjour(primary),
      () => this.tryMDNS(primary.host),
      () => this.tryDirect(primary.ip, DEFAULT_PORT)
    ];

    for (const method of methods) {
      try {
        const result = await method();
        if (result) {
          return { ...primary, ...result };
        }
      } catch (err) {
        console.log(`[discovery] Method failed: ${err.message}`);
      }
    }

    return null;
  }

  /**
   * Try Bonjour/mDNS service discovery
   */
  async tryBonjour(node) {
    // TODO: Implement Bonjour discovery using bonjour-service
    // Look for _openclaw._tcp service
    console.log('[discovery] Bonjour discovery not yet implemented');
    return null;
  }

  /**
   * Try resolving .local hostname via mDNS
   */
  async tryMDNS(hostname) {
    if (!hostname.endsWith('.local')) {
      hostname = hostname.includes('.') ? hostname : `${hostname}.local`;
    }

    console.log(`[discovery] Trying mDNS: ${hostname}`);

    try {
      const addresses = await dns.resolve4(hostname);
      if (addresses.length > 0) {
        const ip = addresses[0];
        const reachable = await this.checkPort(ip, DEFAULT_PORT);
        if (reachable) {
          return { ip, port: DEFAULT_PORT, method: 'mdns' };
        }
      }
    } catch (err) {
      // mDNS resolution failed, try next method
    }

    return null;
  }

  /**
   * Try direct IP connection
   */
  async tryDirect(ip, port = DEFAULT_PORT) {
    if (!ip) return null;

    console.log(`[discovery] Trying direct: ${ip}:${port}`);

    const reachable = await this.checkPort(ip, port);
    if (reachable) {
      return { ip, port, method: 'direct' };
    }

    return null;
  }

  /**
   * Check if port is open
   */
  checkPort(ip, port) {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, DISCOVERY_TIMEOUT_MS);

      socket.connect(port, ip, () => {
        clearTimeout(timeout);
        socket.destroy();
        resolve(true);
      });

      socket.on('error', () => {
        clearTimeout(timeout);
        resolve(false);
      });
    });
  }

  /**
   * Quick check if primary is back online
   */
  async checkPrimary(primary) {
    if (!primary) return false;

    const reachable = await this.checkPort(
      primary.ip,
      primary.port || DEFAULT_PORT
    );

    return reachable;
  }
}

// CLI
if (require.main === module) {
  const discovery = new GatewayDiscovery();
  
  discovery.findPrimary().then(result => {
    if (result) {
      console.log('[discovery] Found gateway:', result);
    } else {
      console.log('[discovery] No gateway found');
    }
  });
}

module.exports = { GatewayDiscovery };
