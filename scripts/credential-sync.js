#!/usr/bin/env node
/**
 * Credential Sync
 * Synchronizes API keys and credentials across nodes via SSH
 */

const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { CredentialStore, STORE_PATH } = require('../lib/store');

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
      !n.host.startsWith(localHost) && n.host !== localHost
    );

    console.log(`[sync] Syncing to ${remotes.length} remote nodes...`);

    const results = [];
    for (const node of remotes) {
      try {
        await this.syncToNode(node);
        results.push({ node: node.id, success: true });
        console.log(`[sync] ✓ ${node.id}`);
      } catch (err) {
        results.push({ node: node.id, success: false, error: err.message });
        console.error(`[sync] ✗ ${node.id}: ${err.message}`);
      }
    }

    return results;
  }

  /**
   * Sync credentials to a specific node via SSH
   */
  async syncToNode(node) {
    const user = node.user || 'openclaw';
    const host = node.host || node.ip;
    const remotePath = STORE_PATH.replace(os.homedir(), '~');

    // Use scp to copy the store file
    const localPath = STORE_PATH;
    const destination = `${user}@${host}:${remotePath}`;

    console.log(`[sync] Copying to ${destination}...`);

    return new Promise((resolve, reject) => {
      const scp = spawn('scp', ['-o', 'StrictHostKeyChecking=no', localPath, destination]);
      
      let stderr = '';
      scp.stderr.on('data', (data) => { stderr += data; });
      
      scp.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(stderr || `scp exited with code ${code}`));
        }
      });

      scp.on('error', reject);
    });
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

    return new Promise((resolve, reject) => {
      const source = `${user}@${host}:${remotePath}`;
      const scp = spawn('scp', ['-o', 'StrictHostKeyChecking=no', source, STORE_PATH]);
      
      let stderr = '';
      scp.stderr.on('data', (data) => { stderr += data; });
      
      scp.on('close', (code) => {
        if (code === 0) {
          // Reload store after pull
          this.store = new CredentialStore();
          resolve(this.store.toJSON());
        } else {
          reject(new Error(stderr || `scp exited with code ${code}`));
        }
      });

      scp.on('error', reject);
    });
  }

  /**
   * Import credentials from OpenClaw config
   */
  importFromOpenClaw(configPath = path.join(os.homedir(), '.openclaw/openclaw.json')) {
    console.log(`[sync] Importing from ${configPath}...`);

    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // Extract known credential keys
      const credentialKeys = ['anthropic', 'openai', 'brave', 'google', 'elevenlabs'];
      
      for (const key of credentialKeys) {
        if (config[key]?.apiKey) {
          this.store.setCredential(key, { apiKey: config[key].apiKey });
          console.log(`[sync] Imported: ${key}`);
        }
      }

      return this.store.toJSON();
    } catch (err) {
      throw new Error(`Failed to import: ${err.message}`);
    }
  }
}

// CLI
if (require.main === module) {
  const sync = new CredentialSync();
  const command = process.argv[2] || 'push';

  switch (command) {
    case 'push':
      sync.syncToAll().then(results => {
        console.log('[sync] Complete:', results);
      });
      break;

    case 'pull':
      sync.pullFromPrimary().then(data => {
        console.log('[sync] Pulled:', data);
      });
      break;

    case 'import':
      const configPath = process.argv[3];
      const data = sync.importFromOpenClaw(configPath);
      console.log('[sync] Imported:', data);
      break;

    default:
      console.log('Usage: credential-sync [push|pull|import] [configPath]');
  }
}

module.exports = { CredentialSync };
