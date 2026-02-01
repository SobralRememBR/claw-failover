#!/usr/bin/env node
/**
 * Run all claw-failover tests
 */

const { execSync } = require('child_process');
const path = require('path');

const testDir = __dirname;

console.log('╔════════════════════════════════════════════════════╗');
console.log('║       🦞 claw-failover Test Suite                  ║');
console.log('╚════════════════════════════════════════════════════╝\n');

const tests = [
  { name: 'Unit Tests', file: 'run.js' },
  { name: 'Integration Tests', file: 'integration.js' },
  { name: 'Edge Case Tests', file: 'edge-cases.js' }
];

let totalPassed = 0;
let totalFailed = 0;

for (const test of tests) {
  console.log(`\n▶ Running ${test.name}...\n`);
  
  try {
    const output = execSync(`node ${path.join(testDir, test.file)}`, {
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 120000
    });
    console.log(output);
    
    // Parse results
    const match = output.match(/(\d+) passed, (\d+) failed/);
    if (match) {
      totalPassed += parseInt(match[1]);
      totalFailed += parseInt(match[2]);
    }
  } catch (err) {
    console.log(err.stdout || '');
    console.error(`\n❌ ${test.name} failed\n`);
    totalFailed++;
  }
}

console.log('\n' + '═'.repeat(54));
console.log(`\n🏆 TOTAL: ${totalPassed} passed, ${totalFailed} failed\n`);

process.exit(totalFailed > 0 ? 1 : 0);
