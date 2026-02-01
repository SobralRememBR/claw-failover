#!/usr/bin/env node
/**
 * Shared Credential Store
 * Manages synchronized credentials across nodes
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const STORE_PATH = path.join(os.homedir(), '.claw-failover-store.json');

const DEFAULT_STORE = {
  version: 1,
  updatedAt: null,
  updatedBy: null,
  credentials: {},
  nodes: {},
  sync: {
    method: 'ssh',
    intervalMs: 300000
  }
};

class CredentialStore {
  constructor(storePath = STORE_PATH) {
    this.storePath = storePath;
    this.data = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.storePath)) {
        const raw = fs.readFileSync(this.storePath, 'utf8');
        return JSON.parse(raw);
      }
    } catch (err) {
      console.error(`[store] Failed to load: ${err.message}`);
    }
    return { ...DEFAULT_STORE };
  }

  save() {
    this.data.updatedAt = new Date().toISOString();
    this.data.updatedBy = os.hostname();
    fs.writeFileSync(this.storePath, JSON.stringify(this.data, null, 2));
  }

  getCredential(service) {
    return this.data.credentials[service] || null;
  }

  setCredential(service, credential) {
    this.data.credentials[service] = credential;
    this.save();
  }

  getNode(nodeId) {
    return this.data.nodes[nodeId] || null;
  }

  setNode(nodeId, nodeInfo) {
    this.data.nodes[nodeId] = {
      ...nodeInfo,
      lastSeen: new Date().toISOString()
    };
    this.save();
  }

  getAllNodes() {
    return this.data.nodes;
  }

  getNodesByPriority() {
    return Object.entries(this.data.nodes)
      .map(([id, info]) => ({ id, ...info }))
      .sort((a, b) => a.priority - b.priority);
  }

  toJSON() {
    return this.data;
  }
}

module.exports = { CredentialStore, STORE_PATH };
