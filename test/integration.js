#!/usr/bin/env node
/**
 * claw-failover Integration Tests
 * Tests real-world scenarios against actual infrastructure
 */

const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const PROJECT_DIR = path.join(__dirname, '..');
const BIN = path.join(PROJECT_DIR, 'bin', 'claw-failover');
const TEST_STORE = `/tmp/claw-failover-integration-${Date.now()}.json`;

// Test config
const PRIMARY_HOST = 'openclaw.local';
const PRIMARY_IP = '192.168.0.173';
const PRIMARY_PORT = 18789;
const UNREACHABLE_IP = '192.168.0.254';
const WRONG_PORT = 59999;

let passed = 0;
let failed = 0;
let skipped = 0;
const results = [];

function log(msg) {
  console.log(msg);
}

function exec(cmd, opts = {}) {
  try {
    return execSync(cmd, { 
      encoding: 'utf8', 
      cwd: PROJECT_DIR,
      timeout: 30000,
      ...opts 
    }).trim();
  } catch (err) {
    if (opts.allowFail) return err.stdout || err.stderr || '';
    throw err;
  }
}

function test(name, fn, { skip = false } = {}) {
  if (skip) {
    log(`  ⏭️  ${name} (skipped)`);
    skipped++;
    results.push({ name, status: 'skipped' });
    return;
  }
  
  try {
    fn();
    log(`  ✓ ${name}`);
    passed++;
    results.push({ name, status: 'passed' });
  } catch (err) {
    log(`  ✗ ${name}`);
    log(`    Error: ${err.message}`);
    failed++;
    results.push({ name, status: 'failed', error: err.message });
  }
}

function cleanup() {
  try { fs.unlinkSync(TEST_STORE); } catch {}
  // Reset store to test values
  try {
    const { CredentialStore } = require('../lib/store');
    const store = new CredentialStore();
    // Re-add the correct node config
    store.setNode('mac-mini', { priority: 0, role: 'primary', host: PRIMARY_HOST, ip: PRIMARY_IP });
    store.setNode('ubuntu-hub', { priority: 1, role: 'server', host: 'openclaw-hub.local', ip: '192.168.0.161' });
  } catch {}
}

