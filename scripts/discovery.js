#!/usr/bin/env node
/**
 * Gateway Discovery
 * Discovers OpenClaw gateways via: Bonjour → .local → IP fallback
 */

const dns = require('dns').promises;
const net = require('net');
const { Bonjour } = require('bonjour-service');
const { CredentialStore } = require('../lib/store');

const DEFAULT_PORT = 18789;
const DISCOVERY_TIMEOUT_MS = 5000;
const BONJOUR_TIMEOUT_MS = 3000;

// OpenClaw advertises as _openclaw-gw._tcp (per docs.openclaw.ai/gateway/bonjour)
const SERVICE_TYPE = 'openclaw-gw';

class GatewayDiscovery {
  constructor(store = new CredentialStore()) {
    this.store = store;
    this.bonjour = null;
    this.discoveredServices = new Map();
  }

  /**
   * Find primary gateway using discovery chain
   */
  async findPrimary() {
    const nodes = this.store.getNodesByPriority();
    const primary = nodes.find(n => n.role === 'primary') || nodes[0];

    console.log(`[discovery] Looking for primary gateway...`);

    // Try Bonjour first (network-wide discovery)
    const bonjourResult = await this.tryBonjour();
    if (bonjourResult) {
      console.log(`[discovery] Found via Bonjour: ${bonjourResult.host}`);
      return bonjourResult;
    }

    // Fall back to configured primary
    if (!primary) {
      console.log('[discovery] No nodes configured');
      return null;
    }

    console.log(`[discovery] Trying configured primary: ${primary.host}`);

    // Try mDNS resolution
    const mdnsResult = await this.tryMDNS(primary.host);
    if (mdnsResult) {
      return { ...primary, ...mdnsResult };
    }

    // Try direct IP
    const directResult = await this.tryDirect(primary.ip, DEFAULT_PORT);
    if (directResult) {
      return { ...primary, ...directResult };
    }

    return null;
  }

  /**
   * Discover all OpenClaw gateways on the network
   */
  async discoverAll(timeoutMs = BONJOUR_TIMEOUT_MS) {
    return new Promise((resolve) => {
      const services = [];
      this.bonjour = new Bonjour();

      const browser = this.bonjour.find({ type: SERVICE_TYPE });

      browser.on('up', (service) => {
        console.log(`[discovery] Found service: ${service.name} at ${service.host}:${service.port}`);
        
        const gateway = {
          id: service.name,
          host: service.host,
          port: service.port,
          ip: service.addresses?.[0] || null,
          txt: service.txt || {},
          method: 'bonjour'
        };

        services.push(gateway);
        this.discoveredServices.set(service.name, gateway);
      });

      browser.on('down', (service) => {
        console.log(`[discovery] Service down: ${service.name}`);
        this.discoveredServices.delete(service.name);
      });

      // Wait for discovery timeout
      setTimeout(() => {
        browser.stop();
        this.bonjour.destroy();
        this.bonjour = null;
        resolve(services);
      }, timeoutMs);
    });
  }

  /**
   * Try Bonjour/mDNS service discovery
   */
  async tryBonjour() {
    console.log('[discovery] Scanning for _openclaw._tcp services...');

    try {
      const services = await this.discoverAll(BONJOUR_TIMEOUT_MS);

      if (services.length === 0) {
        console.log('[discovery] No Bonjour services found');
        return null;
      }

      // Return first available gateway (could prioritize by TXT records)
      const service = services[0];
      
      // Verify it's actually reachable
      const ip = service.ip || await this.resolveHost(service.host);
      if (!ip) {
        console.log(`[discovery] Could not resolve ${service.host}`);
        return null;
      }

      const reachable = await this.checkPort(ip, service.port);
      if (!reachable) {
        console.log(`[discovery] ${service.host}:${service.port} not reachable`);
        return null;
      }

      return {
        id: service.id,
        host: service.host,
        ip: ip,
        port: service.port,
        method: 'bonjour'
      };

    } catch (err) {
      console.log(`[discovery] Bonjour error: ${err.message}`);
      return null;
    }
  }

