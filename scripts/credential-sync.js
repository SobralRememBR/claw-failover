#!/usr/bin/env node
/**
 * Credential Sync
 * Synchronizes API keys and credentials across nodes via SSH
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { CredentialStore, STORE_PATH } = require('../lib/store');

const OPENCLAW_CONFIG = path.join(os.homedir(), '.openclaw/openclaw.json');

class CredentialSync {
  constructor(store = new CredentialStore()) {
    this.store = store;
  }

  /**
   * Sync credentials to all configured nodes
   */
  async syncToAll() {
    const nodes = this.store.getNodesByPriority();
    const localHost = os.hostname();
    
    const remotes = nodes.filter(n => 
      !n.host.startsWith(localHost.split('.')[0]) && 
      n.host !== localHost
    );

    if (remotes.length === 0) {
      console.log('[sync] No remote nodes configured');
      return [];
    }

    console.log(`[sync] Syncing to ${remotes.length} remote node(s)...`);

    const results = [];
    for (const node of remotes) {
      try {
        await this.syncToNode(node);
        results.push({ node: node.id, success: true });
        console.log(`[sync] ✓ ${node.id} (${node.host})`);
      } catch (err) {
        results.push({ node: node.id, success: false, error: err.message });
        console.error(`[sync] ✗ ${node.id}: ${err.message}`);
      }
    }

    return results;
  }

  /**
   * Sync credentials to a specific node via SSH/rsync
   */
  async syncToNode(node) {
    const user = node.user || 'openclaw';
    const host = node.host || node.ip;
    const remotePath = STORE_PATH.replace(os.homedir(), '~');

    console.log(`[sync] Syncing to ${user}@${host}...`);

    // Try rsync first (more efficient)
    try {
      await this.rsyncFile(STORE_PATH, `${user}@${host}:${remotePath}`);
      return;
    } catch (err) {
      console.log(`[sync] rsync failed, trying scp: ${err.message}`);
    }

    // Fall back to scp
    await this.scpFile(STORE_PATH, `${user}@${host}:${remotePath}`);
  }

  /**
   * Pull credentials from primary node
   */
  async pullFromPrimary() {
    const nodes = this.store.getNodesByPriority();
    const primary = nodes.find(n => n.role === 'primary') || nodes[0];

    if (!primary) {
      throw new Error('No primary node configured');
    }

    const user = primary.user || 'eli';
    const host = primary.host || primary.ip;
    const remotePath = STORE_PATH.replace(os.homedir(), '~');

    console.log(`[sync] Pulling from ${user}@${host}...`);

    try {
      await this.rsyncFile(`${user}@${host}:${remotePath}`, STORE_PATH);
    } catch (err) {
      await this.scpFile(`${user}@${host}:${remotePath}`, STORE_PATH);
    }

    // Reload store after pull
    this.store = new CredentialStore();
    console.log('[sync] Store reloaded');
    return this.store.toJSON();
  }

  /**
   * Import credentials from OpenClaw config
   */
  importFromOpenClaw(configPath = OPENCLAW_CONFIG) {
    console.log(`[sync] Importing from ${configPath}...`);

    if (!fs.existsSync(configPath)) {
      throw new Error(`Config not found: ${configPath}`);
    }

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    let imported = 0;
    
    // Map of OpenClaw config keys to credential store keys
    const keyMap = {
      'anthropic.apiKey': 'anthropic',
      'openai.apiKey': 'openai',
      'brave.apiKey': 'brave',
      'google.apiKey': 'google',
      'elevenlabs.apiKey': 'elevenlabs',
      'gemini.apiKey': 'gemini'
    };

    for (const [configKey, storeKey] of Object.entries(keyMap)) {
      const [section, key] = configKey.split('.');
      if (config[section]?.[key]) {
        this.store.setCredential(storeKey, { apiKey: config[section][key] });
        console.log(`[sync] Imported: ${storeKey}`);
        imported++;
      }
    }

    // Also import gateway token if present
    if (config.gateway?.token) {
      this.store.setCredential('gateway', { token: config.gateway.token });
      console.log('[sync] Imported: gateway token');
      imported++;
    }

    console.log(`[sync] Imported ${imported} credential(s)`);
    return this.store.toJSON();
  }

  /**
   * Export credentials to OpenClaw config format
   */
  exportToOpenClaw(configPath = OPENCLAW_CONFIG) {
    console.log(`[sync] Exporting to ${configPath}...`);

    let config = {};
    if (fs.existsSync(configPath)) {
      config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    }

    const creds = this.store.data.credentials;
    let exported = 0;

    // Map store keys back to OpenClaw config
    const keyMap = {
      anthropic: 'anthropic',
      openai: 'openai', 
      brave: 'brave',
      google: 'google',
      elevenlabs: 'elevenlabs',
      gemini: 'gemini'
    };

    for (const [storeKey, configKey] of Object.entries(keyMap)) {
      if (creds[storeKey]?.apiKey) {
        config[configKey] = config[configKey] || {};
        config[configKey].apiKey = creds[storeKey].apiKey;
        console.log(`[sync] Exported: ${storeKey}`);
        exported++;
      }
    }

    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    console.log(`[sync] Exported ${exported} credential(s)`);
    return config;
  }

  /**
   * rsync a file
   */
  rsyncFile(src, dest) {
    return new Promise((resolve, reject) => {
      const rsync = spawn('rsync', [
        '-az',
        '-e', 'ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10',
        src,
        dest
      ]);

      let stderr = '';
      rsync.stderr.on('data', (data) => { stderr += data; });

      rsync.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr || `rsync exited with code ${code}`));
      });

      rsync.on('error', reject);
    });
  }

  /**
   * scp a file
   */
  scpFile(src, dest) {
    return new Promise((resolve, reject) => {
      const scp = spawn('scp', [
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'ConnectTimeout=10',
        src,
        dest
      ]);

      let stderr = '';
      scp.stderr.on('data', (data) => { stderr += data; });

      scp.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr || `scp exited with code ${code}`));
      });

      scp.on('error', reject);
    });
  }

  /**
   * Get sync status
   */
  getStatus() {
    return {
      storePath: STORE_PATH,
      storeExists: fs.existsSync(STORE_PATH),
      store: this.store.toJSON(),
      openclawConfigPath: OPENCLAW_CONFIG,
      openclawConfigExists: fs.existsSync(OPENCLAW_CONFIG)
    };
  }
}

