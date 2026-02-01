#!/usr/bin/env node
/**
 * Session Migration
 * Export/import sessions, cron jobs, and channel configs between nodes
 * 
 * Uses OpenClaw's actual file structure:
 * - ~/.openclaw/agents/<agentId>/sessions/sessions.json (index)
 * - ~/.openclaw/agents/<agentId>/sessions/<sessionId>.jsonl (history)
 * - ~/.openclaw/openclaw.json (config)
 */

const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { CredentialStore } = require('../lib/store');

const OPENCLAW_DIR = path.join(os.homedir(), '.openclaw');
const AGENTS_DIR = path.join(OPENCLAW_DIR, 'agents');
const CONFIG_PATH = path.join(OPENCLAW_DIR, 'openclaw.json');
const EXPORT_DIR = path.join(OPENCLAW_DIR, 'failover-export');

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
    if (fs.existsSync(EXPORT_DIR)) {
      fs.rmSync(EXPORT_DIR, { recursive: true });
    }
    fs.mkdirSync(EXPORT_DIR, { recursive: true });

    const exportData = {
      exportedAt: new Date().toISOString(),
      exportedBy: os.hostname(),
      version: 1,
      agents: [],
      cron: null,
      config: null
    };

    // Export all agents
    exportData.agents = await this.exportAgents();
    
    // Export cron jobs
    exportData.cron = await this.exportCron();
    
    // Export config (sanitized)
    exportData.config = await this.exportConfig();

    // Write manifest
    const manifestPath = path.join(EXPORT_DIR, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(exportData, null, 2));

    console.log(`[migrate] Exported to ${EXPORT_DIR}`);
    console.log(`[migrate]   - ${exportData.agents.length} agent(s)`);
    console.log(`[migrate]   - ${exportData.cron?.jobs?.length || 0} cron job(s)`);
    
    return exportData;
  }

  /**
   * Export all agents and their sessions
   */
  async exportAgents() {
    const agents = [];

    if (!fs.existsSync(AGENTS_DIR)) {
      console.log('[migrate] No agents directory found');
      return agents;
    }

    const agentDirs = fs.readdirSync(AGENTS_DIR)
      .filter(d => fs.statSync(path.join(AGENTS_DIR, d)).isDirectory());

    for (const agentId of agentDirs) {
      const agentPath = path.join(AGENTS_DIR, agentId);
      const sessionsPath = path.join(agentPath, 'sessions');
      const sessionsIndex = path.join(sessionsPath, 'sessions.json');

      const agentData = {
        agentId,
        sessions: [],
        sessionFiles: []
      };

      if (fs.existsSync(sessionsIndex)) {
        // Copy sessions index
        const indexData = JSON.parse(fs.readFileSync(sessionsIndex, 'utf8'));
        agentData.sessions = Object.entries(indexData).map(([key, value]) => ({
          key,
          ...value
        }));

        // Copy session files (JSONL history)
        const exportAgentDir = path.join(EXPORT_DIR, 'agents', agentId, 'sessions');
        fs.mkdirSync(exportAgentDir, { recursive: true });
        
        fs.copyFileSync(sessionsIndex, path.join(exportAgentDir, 'sessions.json'));

        const sessionFiles = fs.readdirSync(sessionsPath)
          .filter(f => f.endsWith('.jsonl'));
        
        for (const file of sessionFiles) {
          fs.copyFileSync(
            path.join(sessionsPath, file),
            path.join(exportAgentDir, file)
          );
          agentData.sessionFiles.push(file);
        }

        console.log(`[migrate] Exported agent ${agentId}: ${agentData.sessions.length} sessions`);
      }

      // Copy workspace if exists
      const workspacePath = path.join(agentPath, 'workspace');
      if (fs.existsSync(workspacePath)) {
        const exportWorkspace = path.join(EXPORT_DIR, 'agents', agentId, 'workspace');
        this.copyDir(workspacePath, exportWorkspace);
        agentData.hasWorkspace = true;
      }

      agents.push(agentData);
    }

    return agents;
  }

  /**
   * Export cron jobs via CLI
   */
  async exportCron() {
    try {
      const output = execSync('openclaw cron list --json', { encoding: 'utf8' });
      const cronData = JSON.parse(output);
      
      // Save to export dir
      fs.writeFileSync(
        path.join(EXPORT_DIR, 'cron.json'),
        JSON.stringify(cronData, null, 2)
      );

      return cronData;
    } catch (err) {
      console.log(`[migrate] Could not export cron: ${err.message}`);
      return { jobs: [] };
    }
  }

  /**
   * Export config (without sensitive tokens)
   */
  async exportConfig() {
    if (!fs.existsSync(CONFIG_PATH)) {
      return null;
    }

    try {
      const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      
      // Create sanitized copy
      const sanitized = JSON.parse(JSON.stringify(config));
      
      // Remove sensitive keys
      const sensitiveKeys = [
        'anthropic', 'openai', 'google', 'brave', 'elevenlabs',
        'gateway.token', 'gateway.password'
      ];
      
      for (const key of sensitiveKeys) {
        const parts = key.split('.');
        let obj = sanitized;
        for (let i = 0; i < parts.length - 1; i++) {
          if (obj[parts[i]]) obj = obj[parts[i]];
          else break;
        }
        if (obj) delete obj[parts[parts.length - 1]];
      }

      // Remove channel tokens
      if (sanitized.channels) {
        for (const ch of Object.values(sanitized.channels)) {
          delete ch.token;
          delete ch.botToken;
          delete ch.apiKey;
        }
      }

      fs.writeFileSync(
        path.join(EXPORT_DIR, 'config.json'),
        JSON.stringify(sanitized, null, 2)
      );

      return sanitized;
    } catch (err) {
      console.log(`[migrate] Could not export config: ${err.message}`);
      return null;
    }
  }

  /**
   * Import state from export
   */
  async importState(importDir = EXPORT_DIR) {
    console.log(`[migrate] Importing from ${importDir}...`);

    const manifestPath = path.join(importDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Manifest not found: ${manifestPath}`);
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    console.log(`[migrate] Export from ${manifest.exportedBy} at ${manifest.exportedAt}`);

    // Import agents/sessions
    await this.importAgents(importDir, manifest.agents);
    
    // Import cron jobs
    await this.importCron(importDir);

    console.log('[migrate] Import complete');
    return manifest;
  }

  /**
   * Import agents and sessions
   */
  async importAgents(importDir, agentsManifest) {
    const importAgentsDir = path.join(importDir, 'agents');
    
    if (!fs.existsSync(importAgentsDir)) {
      console.log('[migrate] No agents to import');
      return;
    }

    for (const agentData of agentsManifest) {
      const { agentId } = agentData;
      const sourceDir = path.join(importAgentsDir, agentId);
      const targetDir = path.join(AGENTS_DIR, agentId);

      if (!fs.existsSync(sourceDir)) continue;

      // Ensure target exists
      fs.mkdirSync(path.join(targetDir, 'sessions'), { recursive: true });

      // Copy sessions
      const sourceSessionsDir = path.join(sourceDir, 'sessions');
      if (fs.existsSync(sourceSessionsDir)) {
        const files = fs.readdirSync(sourceSessionsDir);
        for (const file of files) {
          fs.copyFileSync(
            path.join(sourceSessionsDir, file),
            path.join(targetDir, 'sessions', file)
          );
        }
        console.log(`[migrate] Imported ${files.length} session files for ${agentId}`);
      }

      // Copy workspace
      const sourceWorkspace = path.join(sourceDir, 'workspace');
      if (fs.existsSync(sourceWorkspace)) {
        const targetWorkspace = path.join(targetDir, 'workspace');
        this.copyDir(sourceWorkspace, targetWorkspace);
        console.log(`[migrate] Imported workspace for ${agentId}`);
      }
    }
  }

  /**
   * Import cron jobs
   */
  async importCron(importDir) {
    const cronPath = path.join(importDir, 'cron.json');
    
    if (!fs.existsSync(cronPath)) {
      console.log('[migrate] No cron jobs to import');
      return;
    }

    try {
      const cronData = JSON.parse(fs.readFileSync(cronPath, 'utf8'));
      
      for (const job of cronData.jobs || []) {
        // Re-add each job via CLI
        const jobJson = JSON.stringify(job);
        console.log(`[migrate] Would add cron job: ${job.name || job.id}`);
        // TODO: openclaw cron add --json '...'
      }
    } catch (err) {
      console.log(`[migrate] Could not import cron: ${err.message}`);
    }
  }

  /**
   * Transfer export to remote node via SSH
   */
  async transferTo(node) {
    const user = node.user || 'openclaw';
    const host = node.host || node.ip;

    console.log(`[migrate] Transferring to ${user}@${host}...`);

    // Ensure export exists
    if (!fs.existsSync(EXPORT_DIR)) {
      throw new Error('No export found. Run export first.');
    }

    return new Promise((resolve, reject) => {
      const remotePath = EXPORT_DIR.replace(os.homedir(), '~');
      
      // Use rsync for efficient transfer
      const rsync = spawn('rsync', [
        '-avz',
        '--delete',
        '-e', 'ssh -o StrictHostKeyChecking=no',
        EXPORT_DIR + '/',
        `${user}@${host}:${remotePath}/`
      ]);

      let stderr = '';
      rsync.stderr.on('data', (data) => { stderr += data; });
      rsync.stdout.on('data', (data) => { 
        process.stdout.write(`[rsync] ${data}`);
      });

      rsync.on('close', (code) => {
        if (code === 0) {
          console.log('[migrate] Transfer complete');
          resolve();
        } else {
          // Fall back to scp if rsync fails
          console.log('[migrate] rsync failed, trying scp...');
          this.transferViaScp(user, host, remotePath)
            .then(resolve)
            .catch(reject);
        }
      });

      rsync.on('error', () => {
        this.transferViaScp(user, host, remotePath)
          .then(resolve)
          .catch(reject);
      });
    });
  }

  async transferViaScp(user, host, remotePath) {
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

  /**
   * Pull export from remote node
   */
  async pullFrom(node) {
    const user = node.user || 'eli';
    const host = node.host || node.ip;

    console.log(`[migrate] Pulling from ${user}@${host}...`);

    return new Promise((resolve, reject) => {
      const remotePath = EXPORT_DIR.replace(os.homedir(), '~');

      const rsync = spawn('rsync', [
        '-avz',
        '-e', 'ssh -o StrictHostKeyChecking=no',
        `${user}@${host}:${remotePath}/`,
        EXPORT_DIR + '/'
      ]);

      let stderr = '';
      rsync.stderr.on('data', (data) => { stderr += data; });

      rsync.on('close', (code) => {
        if (code === 0) {
          console.log('[migrate] Pull complete');
          resolve();
        } else {
          reject(new Error(stderr || `rsync exited with code ${code}`));
        }
      });

      rsync.on('error', reject);
    });
  }

  /**
   * Copy directory recursively
   */
  copyDir(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true });
    
    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);
      
      if (entry.isDirectory()) {
        this.copyDir(srcPath, destPath);
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }

  /**
   * Get export info without full export
   */
  getExportInfo() {
    if (!fs.existsSync(EXPORT_DIR)) {
      return null;
    }

    const manifestPath = path.join(EXPORT_DIR, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return { exists: true, valid: false };
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return {
      exists: true,
      valid: true,
      ...manifest
    };
  }
}

// CLI
if (require.main === module) {
  const migration = new SessionMigration();
  const command = process.argv[2] || 'status';

  switch (command) {
    case 'status':
      const info = migration.getExportInfo();
      if (info) {
        console.log('[migrate] Export found:', JSON.stringify(info, null, 2));
      } else {
        console.log('[migrate] No export found');
      }
      break;

    case 'export':
      migration.exportState().then(() => {
        console.log('[migrate] Export complete');
      }).catch(err => {
        console.error(`[migrate] Export failed: ${err.message}`);
        process.exit(1);
      });
      break;

    case 'import':
      const importPath = process.argv[3] || EXPORT_DIR;
      migration.importState(importPath).then(() => {
        console.log('[migrate] Import complete');
      }).catch(err => {
        console.error(`[migrate] Import failed: ${err.message}`);
        process.exit(1);
      });
      break;

    case 'transfer':
      const nodeId = process.argv[3];
      if (!nodeId) {
        console.error('Usage: session-migrate transfer <nodeId>');
        process.exit(1);
      }
      const store = new CredentialStore();
      const node = store.getNode(nodeId);
      if (!node) {
        console.error(`Node not found: ${nodeId}`);
        process.exit(1);
      }
      migration.exportState()
        .then(() => migration.transferTo(node))
        .then(() => console.log('[migrate] Transfer complete'))
        .catch(err => {
          console.error(`[migrate] Transfer failed: ${err.message}`);
          process.exit(1);
        });
      break;

    case 'pull':
      const pullNodeId = process.argv[3];
      if (!pullNodeId) {
        console.error('Usage: session-migrate pull <nodeId>');
        process.exit(1);
      }
      const pullStore = new CredentialStore();
      const pullNode = pullStore.getNode(pullNodeId);
      if (!pullNode) {
        console.error(`Node not found: ${pullNodeId}`);
        process.exit(1);
      }
      migration.pullFrom(pullNode)
        .then(() => migration.importState())
        .then(() => console.log('[migrate] Pull and import complete'))
        .catch(err => {
          console.error(`[migrate] Pull failed: ${err.message}`);
          process.exit(1);
        });
      break;

    default:
      console.log('Usage: session-migrate [status|export|import|transfer|pull] [args]');
      console.log('');
      console.log('Commands:');
      console.log('  status              Show current export info');
      console.log('  export              Export sessions, cron, config');
      console.log('  import [path]       Import from export directory');
      console.log('  transfer <nodeId>   Export and transfer to node');
      console.log('  pull <nodeId>       Pull export from node and import');
      process.exit(1);
  }
}

module.exports = { SessionMigration, EXPORT_DIR };