  /**
   * Try resolving .local hostname via mDNS
   */
  async tryMDNS(hostname) {
    if (!hostname) return null;
    
    if (!hostname.endsWith('.local')) {
      hostname = hostname.includes('.') ? hostname : `${hostname}.local`;
    }

    console.log(`[discovery] Trying mDNS: ${hostname}`);

    const ip = await this.resolveHost(hostname);
    if (!ip) return null;

    const reachable = await this.checkPort(ip, DEFAULT_PORT);
    if (reachable) {
      return { ip, port: DEFAULT_PORT, method: 'mdns' };
    }

    return null;
  }

  /**
   * Resolve hostname to IP
   */
  async resolveHost(hostname) {
    try {
      const addresses = await dns.resolve4(hostname);
      return addresses[0] || null;
    } catch (err) {
      // Try lookup as fallback (uses system resolver including mDNS)
      try {
        const result = await dns.lookup(hostname, { family: 4 });
        return result.address;
      } catch (e) {
        return null;
      }
    }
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
   * Check if port is open with latency measurement
   */
  checkPort(ip, port, timeoutMs = DISCOVERY_TIMEOUT_MS) {
    return new Promise((resolve) => {
      const start = Date.now();
      const socket = new net.Socket();
      
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, timeoutMs);

      socket.connect(port, ip, () => {
        clearTimeout(timeout);
        const latency = Date.now() - start;
        socket.destroy();
        resolve({ connected: true, latency });
      });

      socket.on('error', () => {
        clearTimeout(timeout);
        resolve(false);
      });
    });
  }

  /**
   * Quick check if a gateway is back online
   */
  async checkPrimary(primary) {
    if (!primary) return false;

    // Try Bonjour first for faster detection
    const services = await this.discoverAll(1000);
    const found = services.find(s => 
      s.host === primary.host || 
      s.ip === primary.ip ||
      s.id === primary.id
    );

    if (found) return true;

    // Fall back to direct check
    const result = await this.checkPort(
      primary.ip,
      primary.port || DEFAULT_PORT,
      2000
    );

    return !!result;
  }

  /**
   * Start continuous discovery (for monitoring)
   */
  startContinuousDiscovery(callback) {
    console.log('[discovery] Starting continuous discovery...');
    
    this.bonjour = new Bonjour();
    const browser = this.bonjour.find({ type: SERVICE_TYPE });

    browser.on('up', (service) => {
      const gateway = {
        id: service.name,
        host: service.host,
        port: service.port,
        ip: service.addresses?.[0] || null,
        txt: service.txt || {},
        event: 'up'
      };
      this.discoveredServices.set(service.name, gateway);
      if (callback) callback(gateway);
    });

    browser.on('down', (service) => {
      const gateway = this.discoveredServices.get(service.name);
      this.discoveredServices.delete(service.name);
      if (callback) callback({ ...gateway, event: 'down' });
    });

    return () => {
      browser.stop();
      this.bonjour.destroy();
      this.bonjour = null;
    };
  }

  /**
   * Get currently discovered services
   */
  getDiscovered() {
    return Array.from(this.discoveredServices.values());
  }
}

// CLI
if (require.main === module) {
  const discovery = new GatewayDiscovery();
  const command = process.argv[2] || 'find';

  switch (command) {
    case 'find':
      discovery.findPrimary().then(result => {
        if (result) {
          console.log('[discovery] Found gateway:', JSON.stringify(result, null, 2));
        } else {
          console.log('[discovery] No gateway found');
        }
        process.exit(0);
      });
      break;

    case 'scan':
      console.log('[discovery] Scanning network for 5 seconds...');
      discovery.discoverAll(5000).then(services => {
        console.log(`[discovery] Found ${services.length} service(s):`);
        services.forEach(s => {
          console.log(`  - ${s.id}: ${s.host}:${s.port} (${s.ip})`);
        });
        process.exit(0);
      });
      break;

    case 'watch':
      console.log('[discovery] Watching for services (Ctrl+C to stop)...');
      discovery.startContinuousDiscovery((event) => {
        console.log(`[discovery] ${event.event.toUpperCase()}: ${event.id} at ${event.host}:${event.port}`);
      });
      break;

    default:
      console.log('Usage: discovery [find|scan|watch]');
      console.log('  find  - Find primary gateway');
      console.log('  scan  - Scan for all gateways (5s)');
      console.log('  watch - Continuous discovery');
      process.exit(1);
  }
}

module.exports = { GatewayDiscovery, SERVICE_TYPE };