// CLI
if (require.main === module) {
  const sync = new CredentialSync();
  const command = process.argv[2] || 'status';

  switch (command) {
    case 'status':
      console.log(JSON.stringify(sync.getStatus(), null, 2));
      break;

    case 'push':
      sync.syncToAll().then(results => {
        const success = results.filter(r => r.success).length;
        console.log(`[sync] Complete: ${success}/${results.length} succeeded`);
        process.exit(success === results.length ? 0 : 1);
      });
      break;

    case 'pull':
      sync.pullFromPrimary().then(data => {
        console.log('[sync] Pulled successfully');
      }).catch(err => {
        console.error(`[sync] Pull failed: ${err.message}`);
        process.exit(1);
      });
      break;

    case 'import':
      try {
        const configPath = process.argv[3];
        sync.importFromOpenClaw(configPath);
      } catch (err) {
        console.error(`[sync] Import failed: ${err.message}`);
        process.exit(1);
      }
      break;

    case 'export':
      try {
        const configPath = process.argv[3];
        sync.exportToOpenClaw(configPath);
      } catch (err) {
        console.error(`[sync] Export failed: ${err.message}`);
        process.exit(1);
      }
      break;

    default:
      console.log('Usage: credential-sync [status|push|pull|import|export] [path]');
      console.log('');
      console.log('Commands:');
      console.log('  status              Show sync status');
      console.log('  push                Push credentials to all nodes');
      console.log('  pull                Pull credentials from primary');
      console.log('  import [path]       Import from OpenClaw config');
      console.log('  export [path]       Export to OpenClaw config');
      process.exit(1);
  }
}

module.exports = { CredentialSync };
