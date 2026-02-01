#!/usr/bin/env node
/**
 * Node Priority Manager
 * Determines failover order based on priority scores
 */

const os = require('os');
const { CredentialStore } = require('./store');

class PriorityManager {
  constructor(store = new CredentialStore()) {
    this.store = store;
    this.localHostname = os.hostname();
  }

  /**
   * Get this node's priority (lower = higher priority)
   */
  getLocalPriority() {
    const nodes = this.store.getAllNodes();
    for (const [id, info] of Object.entries(nodes)) {
      if (info.host === this.localHostname || info.host.startsWith(this.localHostname)) {
        return info.priority;
      }
    }
    return Infinity; // Unknown node = lowest priority
  }

  /**
   * Get the node that should be primary (lowest priority number)
   */
  getPrimaryNode() {
    const sorted = this.store.getNodesByPriority();
    return sorted[0] || null;
  }

  /**
   * Get next failover candidate after a given node
   */
  getNextCandidate(afterNodeId) {
    const sorted = this.store.getNodesByPriority();
    const idx = sorted.findIndex(n => n.id === afterNodeId);
    return sorted[idx + 1] || null;
  }

  /**
   * Check if this node should take over (lowest available priority)
   */
  shouldTakeOver(failedNodeIds = []) {
    const sorted = this.store.getNodesByPriority()
      .filter(n => !failedNodeIds.includes(n.id));
    
    if (sorted.length === 0) return false;
    
    const winner = sorted[0];
    return winner.host === this.localHostname || 
           winner.host.startsWith(this.localHostname);
  }

  /**
   * Register this node in the store
   */
  registerLocal(priority, role = 'server') {
    const nodeId = this.localHostname.split('.')[0].toLowerCase();
    this.store.setNode(nodeId, {
      priority,
      role,
      host: this.localHostname,
      ip: this.getLocalIP()
    });
    return nodeId;
  }

  getLocalIP() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          return iface.address;
        }
      }
    }
    return '127.0.0.1';
  }
}

module.exports = { PriorityManager };
