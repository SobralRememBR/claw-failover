#!/usr/bin/env node
/**
 * Session Migration
 * Export/import sessions, cron jobs, and channel configs between nodes
 */

const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { CredentialStore } = require('../lib/store');

const OPENCLAW_DIR = path.join(os.homedir(), '.openclaw');
const EXPORT_DIR = path.join(OPENCLAW_DIR, 'migration-export');

class SessionMigration {
  constructor(store = new CredentialStore()) {
    this.store = store;
  }

  /**
   * Export current state for migration
   */
  async exportState() {
    console.log('[migrate] Exporting state...');

    // Create export directory
    if (!fs.existsSync(EXPORT_DIR)) {
      fs.mkdirSync(EXPORT_DIR, { recursive: true });
    }

    const exportData = {
      exportedAt: new Date().toISOString(),
      exportedBy: os.hostname(),
      sessions: await this.exportSessions(),
      cron: await this.exportCron(),
      channels: await this.exportChannels()
    };

    const exportPath = path.join(EXPORT_DIR, 'state.json');
    fs.writeFileSync(exportPath, JSON.stringify(exportData, null, 2));

    console.log(`[migrate] Exported to ${exportPath}`);
    return exportData;
  }

  /**
   * Export active sessions
   */
  async exportSessions() {
    // TODO: Use OpenClaw API to export sessions
    // For now, copy session files
    const sessionsDir = path.join(OPENCLAW_DIR, 'sessions');
    
    if (!fs.existsSync(sessionsDir)) {
      return [];
    }

    const sessions = fs.readdirSync(sessionsDir)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const content = fs.readFileSync(path.join(sessionsDir, f), 'utf8');
        return JSON.parse(content);
      });

    console.log(`[migrate] Exported ${sessions.length} sessions`);
    return sessions;
  }

  /**
   * Export cron jobs
   */
  async exportCron() {
    // TODO: Use OpenClaw cron API
    const cronPath = path.join(OPENCLAW_DIR, 'cron.json');
    
    if (!fs.existsSync(cronPath)) {
      return [];
    }

    const cron = JSON.parse(fs.readFileSync(cronPath, 'utf8'));
    console.log(`[migrate] Exported ${cron.jobs?.length || 0} cron jobs`);
    return cron.jobs || [];
  }

  /**
   * Export channel configurations
   */
  async exportChannels() {
    const configPath = path.join(OPENCLAW_DIR, 'openclaw.json');
    
    if (!fs.existsSync(configPath)) {
      return {};
    }

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const channels = {};

    // Extract channel configs (without sensitive tokens)
    const channelKeys = ['telegram', 'discord', 'slack', 'whatsapp', 'signal'];
    for (const key of channelKeys) {
      if (config.channels?.[key]) {
        channels[key] = { ...config.channels[key] };
        // Remove tokens for security
        delete channels[key].token;
        delete channels[key].botToken;
      }
    }

    console.log(`[migrate] Exported ${Object.keys(channels).length} channel configs`);
    return channels;
  }

  /**
   * Import state from export
   */
  async importState(exportPath = path.join(EXPORT_DIR, 'state.json')) {
    console.log(`[migrate] Importing from ${exportPath}...`);

    if (!fs.existsSync(exportPath)) {
      throw new Error(`Export file not found: ${exportPath}`);
    }

    const exportData = JSON.parse(fs.readFileSync(exportPath, 'utf8'));

    await this.importSessions(exportData.sessions);
    await this.importCron(exportData.cron);
    await this.importChannels(exportData.channels);

    console.log('[migrate] Import complete');
    return exportData;
  }

  /**
   * Import sessions
   */
  async importSessions(sessions) {
    // TODO: Use OpenClaw API to restore sessions
    console.log(`[migrate] Would import ${sessions?.length || 0} sessions`);
  }

  /**
   * Import cron jobs
   */
  async importCron(jobs) {
    // TODO: Use OpenClaw cron API to restore jobs
    console.log(`[migrate] Would import ${jobs?.length || 0} cron jobs`);
  }

  /**
   * Import channel configs
   */
  async importChannels(channels) {
    // TODO: Merge channel configs into local openclaw.json
    console.log(`[migrate] Would import ${Object.keys(channels || {}).length} channel configs`);
  }

  /**
   * Transfer export to remote node
   */
  async transferTo(node) {
    const user = node.user || 'openclaw';
    const host = node.host || node.ip;
    const remotePath = EXPORT_DIR.replace(os.homedir(), '~');

    console.log(`[migrate] Transferring to ${user}@${host}...`);

    return new Promise((resolve, reject) => {
      const scp = spawn('scp', [
        '-r',
        '-o', 'StrictHostKeyChecking=no',
        EXPORT_DIR,
        `${user}@${host}:${path.dirname(remotePath)}`
      ]);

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
}

// CLI
if (require.main === module) {
  const migration = new SessionMigration();
  const command = process.argv[2] || 'export';

  switch (command) {
    case 'export':
      migration.exportState().then(data => {
        console.log('[migrate] Export complete');
      });
      break;

    case 'import':
      const importPath = process.argv[3];
      migration.importState(importPath).then(data => {
        console.log('[migrate] Import complete');
      });
      break;

    case 'transfer':
      const nodeId = process.argv[3];
      const store = new CredentialStore();
      const node = store.getNode(nodeId);
      if (!node) {
        console.error(`Node not found: ${nodeId}`);
        process.exit(1);
      }
      migration.exportState()
        .then(() => migration.transferTo(node))
        .then(() => console.log('[migrate] Transfer complete'));
      break;

    default:
      console.log('Usage: session-migrate [export|import|transfer] [path|nodeId]');
  }
}

module.exports = { SessionMigration };
