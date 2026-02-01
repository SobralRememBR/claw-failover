#!/usr/bin/env node
/**
 * claw-failover tests
 * Basic integration tests
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let testNum = 0;
function getTestStore() {
  return `/tmp/claw-failover-test-${++testNum}-${Date.now()}.json`;
}

const tests = [];
let passed = 0;
let failed = 0;
const tempFiles = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function cleanup() {
  for (const f of tempFiles) {
    try { fs.unlinkSync(f); } catch {}
  }
}

function clearRequireCache() {
  // Clear all claw-failover modules from cache
  Object.keys(require.cache).forEach(key => {
    if (key.includes('claw-failover')) {
      delete require.cache[key];
    }
  });
}

async function run() {
  console.log('🦞 claw-failover tests\n');

  for (const { name, fn } of tests) {
    clearRequireCache(); // Clear module cache before each test
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      failed++;
    }
  }

  cleanup();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

// Tests

test('CredentialStore - create and save', () => {
  const { CredentialStore } = require('../lib/store');
  const storePath = getTestStore();
  tempFiles.push(storePath);
  const store = new CredentialStore(storePath);
  store.setCredential('test', { apiKey: 'test-key' });
  assert.strictEqual(store.getCredential('test').apiKey, 'test-key');
});

test('CredentialStore - node management', () => {
  const { CredentialStore } = require('../lib/store');
  const storePath = getTestStore();
  tempFiles.push(storePath);
  const store = new CredentialStore(storePath);
  store.setNode('test-node', { priority: 0, role: 'primary', host: 'test.local' });
  const node = store.getNode('test-node');
  assert.strictEqual(node.priority, 0);
  assert.strictEqual(node.role, 'primary');
});

test('PriorityManager - sort by priority', () => {
  const { CredentialStore } = require('../lib/store');
  const storePath = getTestStore();
  tempFiles.push(storePath);
  const store = new CredentialStore(storePath);
  store.setNode('node-a', { priority: 2, host: 'a.local' });
  store.setNode('node-b', { priority: 0, host: 'b.local' });
  store.setNode('node-c', { priority: 1, host: 'c.local' });
  const sorted = store.getNodesByPriority();
  assert.strictEqual(sorted[0].id, 'node-b', `Expected node-b first, got ${sorted[0]?.id}`);
  assert.strictEqual(sorted[1].id, 'node-c', `Expected node-c second, got ${sorted[1]?.id}`);
  assert.strictEqual(sorted[2].id, 'node-a', `Expected node-a third, got ${sorted[2]?.id}`);
});

test('StateMachine - transitions', () => {
  const { FailoverStateMachine, STATES } = require('../lib/state-machine');
  const sm = new FailoverStateMachine();
  assert.strictEqual(sm.getState(), STATES.INIT);
  sm.transition('gatewayFound');
  assert.strictEqual(sm.getState(), STATES.NODE);
  sm.transition('primaryDown');
  assert.strictEqual(sm.getState(), STATES.ELECTION);
  sm.transition('iWin');
  assert.strictEqual(sm.getState(), STATES.GATEWAY);
});

test('StateMachine - invalid transition', () => {
  const { FailoverStateMachine, STATES } = require('../lib/state-machine');
  const sm = new FailoverStateMachine();
  const result = sm.transition('primaryDown');
  assert.strictEqual(result, false);
  assert.strictEqual(sm.getState(), STATES.INIT);
});

test('LeaderElection - priority-based', async () => {
  const { CredentialStore } = require('../lib/store');
  const { LeaderElection } = require('../lib/election');
  const storePath = getTestStore();
  tempFiles.push(storePath);
  const store = new CredentialStore(storePath);
  store.setNode('node-a', { priority: 2, host: 'a.local' });
  store.setNode('node-b', { priority: 0, host: 'b.local' });
  const election = new LeaderElection(store);
  const result = await election.startElection([]);
  assert.strictEqual(result.winner, 'node-b', `Expected node-b to win, got ${result.winner}`);
});

test('GatewayDiscovery - checkPort unreachable', async () => {
  const { GatewayDiscovery } = require('../scripts/discovery');
  const { CredentialStore } = require('../lib/store');
  const storePath = getTestStore();
  tempFiles.push(storePath);
  const store = new CredentialStore(storePath);
  const discovery = new GatewayDiscovery(store);
  const result = await discovery.checkPort('127.0.0.1', 59999);
  assert.strictEqual(result, false);
});

test('HealthChecker - weights defined', () => {
  const { HEALTH_WEIGHTS } = require('../scripts/health-check');
  assert.strictEqual(typeof HEALTH_WEIGHTS.websocketPing, 'number');
  assert.strictEqual(typeof HEALTH_WEIGHTS.tcpRefused, 'number');
  assert.strictEqual(typeof HEALTH_WEIGHTS.mdnsGone, 'number');
  assert.strictEqual(HEALTH_WEIGHTS.mdnsGone, 5);
});

test('ServiceAdvertiser - info', () => {
  const { ServiceAdvertiser } = require('../lib/advertise');
  const advertiser = new ServiceAdvertiser({ name: 'test', port: 12345 });
  const info = advertiser.getInfo();
  assert.strictEqual(info.name, 'test');
  assert.strictEqual(info.port, 12345);
  assert.strictEqual(info.advertising, false);
});

test('SessionMigration - has methods', () => {
  const { SessionMigration } = require('../scripts/session-migrate');
  const migration = new SessionMigration();
  assert.strictEqual(typeof migration.exportState, 'function');
  assert.strictEqual(typeof migration.importState, 'function');
  assert.strictEqual(typeof migration.transferTo, 'function');
});

// Run
run();