async function runTests() {
  log('\n🦞 claw-failover Integration Tests\n');
  log('=' .repeat(50));
  
  // ==========================================
  log('\n📡 1. Discovery Tests\n');
  // ==========================================
  
  test('T1.1: Scan finds OpenClaw gateway via Bonjour', () => {
    const output = exec('node scripts/discovery.js scan 2>&1', { timeout: 10000 });
    assert(output.includes('openclaw.local') || output.includes('192.168.0.173'), 
      `Expected to find gateway, got: ${output}`);
    assert(output.includes('18789'), 'Expected port 18789');
  });

  test('T1.2: Find primary returns gateway info', () => {
    const output = exec('node scripts/discovery.js find 2>&1', { timeout: 10000 });
    assert(output.includes('Found gateway') || output.includes('openclaw'), 
      `Expected to find gateway: ${output}`);
  });

  test('T1.3: checkPort returns true for reachable host', async () => {
    const { GatewayDiscovery } = require('../scripts/discovery');
    const { CredentialStore } = require('../lib/store');
    const store = new CredentialStore(TEST_STORE);
    const discovery = new GatewayDiscovery(store);
    const result = await discovery.checkPort(PRIMARY_IP, PRIMARY_PORT);
    assert(result && result.connected, `Expected connected, got: ${JSON.stringify(result)}`);
  });

  test('T1.4: checkPort returns false for unreachable host', async () => {
    const { GatewayDiscovery } = require('../scripts/discovery');
    const { CredentialStore } = require('../lib/store');
    const store = new CredentialStore(TEST_STORE + '.2');
    const discovery = new GatewayDiscovery(store);
    const result = await discovery.checkPort(UNREACHABLE_IP, PRIMARY_PORT, 2000);
    assert(result === false, `Expected false for unreachable, got: ${result}`);
  });

  // ==========================================
  log('\n🏥 2. Health Check Tests\n');
  // ==========================================

  test('T2.1: Healthy gateway passes all checks', async () => {
    const { HealthChecker } = require('../scripts/health-check');
    const gateway = { host: PRIMARY_HOST, ip: PRIMARY_IP, port: PRIMARY_PORT };
    const checker = new HealthChecker(gateway, { threshold: 10 });
    const result = await checker.check();
    assert(result.checks.tcpRefused === false, 'TCP should pass');
    assert(result.checks.httpHealth === false, 'HTTP should pass');
    assert(result.shouldFailover === false, 'Should not failover');
  });

  test('T2.2: Unreachable host fails TCP check', async () => {
    const { HealthChecker } = require('../scripts/health-check');
    const gateway = { host: 'fake.local', ip: UNREACHABLE_IP, port: PRIMARY_PORT };
    const checker = new HealthChecker(gateway, { threshold: 10, checkTimeoutMs: 2000 });
    const result = await checker.check();
    assert(result.checks.tcpRefused === true, 'TCP should fail');
  });

  test('T2.3: Wrong port fails TCP check', async () => {
    const { HealthChecker } = require('../scripts/health-check');
    const gateway = { host: PRIMARY_HOST, ip: PRIMARY_IP, port: WRONG_PORT };
    const checker = new HealthChecker(gateway, { threshold: 10 });
    const result = await checker.check();
    assert(result.checks.tcpRefused === true, 'TCP should fail on wrong port');
  });

  test('T2.4: Health score accumulates failures', async () => {
    const { HealthChecker, HEALTH_WEIGHTS } = require('../scripts/health-check');
    const gateway = { host: 'fake.local', ip: UNREACHABLE_IP, port: WRONG_PORT };
    const checker = new HealthChecker(gateway, { threshold: 20, windowMs: 60000, checkTimeoutMs: 1000 });
    
    // Run multiple checks
    await checker.check();
    await checker.check();
    const result = await checker.check();
    
    // Score should accumulate
    assert(result.windowScore > HEALTH_WEIGHTS.tcpRefused, 
      `Score should accumulate: ${result.windowScore}`);
  });

  // ==========================================
  log('\n🔄 3. State Machine Tests\n');
  // ==========================================

  test('T3.1: Valid state transitions work', () => {
    const { FailoverStateMachine, STATES } = require('../lib/state-machine');
    const sm = new FailoverStateMachine();
    
    assert(sm.getState() === STATES.INIT, 'Should start in INIT');
    assert(sm.transition('gatewayFound'), 'INIT->NODE should work');
    assert(sm.getState() === STATES.NODE, 'Should be in NODE');
    assert(sm.transition('primaryDown'), 'NODE->ELECTION should work');
    assert(sm.getState() === STATES.ELECTION, 'Should be in ELECTION');
  });

  test('T3.2: Invalid transitions are rejected', () => {
    const { FailoverStateMachine, STATES } = require('../lib/state-machine');
    const sm = new FailoverStateMachine();
    
    const result = sm.transition('primaryDown'); // Can't from INIT
    assert(result === false, 'Invalid transition should return false');
    assert(sm.getState() === STATES.INIT, 'State should not change');
  });

  test('T3.3: State history is recorded', () => {
    const { FailoverStateMachine } = require('../lib/state-machine');
    const sm = new FailoverStateMachine();
    
    sm.transition('gatewayFound');
    sm.transition('primaryDown');
    
    const history = sm.getHistory();
    assert(history.length === 2, `Expected 2 transitions, got ${history.length}`);
    assert(history[0].event === 'gatewayFound', 'First event should be gatewayFound');
  });

  // ==========================================
  log('\n📋 4. Node Management Tests\n');
  // ==========================================

  test('T4.1: Add node via CLI', () => {
    exec(`${BIN} nodes add test-node test.local 5 server`);
    const output = exec(`${BIN} nodes list`);
    assert(output.includes('test-node'), 'Should list added node');
  });

  test('T4.2: Nodes are sorted by priority', () => {
    const output = exec(`${BIN} nodes list`);
    const lines = output.split('\n').filter(l => l.includes('['));
    
    // Extract priorities
    const priorities = lines.map(l => {
      const match = l.match(/\[(\d+)\]/);
      return match ? parseInt(match[1]) : -1;
    }).filter(p => p >= 0);
    
    // Check sorted
    for (let i = 1; i < priorities.length; i++) {
      assert(priorities[i] >= priorities[i-1], 'Nodes should be sorted by priority');
    }
  });

  test('T4.3: Remove node via CLI', () => {
    exec(`${BIN} nodes remove test-node`);
    const output = exec(`${BIN} nodes list`);
    assert(!output.includes('test-node'), 'Should not list removed node');
  });

  // ==========================================
  log('\n🔑 5. Credential Sync Tests\n');
  // ==========================================

  test('T5.1: Import from OpenClaw config runs', () => {
    const output = exec(`${BIN} sync import 2>&1`, { allowFail: true });
    assert(output.includes('Importing') || output.includes('imported'), 
      `Should attempt import: ${output}`);
  });

  test('T5.2: Store persists and loads', () => {
    const { CredentialStore } = require('../lib/store');
    const testPath = `/tmp/test-store-persist-${Date.now()}.json`;
    
    // Write
    const store1 = new CredentialStore(testPath);
    store1.setCredential('test-service', { apiKey: 'test-key-123' });
    
    // Read in new instance
    const store2 = new CredentialStore(testPath);
    const cred = store2.getCredential('test-service');
    
    assert(cred && cred.apiKey === 'test-key-123', 'Credential should persist');
    fs.unlinkSync(testPath);
  });

  test('T5.3: Sync status shows store info', () => {
    const output = exec(`node scripts/credential-sync.js status 2>&1`);
    assert(output.includes('storePath') || output.includes('.claw-failover'), 
      'Should show store path');
  });

  // ==========================================
  log('\n📦 6. Session Migration Tests\n');
  // ==========================================

  test('T6.1: Export creates manifest', () => {
    const output = exec(`${BIN} migrate export 2>&1`);
    assert(output.includes('Exported') || output.includes('Exporting'), 
      `Should export: ${output}`);
    
    const manifestPath = path.join(process.env.HOME, '.openclaw/failover-export/manifest.json');
    assert(fs.existsSync(manifestPath), 'Manifest should exist');
  });

  test('T6.2: Manifest contains required fields', () => {
    const manifestPath = path.join(process.env.HOME, '.openclaw/failover-export/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    
    assert(manifest.exportedAt, 'Should have exportedAt');
    assert(manifest.exportedBy, 'Should have exportedBy');
    assert(Array.isArray(manifest.agents), 'Should have agents array');
  });

  test('T6.3: Migrate status shows export info', () => {
    const output = exec(`${BIN} migrate status 2>&1`);
    assert(output.includes('exportedAt') || output.includes('exists'), 
      'Should show export status');
  });

  // ==========================================
  log('\n🖥️  7. CLI Tests\n');
  // ==========================================

  test('T7.1: Help command works', () => {
    const output = exec(`${BIN} help`);
    assert(output.includes('claw-failover'), 'Should show name');
    assert(output.includes('Commands'), 'Should list commands');
  });

  test('T7.2: Version command works', () => {
    const output = exec(`${BIN} version`);
    assert(output.match(/\d+\.\d+\.\d+/), 'Should show version number');
  });

  test('T7.3: Unknown command errors gracefully', () => {
    const output = exec(`${BIN} nonexistent 2>&1`, { allowFail: true });
    assert(output.includes('Unknown command') || output.includes('help'), 
      'Should error gracefully');
  });

  test('T7.4: Store command shows data', () => {
    const output = exec(`${BIN} store 2>&1`);
    assert(output.includes('nodes') || output.includes('credentials'), 
      'Should show store data');
  });

  // ==========================================
  log('\n🚀 8. Daemon Tests\n');
  // ==========================================

  test('T8.1: Daemon starts and discovers gateway', async () => {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        daemon.kill('SIGINT');
        reject(new Error('Daemon did not discover gateway in time'));
      }, 15000);

      const daemon = spawn('node', ['scripts/claw-failover.js'], {
        cwd: PROJECT_DIR,
        stdio: ['pipe', 'pipe', 'pipe']
      });

      let output = '';
      daemon.stdout.on('data', (data) => {
        output += data.toString();
        // Check for successful discovery
        if (output.includes('Found') && output.includes('gateway')) {
          clearTimeout(timeout);
          daemon.kill('SIGINT');
          resolve();
        }
      });

      daemon.stderr.on('data', (data) => {
        output += data.toString();
      });

      daemon.on('close', (code) => {
        clearTimeout(timeout);
        if (output.includes('Found') || output.includes('NODE')) {
          resolve();
        } else {
          reject(new Error(`Daemon exited without discovery. Output: ${output.slice(-500)}`));
        }
      });
    });
  });

  test('T8.2: Daemon transitions to NODE state', async () => {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        daemon.kill('SIGINT');
        reject(new Error('Daemon did not reach NODE state'));
      }, 20000);

      const daemon = spawn('node', ['scripts/claw-failover.js'], {
        cwd: PROJECT_DIR,
        stdio: ['pipe', 'pipe', 'pipe']
      });

      let output = '';
      daemon.stdout.on('data', (data) => {
        output += data.toString();
        if (output.includes('→ NODE') || output.includes('Starting health monitoring')) {
          clearTimeout(timeout);
          daemon.kill('SIGINT');
          resolve();
        }
      });

      daemon.stderr.on('data', (data) => {
        output += data.toString();
      });

      daemon.on('close', () => {
        clearTimeout(timeout);
        if (output.includes('NODE') || output.includes('monitoring')) {
          resolve();
        }
      });
    });
  });

  // ==========================================
  // Summary
  // ==========================================
  
  log('\n' + '='.repeat(50));
  log(`\n📊 Results: ${passed} passed, ${failed} failed, ${skipped} skipped\n`);
  
  if (failed > 0) {
    log('Failed tests:');
    results.filter(r => r.status === 'failed').forEach(r => {
      log(`  - ${r.name}: ${r.error}`);
    });
  }
  
  cleanup();
  process.exit(failed > 0 ? 1 : 0);
}

// Run
runTests().catch(err => {
  console.error('Test runner error:', err);
  process.exit(1);
});
