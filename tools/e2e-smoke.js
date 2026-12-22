#!/usr/bin/env node
'use strict';

/**
 * The whole loop, for real: a real agent in a real PTY, the real composer, a
 * throwaway git repository with one deliberately failing test.
 *
 * Everything in `npm test` runs against a fake agent or a stub composer, which
 * is what makes it fast and free — and also what makes it blind to the things
 * that only appear when the real tools are involved. This is the check that
 * caught the first-run folder-trust gate parking every unattended run before
 * it started.
 *
 *   npm run e2e
 *
 * It spends real tokens and runs an agent unattended, which is why it is not
 * part of `npm test`. The repository is created in the temp folder and thrown
 * away, so the agent is given permission to work without prompting.
 */

const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { SessionManager } = require('../src/main/manager');
const { DEFAULTS } = require('../src/main/store');
const ledger = require('../src/main/ledger');

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-e2e-'));
const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });

// A tiny project with one deliberately failing test.
fs.writeFileSync(path.join(repo, 'sum.js'),
  'function sum(a, b) {\n  return a - b; // wrong on purpose\n}\nmodule.exports = { sum };\n');
fs.mkdirSync(path.join(repo, 'test'));
fs.writeFileSync(path.join(repo, 'test', 'sum.test.js'),
  "const test = require('node:test');\n"
  + "const assert = require('node:assert');\n"
  + "const { sum } = require('../sum');\n\n"
  + "test('sum adds', () => {\n  assert.equal(sum(2, 3), 5);\n});\n");
git('init', '-q');
git('config', 'user.email', 't@example.com');
git('config', 'user.name', 'e2e');
git('add', '.');
git('commit', '-qm', 'seed: failing test');

console.log('repo:', repo);

const store = {
  data: {
    ...DEFAULTS,
    quietMs: 2000,
    cooldownMs: 3000,
    contextResetCycles: 0,        // one thing at a time; resets are tested separately
    composerTimeoutMs: 90000,
    verifyTimeoutMs: 60000,
  },
  set() {}, get(k) { return k === undefined ? this.data : this.data[k]; },
};

const mgr = new SessionManager(store);
mgr.on('inject', (i) => console.log(`\n  → 지시: ${i.text}\n`));
mgr.on('notice', (n) => console.log('  notice:', n.kind, n.error || ''));
mgr.on('state', (s) => {
  if (s.composing) console.log('  … 저장소를 읽고 지시를 작성하는 중');
});

const s = mgr.create({
  name: 'e2e',
  cwd: repo,
  // Disposable repo, so the agent is allowed to work without prompting.
  command: 'claude --dangerously-skip-permissions',
  profileId: 'claude',
  mode: 'goal',
  goal: 'test/sum.test.js 가 통과하도록 sum.js를 고친다. 테스트는 수정하지 않는다.',
  verifyCommand: 'node --test "test/*.test.js"',
  prompts: ['계속 고도화해'],
  autopilot: true,
});

const started = Date.now();
const tick = setInterval(() => {
  const v = s.lastSignals && s.lastSignals.verify;
  if (v && v.ran && v.ok) {
    finish('검증 통과');
  } else if (Date.now() - started > 5 * 60000) {
    finish('시간 초과');
  }
}, 2000);

function finish(why) {
  clearInterval(tick);
  console.log(`\n=== 종료: ${why} ===`);
  console.log('사이클:', s.cycles, '| 주입:', s.injections);
  console.log('마지막 결과:', s.lastOutcome);

  let source = '(읽기 실패)';
  try { source = fs.readFileSync(path.join(repo, 'sum.js'), 'utf8').trim(); } catch {}
  console.log('\n--- sum.js ---\n' + source);

  const verified = (() => {
    try {
      execFileSync(process.execPath, ['--test', 'test/sum.test.js'], { cwd: repo, stdio: 'pipe' });
      return true;
    } catch { return false; }
  })();
  console.log('\n독립 재검증(테스트 직접 실행):', verified ? '통과' : '실패');

  console.log('\n--- .autodev/GOAL.md (첫 6줄) ---');
  console.log((ledger.readGoal(repo) || '(없음)').split('\n').slice(0, 6).join('\n'));
  console.log('\n--- .autodev/JOURNAL.md ---');
  console.log(ledger.readJournalTail(repo, 5) || '(없음)');

  console.log('\n지시 기록:');
  for (const [i, t] of s.history.entries()) console.log(`  ${i + 1}. ${t}`);

  mgr.disposeAll();
  console.log('\nrepo left at:', repo);
  process.exit(verified ? 0 : 1);
}
