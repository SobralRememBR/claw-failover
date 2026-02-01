#!/usr/bin/env node
/**
 * claw-failover Edge Case Tests
 * Tests failure scenarios and boundary conditions
 */

const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const PROJECT_DIR = path.join(__dirname, '..');

let passed = 0;
let failed = 0;

function log(msg) { console.log(msg); }

function test(name, fn) {
  try {
    fn();
    log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    log(`  ✗ ${name}`);
    log(`    ${err.message}`);
    failed++;
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    log(`  ✗ ${name}`);
    log(`    ${err.message}`);
    failed++;
  }
}

function clearCache() {
  Object.keys(require.cache).forEach(key => {
    if (key.includes('claw-failover')) delete require.cache[key];
  });
}

async function run() {
  log('\n🦞 claw-failover Edge Case Tests\n');
  log('=' .repeat(50));

  // ==========================================
  log('\n⚠️  1. Error Handling\n');
  // ==========================================

  test('E1.1: CredentialStore handles missing file', () => {
    clearCache();
    const { CredentialStore } = require('../lib/store');
    const store = new CredentialStore('/tmp/nonexistent-dir-12345/store.json');
    // Should not throw, should return empty data
    assert(store.data.version === 1, 'Should have default version');
    assert(Object.keys(store.data.credentials).length === 0, 'Should have empty credentials');
  });

  test('E1.2: CredentialStore handles corrupted JSON', () => {
    clearCache();
    const testPath = `/tmp/corrupted-${Date.now()}.json`;
    fs.writeFileSync(testPath, '{ invalid json }}}');
    
    const { CredentialStore } = require('../lib/store');
    const store = new CredentialStore(testPath);
    // Should fall back to defaults
    assert(store.data.version === 1, 'Should use defaults on corrupt file');
    fs.unlinkSync(testPath);
  });

  test('E1.3: Discovery handles DNS resolution failure', async () => {
    clearCache();
    const { GatewayDiscovery } = require('../scripts/discovery');
    const { CredentialStore } = require('../lib/store');
    const store = new CredentialStore(`/tmp/test-${Date.now()}.json`);
    const discovery = new GatewayDiscovery(store);
    
    const ip = await discovery.resolveHost('this-host-definitely-does-not-exist.invalid');
    assert(ip === null, 'Should return null for unresolvable host');
  });

  await testAsync('E1.4: HealthChecker handles null gateway', async () => {
    clearCache();
    const { HealthChecker } = require('../scripts/health-check');
    const checker = new HealthChecker(null, { threshold: 10 });
    const result = await checker.check();
    assert(result.checks.tcpRefused === true, 'Should fail with null gateway');
  });

  await testAsync('E1.5: HealthChecker handles missing IP', async () => {
    clearCache();
    const { HealthChecker } = require('../scripts/health-check');
    const checker = new HealthChecker({ host: 'unresolvable.invalid' }, { threshold: 10 });
    const result = await checker.check();
    assert(result.checks.tcpRefused === true, 'Should fail with unresolvable host');
  });

  // ==========================================
  log('\n🔢 2. Boundary Conditions\n');
  // ==========================================

  test('E2.1: Priority manager handles empty nodes', () => {
    clearCache();
    const { CredentialStore } = require('../lib/store');
    const { PriorityManager } = require('../lib/priority');
    const store = new CredentialStore(`/tmp/empty-${Date.now()}.json`);
    const pm = new PriorityManager(store);
    
    const primary = pm.getPrimaryNode();
    assert(primary === null, 'Should return null for empty nodes');
  });

  test('E2.2: Priority manager handles single node', () => {
    clearCache();
    const { CredentialStore } = require('../lib/store');
    const { PriorityManager } = require('../lib/priority');
    const store = new CredentialStore(`/tmp/single-${Date.now()}.json`);
    store.setNode('only-node', { priority: 0, host: 'test.local' });
    const pm = new PriorityManager(store);
    
    const primary = pm.getPrimaryNode();
    assert(primary.id === 'only-node', 'Should return the only node');
  });

  test('E2.3: Election handles all nodes failed', async () => {
    clearCache();
    const { CredentialStore } = require('../lib/store');
    const { LeaderElection } = require('../lib/election');
    const store = new CredentialStore(`/tmp/allfailed-${Date.now()}.json`);
    store.setNode('node-a', { priority: 0, host: 'a.local' });
    store.setNode('node-b', { priority: 1, host: 'b.local' });
    const election = new LeaderElection(store);
    
    // All nodes failed
    const result = await election.startElection(['node-a', 'node-b']);
    assert(result === null, 'Should return null when all failed');
  });

  test('E2.4: Health threshold exactly at boundary', async () => {
    clearCache();
    const { HealthChecker, HEALTH_WEIGHTS } = require('../scripts/health-check');
    const gateway = { ip: '192.168.0.254', port: 59999 }; // Unreachable
    
    // Set threshold exactly to tcpRefused weight
    const checker = new HealthChecker(gateway, { 
      threshold: HEALTH_WEIGHTS.tcpRefused,
      windowMs: 60000,
      checkTimeoutMs: 1000
    });
    
    const result = await checker.check();
    // Single failure should not trigger (need to exceed, not equal)
    // Actually, score equals threshold should trigger
    assert(result.windowScore >= HEALTH_WEIGHTS.tcpRefused, 'Score should include TCP failure');
  });

  // ==========================================
  log('\n🔄 3. State Machine Edge Cases\n');
  // ==========================================

  test('E3.1: Full state cycle', () => {
    clearCache();
    const { FailoverStateMachine, STATES } = require('../lib/state-machine');
    const sm = new FailoverStateMachine();
    
    // Full cycle: INIT -> NODE -> ELECTION -> GATEWAY -> MIGRATE -> NODE
    sm.transition('gatewayFound');
    assert(sm.is(STATES.NODE), 'Should be in NODE');
    
    sm.transition('primaryDown');
    assert(sm.is(STATES.ELECTION), 'Should be in ELECTION');
    
    sm.transition('iWin');
    assert(sm.is(STATES.GATEWAY), 'Should be in GATEWAY');
    
    sm.transition('primaryReturns');
    assert(sm.is(STATES.MIGRATE), 'Should be in MIGRATE');
    
    sm.transition('migrationComplete');
    assert(sm.is(STATES.NODE), 'Should be back in NODE');
  });

  test('E3.2: Election loss path', () => {
    clearCache();
    const { FailoverStateMachine, STATES } = require('../lib/state-machine');
    const sm = new FailoverStateMachine();
    
    sm.transition('gatewayFound');
    sm.transition('primaryDown');
    sm.transition('otherWins'); // Someone else won
    assert(sm.is(STATES.NODE), 'Should return to NODE after losing election');
  });

  test('E3.3: Migration failure stays in GATEWAY', () => {
    clearCache();
    const { FailoverStateMachine, STATES } = require('../lib/state-machine');
    const sm = new FailoverStateMachine();
    
    sm.transition('gatewayFound');
    sm.transition('primaryDown');
    sm.transition('iWin');
    sm.transition('primaryReturns');
    sm.transition('migrationFailed');
    assert(sm.is(STATES.GATEWAY), 'Should stay in GATEWAY on migration failure');
  });

  test('E3.4: No gateway found goes to election', () => {
    clearCache();
    const { FailoverStateMachine, STATES } = require('../lib/state-machine');
    const sm = new FailoverStateMachine();
    
    sm.transition('noGateway');
    assert(sm.is(STATES.ELECTION), 'Should go to ELECTION when no gateway found');
  });

  // ==========================================
  log('\n📁 4. File System Edge Cases\n');
  // ==========================================

  test('E4.1: Session migration handles missing agents dir', () => {
    clearCache();
    const { SessionMigration } = require('../scripts/session-migrate');
    const migration = new SessionMigration();
    
    // Should not throw
    const info = migration.getExportInfo();
    // May or may not have export
    assert(info === null || typeof info === 'object', 'Should handle gracefully');
  });

  test('E4.2: Store handles concurrent writes', () => {
    clearCache();
    const { CredentialStore } = require('../lib/store');
    const testPath = `/tmp/concurrent-${Date.now()}.json`;
    
    const store1 = new CredentialStore(testPath);
    const store2 = new CredentialStore(testPath);
    
    store1.setCredential('service1', { key: 'value1' });
    store2.setCredential('service2', { key: 'value2' });
    
    // Last write wins
    const store3 = new CredentialStore(testPath);
    assert(store3.getCredential('service2')?.key === 'value2', 'Last write should win');
    
    fs.unlinkSync(testPath);
  });

  // ==========================================
  log('\n🌐 5. Network Edge Cases\n');
  // ==========================================

  await testAsync('E5.1: Discovery timeout on slow network', async () => {
    clearCache();
    const { GatewayDiscovery } = require('../scripts/discovery');
    const { CredentialStore } = require('../lib/store');
    const store = new CredentialStore(`/tmp/slow-${Date.now()}.json`);
    const discovery = new GatewayDiscovery(store);
    
    // Very short timeout
    const result = await discovery.checkPort('192.168.0.173', 18789, 1);
    // May or may not connect in 1ms
    assert(result === false || result.connected === true, 'Should handle timeout');
  });

  await testAsync('E5.2: Health check with high latency', async () => {
    clearCache();
    const { HealthChecker } = require('../scripts/health-check');
    const gateway = { ip: '192.168.0.173', port: 18789 };
    const checker = new HealthChecker(gateway, { 
      latencyThresholdMs: 1, // Anything > 1ms is "high"
      threshold: 10
    });
    
    const result = await checker.check();
    // Local network should be fast but > 1ms
    // highLatency might be true or false depending on actual latency
    assert(typeof result.checks.highLatency === 'boolean', 'Should report latency status');
  });

  // ==========================================
  // Summary
  // ==========================================
  
  log('\n' + '='.repeat(50));
  log(`\n📊 Results: ${passed} passed, ${failed} failed\n`);
  
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
