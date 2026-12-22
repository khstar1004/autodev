'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { buildPrompt, cleanOutput } = require('../src/main/composer');
const { verifyKey } = require('../src/main/signals');

const signals = {
  isRepo: true,
  branch: 'main',
  dirtyFiles: 2,
  commits: [],
  changed: [{ path: 'a.js', adds: 3, dels: 1 }],
  verify: { ran: true, ok: false, code: 1, command: 'npm test', output: 'MODULE_NOT_FOUND' },
};

const prompt = (over = {}) => buildPrompt({
  goal: '테스트를 통과시킨다', signals, history: [], stalledRounds: 0, language: 'Korean', ...over,
});

test('the prompt carries the goal and the observed state', () => {
  const p = prompt();
  assert.match(p, /테스트를 통과시킨다/);
  assert.match(p, /branch: main/);
  assert.match(p, /verification `npm test`: FAILED \(exit 1\)/);
});

// A verification command is typed by hand and can be wrong. Measured: a typo
// in it reported the same MODULE_NOT_FOUND every round, and three instructions
// in a row chased a path bug that had never existed.
test('a verification failure that keeps repeating is called out', () => {
  assert.doesNotMatch(prompt({ verifyRepeats: 1 }), /verification command is written by hand/);
  assert.match(prompt({ verifyRepeats: 2 }), /verification command is written by hand/);
});

test('a repository that stops changing is called out', () => {
  assert.doesNotMatch(prompt({ stalledRounds: 1 }), /has not changed for/);
  assert.match(prompt({ stalledRounds: 3 }), /has not changed for 3 instructions/);
});

test('instructions already given are listed so they are not repeated', () => {
  assert.match(prompt({ history: ['첫 번째', '두 번째'] }), /1\. 첫 번째\n2\. 두 번째/);
});

test('the same failure keys the same, a different one does not', () => {
  const other = { ...signals, verify: { ...signals.verify, output: 'AssertionError' } };
  assert.equal(verifyKey(signals), verifyKey({ ...signals }));
  assert.notEqual(verifyKey(signals), verifyKey(other));
  // A passing run is nothing to be stuck on.
  assert.equal(verifyKey({ verify: { ran: true, ok: true, code: 0 } }), '');
  assert.equal(verifyKey({ verify: { ran: false } }), '');
});

test('composer output is unwrapped, and junk is rejected', () => {
  assert.equal(cleanOutput('```\n테스트를 고쳐라\n```'), '테스트를 고쳐라');
  assert.equal(cleanOutput('"테스트를 고쳐라"'), '테스트를 고쳐라');
  assert.equal(cleanOutput('- 테스트를 고쳐라'), '테스트를 고쳐라');
  assert.equal(cleanOutput('알겠습니다.\n\n테스트를 고쳐라'), '테스트를 고쳐라');
  assert.equal(cleanOutput('   '), null);
  assert.equal(cleanOutput('가'.repeat(401)), null);
});

// AutoDev writes its own journal into the repository it is watching. Left in
// the signals, that made a round where nothing happened report as progress:
// the journal gains lines every cycle, so the fingerprint always differed,
// `stalledRounds` could never reach its threshold, and the composer was handed
// AutoDev's own writing as evidence of the agent's work.
test('the run ledger is kept out of the repository signals', async (t) => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { execFileSync } = require('child_process');
  const { collect, fingerprint } = require('../src/main/signals');
  const ledger = require('../src/main/ledger');

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-ledger-'));
  t.after(() => { try { fs.rmSync(repo, { recursive: true, force: true }); } catch {} });
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'test');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'seed\n');
  git('add', '.');
  git('commit', '-qm', 'seed');

  ledger.writeGoal(repo, { goal: '테스트', verifyCommand: '' });
  ledger.appendCycle(repo, { n: 1, at: 'now', instruction: '첫 지시', outcome: 'first', signals: {} });

  // The ledger folder ignores itself, so it never enters the user's history:
  // AutoDev is a tool running on someone else's project, and adding tracked
  // files to it would follow them into their commits and their pull requests.
  // Staging everything must therefore find nothing to stage.
  git('add', '-A');
  assert.equal(
    execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: repo, encoding: 'utf8' }).trim(),
    '',
    'the ledger must not be stageable',
  );

  const before = await collect({ cwd: repo });
  ledger.appendCycle(repo, { n: 2, at: 'now', instruction: '둘째 지시', outcome: 'stalled', signals: {} });
  const after = await collect({ cwd: repo });

  assert.deepEqual(after.changed, [], 'the journal must not read as a working-tree change');
  assert.equal(after.dirtyFiles, 0);
  assert.equal(fingerprint(before), fingerprint(after), 'a round where nothing happened must look unchanged');
  assert.equal(ledger.classifyOutcome(before, after), 'stalled');
});

/**
 * How long "never repeat an instruction already listed above" stays true.
 *
 * The rule is enforced against the list in the prompt, so the list *is* the
 * rule. Capped at twelve it expired on cycle thirteen — silently, and only in
 * runs long enough to matter, which is every run this tool is for. The loop
 * was then free to re-issue cycle 3's instruction on cycle 30 and count it as
 * new.
 */
const { formatHistory } = require('../src/main/composer');
const { Session } = require('../src/main/session');
const { DEFAULTS } = require('../src/main/store');

const many = (n) => Array.from({ length: n }, (_, i) => `지시 ${i + 1} — ${'가'.repeat(200)}`);

/** No checkpoints: `inject()` would otherwise spawn a `git stash create` per
 *  call, against the real repository, hundreds of times over. */
const bare = () => {
  const s = new Session({ cwd: process.cwd() }, { ...DEFAULTS, keepCheckpoints: false });
  s.pty = { write() {} };
  return s;
};

test('a long run remembers every instruction it gave, not the last few', () => {
  const s = bare();
  for (const text of many(40)) s.inject(text);

  assert.equal(s.history.length, 40);
  assert.match(s.history[0], /^지시 1 /);
});

test('the memory is still bounded', () => {
  const s = bare();
  for (const text of many(260)) s.inject(text);
  assert.equal(s.history.length, 200);
  assert.match(s.history[0], /^지시 61 /);       // the oldest fell off, the rest held
});

test('every instruction is listed, and the numbering says which is which', () => {
  const listed = formatHistory(many(40)).split('\n');
  assert.equal(listed.length, 40);
  assert.match(listed[0], /^1\. 지시 1 /);
  assert.match(listed[39], /^40\. 지시 40 /);
});

test('the recent ones are quoted whole and the old ones are shortened', () => {
  const listed = formatHistory(many(12)).split('\n');
  // 12 given, the last 8 verbatim -> 1..4 shortened.
  assert.ok(listed[3].endsWith('…'), 'an older instruction should be shortened');
  assert.ok(!listed[4].endsWith('…'), 'the last eight are quoted in full');
  assert.ok(listed[3].length < 100 && listed[4].length > 150);
});

test('shortening never costs the part that identifies an instruction', () => {
  const listed = formatHistory(many(20)).split('\n');
  for (let i = 0; i < 20; i++) assert.match(listed[i], new RegExp(`^${i + 1}\. 지시 ${i + 1} `));
});

test('a short instruction is left alone wherever it sits in the list', () => {
  const listed = formatHistory(['첫 지시', ...many(11)]).split('\n');
  assert.equal(listed[0], '1. 첫 지시');
});

test('no history reads as no history', () => {
  assert.match(formatHistory([]), /this is the first instruction/);
  assert.match(formatHistory(undefined), /this is the first instruction/);
});
