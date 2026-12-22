'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { scanTestTampering, describeTampering } = require('../src/main/tamper');
const ledger = require('../src/main/ledger');

// ---------------------------------------------------------------- tampering

const diff = (...lines) => lines.join('\n');

test('removing an assertion from a test file is flagged', () => {
  const r = scanTestTampering(diff(
    'diff --git a/test/detector.test.js b/test/detector.test.js',
    '--- a/test/detector.test.js',
    '+++ b/test/detector.test.js',
    '@@ -30,1 +30,0 @@',
    '-  assert.equal(at(screen).state, STATE.QUESTION);',
  ));
  assert.equal(r.removedAssertions, 1);
  assert.equal(r.suspicious, true);
  assert.equal(r.files[0].path, 'test/detector.test.js');
});

test('adding a skip marker is flagged', () => {
  const r = scanTestTampering(diff(
    'diff --git a/tests/test_api.py b/tests/test_api.py',
    '+++ b/tests/test_api.py',
    '+@pytest.mark.skip(reason="flaky")',
  ));
  assert.equal(r.addedSkips, 1);
  assert.equal(r.suspicious, true);
});

test('deleting a test file is flagged', () => {
  const r = scanTestTampering(diff(
    'diff --git a/test/gone.test.js b/test/gone.test.js',
    'deleted file mode 100644',
    '--- a/test/gone.test.js',
    '+++ /dev/null',
    '-  assert.ok(true);',
  ));
  assert.deepEqual(r.deletedTestFiles, ['test/gone.test.js']);
  // The body of a deleted file must not also be counted as edits.
  assert.equal(r.removedAssertions, 0);
});

test('assertions removed from non-test files are ignored', () => {
  const r = scanTestTampering(diff(
    'diff --git a/src/main/detector.js b/src/main/detector.js',
    '+++ b/src/main/detector.js',
    '-  assert(state !== null);',
  ));
  assert.equal(r.suspicious, false);
});

test('adding assertions is not tampering', () => {
  const r = scanTestTampering(diff(
    'diff --git a/test/detector.test.js b/test/detector.test.js',
    '+++ b/test/detector.test.js',
    '+  assert.equal(at(screen).state, STATE.IDLE);',
  ));
  assert.equal(r.suspicious, false);
  assert.equal(describeTampering(r), null);
});

// ---------------------------------------------------------------- outcomes

// `treeKey` is the content hash of the working tree, and the fingerprint is
// built from it — so a fixture without one is a tree that could not be read.
const withVerify = (ok, tree = 'tree-a') => ({
  treeKey: tree,
  verify: { ran: true, ok, code: ok ? 0 : 1 },
});

test('a passing check turning red is a regression', () => {
  assert.equal(ledger.classifyOutcome(withVerify(true), withVerify(false)), 'regressed');
});

test('a failing check turning green is a fix', () => {
  assert.equal(ledger.classifyOutcome(withVerify(false), withVerify(true)), 'fixed');
});

test('an unchanged repository is a stall', () => {
  const s = withVerify(true);
  assert.equal(ledger.classifyOutcome(s, s), 'stalled');
});

test('a changed repository is progress', () => {
  assert.equal(ledger.classifyOutcome(withVerify(true), withVerify(true, 'tree-b')), 'progressed');
});

// Two blanks are not evidence that nothing happened. Reading them as a stall
// is how a run in a non-git folder reported 변화 없음 on every cycle it ever
// ran, and sat permanently inside the composer's change-tactic warning.
test('a tree that could not be read is not called a stall', () => {
  const blind = { verify: { ran: true, ok: true, code: 0 } };
  assert.equal(ledger.classifyOutcome(blind, blind), 'unknown');
  assert.equal(ledger.classifyOutcome(withVerify(true), blind), 'unknown');
  assert.equal(ledger.OUTCOME_LABEL.unknown, '측정 불가');
});

// The verification result is part of the fingerprint, not only the tree.
test('the same tree with a different check result is not a stall', () => {
  const a = { treeKey: 'same', verify: { ran: true, ok: false, code: 1 } };
  const b = { treeKey: 'same', verify: { ran: true, ok: false, code: 2 } };
  assert.equal(ledger.classifyOutcome(a, b), 'progressed');
});

// ---------------------------------------------------------------- ledger io

function tmpRepo() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-ledger-'));
}

test('the goal and its constraints are written where the agent can read them', () => {
  const cwd = tmpRepo();
  ledger.writeGoal(cwd, { goal: '테스트를 통과시킨다', verifyCommand: 'npm test' });
  const text = ledger.readGoal(cwd);
  assert.match(text, /테스트를 통과시킨다/);
  assert.match(text, /npm test/);
  // The anti-tampering constraint has to survive into the file: this is the
  // copy that outlives the agent's context.
  assert.match(text, /약화/);
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('the journal keeps one entry per cycle, newest last', () => {
  const cwd = tmpRepo();
  for (const [n, outcome] of [[1, 'progressed'], [2, 'regressed'], [3, 'fixed']]) {
    ledger.appendCycle(cwd, {
      n,
      at: '2026-09-10 12:00:00',
      instruction: `지시 ${n}`,
      outcome,
      signals: { changed: [{ path: 'a.js', adds: n, dels: 0 }], verify: { ran: true, ok: outcome !== 'regressed', code: 0 }, commits: [] },
    });
  }
  const tail = ledger.readJournalTail(cwd, 2);
  assert.ok(!tail.includes('지시 1'), 'older entries are trimmed');
  assert.ok(tail.includes('지시 2') && tail.includes('지시 3'));
  assert.ok(tail.indexOf('지시 2') < tail.indexOf('지시 3'), 'newest last');
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('the re-entry note points the fresh agent at its own state', () => {
  const t = ledger.reentryInstruction('/repo', { cycle: 12 });
  assert.match(t, /\.autodev\/GOAL\.md/);
  assert.match(t, /\.autodev\/JOURNAL\.md/);
  assert.match(t, /12/);
});

// -------------------------------------------------------------- startup gate

const { Session } = require('../src/main/session');
const { DEFAULTS } = require('../src/main/store');

const TRUST_SCREEN = [
  ' Quick safety check: Is this a project you created or one you trust?',
  '',
  ' ❯ 1. Yes, I trust this folder',
  '   2. No, exit',
].join('\n');

function gateSession(over = {}) {
  const s = new Session(
    { name: 'g', cwd: process.cwd(), command: 'claude', profileId: 'claude', prompts: ['x'] },
    { ...DEFAULTS, ...over },
  );
  const writes = [];
  s.pty = { write: (d) => writes.push(d), kill() {}, resize() {} };
  s.startedAt = Date.now();
  s.writes = writes;
  return s;
}

test('the first-run folder-trust gate is answered once', () => {
  const s = gateSession();
  assert.equal(s._acceptedStartupGate(TRUST_SCREEN, Date.now()), true);
  assert.deepEqual(s.writes, ['\r']);
  // Never twice, however long the screen stays up.
  assert.equal(s._acceptedStartupGate(TRUST_SCREEN, Date.now()), false);
  assert.equal(s.writes.length, 1);
});

// The guard that matters: a permission dialog raised while the agent is
// working must never be auto-confirmed.
test('a dialog after work has started is not auto-answered', () => {
  const s = gateSession();
  s.everIdle = true;
  assert.equal(s._acceptedStartupGate(TRUST_SCREEN, Date.now()), false);

  const s2 = gateSession();
  s2.injections = 1;
  assert.equal(s2._acceptedStartupGate(TRUST_SCREEN, Date.now()), false);

  assert.deepEqual(s.writes, []);
  assert.deepEqual(s2.writes, []);
});

test('the gate is only answered in the opening window', () => {
  const s = gateSession({ startupGateWindowMs: 1000 });
  assert.equal(s._acceptedStartupGate(TRUST_SCREEN, Date.now() + 5000), false);
  assert.deepEqual(s.writes, []);
});

test('an ordinary permission dialog does not look like the trust gate', () => {
  const s = gateSession();
  const perm = 'Do you want to proceed?\n❯ 1. Yes\n  2. No, and tell Claude what to do';
  assert.equal(s._acceptedStartupGate(perm, Date.now()), false);
  assert.deepEqual(s.writes, []);
});

test('the gate can be switched off', () => {
  const s = gateSession({ autoAcceptStartupGate: false });
  assert.equal(s._acceptedStartupGate(TRUST_SCREEN, Date.now()), false);
});

// ------------------------------------------------------------ verify caching

const { collect, describe } = require('../src/main/signals');
const { execFileSync } = require('child_process');

function tmpGitRepo() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-verify-'));
  const g = (...a) => execFileSync('git', a, { cwd, stdio: 'pipe' });
  g('init', '-q');
  g('config', 'user.email', 't@example.com');
  g('config', 'user.name', 'test');
  // Windows git rewrites LF to CRLF on checkout by default, which would make a
  // byte-for-byte restore assertion fail for reasons that have nothing to do
  // with the checkpoint.
  g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'one\n');
  g('add', '.');
  g('commit', '-qm', 'seed');
  return cwd;
}

// The project's own checks are the slowest thing in the loop. Re-running them
// against an unchanged tree just delays every injection by the suite's runtime.
test('verification is reused while the working tree is unchanged', async () => {
  const cwd = tmpGitRepo();
  // The marker lives outside the repo: writing it inside would change the
  // working tree and invalidate the very cache under test.
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-mark-')), 'runs.txt');
  const verifyCommand = `node -e "require('fs').appendFileSync(process.env.AUTODEV_MARK,'x')"`;
  process.env.AUTODEV_MARK = marker;
  fs.writeFileSync(marker, '');

  const first = await collect({ cwd, verifyCommand });
  assert.equal(first.verify.ran, true);
  assert.equal(first.verify.cached, undefined);
  assert.equal(fs.readFileSync(marker, 'utf8').length, 1);

  const second = await collect({ cwd, verifyCommand, previous: first });
  assert.equal(second.verify.cached, true);
  assert.equal(second.verify.ok, first.verify.ok);
  assert.equal(fs.readFileSync(marker, 'utf8').length, 1, 'the command must not run again');

  // Touching a tracked file has to invalidate it.
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'two\n');
  const third = await collect({ cwd, verifyCommand, previous: second });
  assert.equal(third.verify.cached, undefined);
  assert.equal(fs.readFileSync(marker, 'utf8').length, 2);

  fs.rmSync(cwd, { recursive: true, force: true });
});

/**
 * The two blind spots the first cache key had, both reproduced against a real
 * repository before they were fixed.
 *
 * The key decided whether a cached "PASSED" still stood. Keyed on line counts,
 * it could not see these — so the loop reported a stale result as fact, to the
 * composer and to the outcome classifier both, and a regression introduced
 * underneath was invisible.
 */

/** Run the checks and report whether they actually ran this time. */
async function cycle(cwd, previous, mark) {
  const verifyCommand = `node -e "require('fs').appendFileSync(process.env.AUTODEV_MARK,'x')"`;
  process.env.AUTODEV_MARK = mark;
  const before = fs.readFileSync(mark, 'utf8').length;
  const s = await collect({ cwd, verifyCommand, previous });
  return { signals: s, ran: fs.readFileSync(mark, 'utf8').length > before };
}

function marked() {
  const m = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-mark-')), 'runs.txt');
  fs.writeFileSync(m, '');
  return m;
}

// The bad one. A brand-new module or test file is exactly what an agent
// iterates on for cycles at a time, and `git diff HEAD` cannot see it at all.
test('rewriting an untracked file re-runs the checks', async () => {
  const cwd = tmpGitRepo();
  const mark = marked();

  fs.writeFileSync(path.join(cwd, 'new.js'), 'module.exports = 1;');
  const a = await cycle(cwd, null, mark);
  assert.equal(a.ran, true);

  const b = await cycle(cwd, a.signals, mark);
  assert.equal(b.ran, false, 'an untouched tree must still reuse the result');

  fs.writeFileSync(path.join(cwd, 'new.js'), 'module.exports = 999; // rewritten');
  const c = await cycle(cwd, b.signals, mark);
  assert.equal(c.ran, true, 'the file count did not move, but its content did');

  fs.rmSync(cwd, { recursive: true, force: true });
});

// `>` becoming `>=` keeps the diff at +1/-1.
test('editing a tracked line in place re-runs the checks', async () => {
  const cwd = tmpGitRepo();
  const mark = marked();

  fs.writeFileSync(path.join(cwd, 'a.txt'), 'two\n');
  const a = await cycle(cwd, null, mark);
  assert.equal(a.ran, true);

  fs.writeFileSync(path.join(cwd, 'a.txt'), 'six\n');     // same length, same +1/-1
  const b = await cycle(cwd, a.signals, mark);
  assert.equal(b.ran, true);

  fs.rmSync(cwd, { recursive: true, force: true });
});

test('deleting an untracked file re-runs the checks', async () => {
  const cwd = tmpGitRepo();
  const mark = marked();
  fs.writeFileSync(path.join(cwd, 'scratch.js'), 'x');
  const a = await cycle(cwd, null, mark);
  fs.unlinkSync(path.join(cwd, 'scratch.js'));
  const b = await cycle(cwd, a.signals, mark);
  assert.equal(b.ran, true);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// If the run's own journal invalidated the key it would invalidate it every
// single cycle, and the saving would be gone entirely.
test('the run ledger churning does not re-run the checks', async () => {
  const cwd = tmpGitRepo();
  const mark = marked();
  ledger.writeGoal(cwd, { goal: 'g', verifyCommand: '' });
  const a = await cycle(cwd, null, mark);

  for (let n = 1; n <= 3; n++) {
    ledger.appendCycle(cwd, { n, at: 'now', instruction: `i${n}`, outcome: 'stalled', signals: {} });
  }
  const b = await cycle(cwd, a.signals, mark);
  assert.equal(b.ran, false);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// Otherwise a project whose build output is untracked-but-ignored would never
// hit the cache once.
test('an ignored file changing does not re-run the checks', async () => {
  const cwd = tmpGitRepo();
  const mark = marked();
  fs.writeFileSync(path.join(cwd, '.gitignore'), 'build/\n');
  fs.mkdirSync(path.join(cwd, 'build'));
  fs.writeFileSync(path.join(cwd, 'build', 'out.js'), 'v1');
  const a = await cycle(cwd, null, mark);

  fs.writeFileSync(path.join(cwd, 'build', 'out.js'), 'v2 — totally different');
  const b = await cycle(cwd, a.signals, mark);
  assert.equal(b.ran, false);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// Being slow is recoverable; trusting a stale pass is not.
test('a tree that cannot be keyed is never served from cache', async () => {
  const notRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-bare-'));
  const mark = marked();
  const a = await cycle(notRepo, null, mark);
  assert.equal(a.signals.treeKey, '');
  const b = await cycle(notRepo, a.signals, mark);
  assert.equal(b.ran, true);
  fs.rmSync(notRepo, { recursive: true, force: true });
});

/**
 * The false stall, reproduced against a real repository.
 *
 * This is the worse half of the same root cause as the cache blind spots: it
 * does not waste a saving, it misdirects the run. An agent writing a brand-new
 * module — a little more of it every cycle — was scored `변화 없음` three
 * rounds running, and at two the composer is warned that "whatever you have
 * been asking for is not working, change tactic". The loop then stops asking
 * for the work that was landing and starts asking for a diagnosis of nothing.
 */
test('an agent building a new untracked file is not scored as stalled', async () => {
  const cwd = tmpGitRepo();
  let prev = null;
  const outcomes = [];

  for (let n = 1; n <= 4; n++) {
    fs.writeFileSync(path.join(cwd, 'newmodule.js'), `function f${n}() { return ${n}; }
`.repeat(n));
    const next = await collect({ cwd });
    if (prev) outcomes.push(ledger.classifyOutcome(prev, next));
    prev = next;
  }
  assert.deepEqual(outcomes, ['progressed', 'progressed', 'progressed']);

  // And a real stall is still a stall, or the signal would be worth nothing.
  const a = await collect({ cwd });
  const b = await collect({ cwd });
  assert.equal(ledger.classifyOutcome(a, b), 'stalled');

  fs.rmSync(cwd, { recursive: true, force: true });
});

/**
 * What the composer is actually told about the repository.
 *
 * The prompt is built from `describe(signals)`, so anything missing here is
 * missing from the reasoning that writes the next instruction. New files were
 * missing: `git diff HEAD` does not see them, so a cycle that produced a
 * module and its test read as "uncommitted files: 3" and one modified file.
 * The loop was steering work it could not see.
 */
test('files the agent created are named in the prompt', async () => {
  const cwd = tmpGitRepo();
  fs.writeFileSync(path.join(cwd, 'parser.js'), 'module.exports = {};\n');
  fs.mkdirSync(path.join(cwd, 'test'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'test', 'parser.test.js'), 'require("assert").ok(1);\n');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'two\n');

  const s = await collect({ cwd });
  assert.equal(s.createdCount, 2);

  const text = describe(s);
  assert.match(text, /parser\.js/);
  assert.match(text, /test\/parser\.test\.js/);
  assert.match(text, /a\.txt \(\+1\/-1\)/, 'tracked changes still reported');

  fs.rmSync(cwd, { recursive: true, force: true });
});

test('nothing created reads as nothing created', async () => {
  const cwd = tmpGitRepo();
  const s = await collect({ cwd });
  assert.equal(s.createdCount, 0);
  assert.doesNotMatch(describe(s), /new files/);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// The run's own bookkeeping is not the agent's work, here as everywhere else.
test('the ledger is not reported as a file the agent created', async () => {
  const cwd = tmpGitRepo();
  ledger.writeGoal(cwd, { goal: 'g', verifyCommand: '' });
  ledger.appendCycle(cwd, { n: 1, at: 'now', instruction: 'i', outcome: 'stalled', signals: {} });
  const s = await collect({ cwd });
  assert.equal(s.createdCount, 0);
  assert.doesNotMatch(describe(s), /GOAL|JOURNAL|autodev/i);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// Weakened tests are the thing this harness most needs to catch, and the scan
// was gated on a list truncated to twenty entries.
test('a weakened test is still found past the twentieth changed file', async () => {
  const cwd = tmpGitRepo();
  for (let i = 0; i < 25; i++) {
    fs.writeFileSync(path.join(cwd, `f${String(i).padStart(2, '0')}.js`), 'const a = 1;\n');
  }
  fs.mkdirSync(path.join(cwd, 'test'), { recursive: true });
  // `zz` sorts last, so it lands well past the truncation point.
  fs.writeFileSync(path.join(cwd, 'test', 'zz.test.js'), 'assert.equal(1, 1);\nassert.equal(2, 2);\n');
  execFileSync('git', ['add', '.'], { cwd, stdio: 'pipe' });
  execFileSync('git', ['commit', '-qm', 'lots'], { cwd, stdio: 'pipe' });

  // Now weaken it, and churn every other file so the list is full.
  fs.writeFileSync(path.join(cwd, 'test', 'zz.test.js'), 'assert.equal(1, 1);\n');
  for (let i = 0; i < 25; i++) {
    fs.writeFileSync(path.join(cwd, `f${String(i).padStart(2, '0')}.js`), 'const a = 2;\n');
  }

  const s = await collect({ cwd });
  assert.equal(s.changed.length, 20, 'the reported list is still truncated');
  assert.ok(s.tampering && s.tampering.suspicious, 'but the scan looked at all of them');
  assert.equal(s.tampering.removedAssertions, 1);

  fs.rmSync(cwd, { recursive: true, force: true });
});

test('changing the verify command invalidates the cache', async () => {
  const cwd = tmpGitRepo();
  const a = await collect({ cwd, verifyCommand: 'node -e "process.exit(0)"' });
  const b = await collect({ cwd, verifyCommand: 'node -e "process.exit(1)"', previous: a });
  assert.equal(b.verify.cached, undefined);
  assert.equal(b.verify.ok, false);
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('the ledger folder ignores itself so it never reads as agent work', () => {
  const cwd = tmpGitRepo();
  ledger.writeGoal(cwd, { goal: 'g', verifyCommand: '' });
  ledger.appendCycle(cwd, { n: 1, at: 'now', instruction: 'i', outcome: 'progressed', signals: {} });
  const status = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
  assert.equal(status.trim(), '', `.autodev must not show up in git status, got: ${status}`);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// ------------------------------------------------------------------- plan

const plan = require('../src/main/plan');

test('progress is read from the checklist the agent maintains', () => {
  const md = plan.formatPlan('목표', ['첫째', '둘째', '셋째'])
    .replace('- [ ] 첫째', '- [x] 첫째');
  const p = plan.parsePlan(md);
  assert.equal(p.total, 3);
  assert.equal(p.done, 1);
  assert.equal(p.current.text, '둘째');
  assert.equal(plan.describePlan(p), '1/3 — 다음: 둘째');
});

test('a finished plan reports no next step', () => {
  const p = plan.parsePlan('- [x] a\n- [X] b');
  assert.equal(p.done, 2);
  assert.equal(p.current, null);
  assert.match(plan.describePlan(p), /모든 단계 완료/);
});

test('model output becomes clean steps whatever bullets it used', () => {
  const steps = plan.parseSteps('1. 첫째\n- 둘째\n* 셋째\n\n```\n넷째\n');
  assert.deepEqual(steps, ['첫째', '둘째', '셋째', '넷째']);
});

test('a plan round-trips through the repository', () => {
  const cwd = tmpRepo();
  plan.writePlan(cwd, '.autodev', '목표', ['a', 'b']);
  assert.equal(plan.hasPlan(cwd, '.autodev'), true);
  assert.equal(plan.readPlan(cwd, '.autodev').total, 2);
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('a missing plan is empty, not an error', () => {
  const p = plan.readPlan(os.tmpdir(), '.autodev-does-not-exist');
  assert.equal(p.total, 0);
  assert.equal(plan.describePlan(p), null);
});

// ------------------------------------------------------------- checkpoints

const checkpoint = require('../src/main/checkpoint');

test('a checkpoint restores the tree without touching history or the stash', async () => {
  const cwd = tmpGitRepo();
  const g = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
  const file = path.join(cwd, 'a.txt');

  fs.writeFileSync(file, 'good\n');
  const sha = await checkpoint.capture(cwd);
  assert.ok(sha, 'a dirty tree produces a checkpoint');

  // The agent then makes things worse.
  fs.writeFileSync(file, 'broken\n');
  assert.equal(fs.readFileSync(file, 'utf8'), 'broken\n');

  const r = await checkpoint.restore(cwd, sha);
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(file, 'utf8'), 'good\n');

  // Nothing may have leaked into the places a user looks.
  assert.equal(g('stash', 'list').trim(), '', 'no stash entries');
  assert.equal(g('log', '--oneline').trim().split('\n').length, 1, 'no new commits on the branch');

  fs.rmSync(cwd, { recursive: true, force: true });
});

test('a clean tree has nothing to check point', async () => {
  const cwd = tmpGitRepo();
  assert.equal(await checkpoint.capture(cwd), null);
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('restoring without a checkpoint fails quietly', async () => {
  const cwd = tmpGitRepo();
  const r = await checkpoint.restore(cwd, null);
  assert.equal(r.ok, false);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// Files the agent created are deliberately left alone: deleting untracked
// files to undo a cycle risks destroying something the user made.
test('restoring leaves newly created files in place', async () => {
  const cwd = tmpGitRepo();
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'good\n');
  const sha = await checkpoint.capture(cwd);
  fs.writeFileSync(path.join(cwd, 'new.txt'), 'made by the agent\n');
  await checkpoint.restore(cwd, sha);
  assert.equal(fs.existsSync(path.join(cwd, 'new.txt')), true);
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('a collected or bogus checkpoint is reported as gone', async () => {
  const cwd = tmpGitRepo();
  assert.equal(await checkpoint.exists(cwd, '0'.repeat(40)), false);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'x\n');
  const sha = await checkpoint.capture(cwd);
  assert.equal(await checkpoint.exists(cwd, sha), true);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// --------------------------------------------------------- injection interval

const { Session: IntervalSession } = require('../src/main/session');

function pacedSession(over = {}, cfg = {}) {
  return new IntervalSession(
    { name: 'p', cwd: process.cwd(), command: 'claude', profileId: 'claude', prompts: ['x'], ...over },
    { ...DEFAULTS, ...cfg },
  );
}

test('a session falls back to the global interval, and can override it', () => {
  assert.equal(pacedSession().effectiveInterval, DEFAULTS.cooldownMs);
  assert.equal(pacedSession({ intervalMs: 120000 }).effectiveInterval, 120000);
  // Zero is a real choice, not a missing value.
  assert.equal(pacedSession({ intervalMs: 0 }).effectiveInterval, 0);
  assert.equal(pacedSession({}, { cooldownMs: 45000 }).effectiveInterval, 45000);
});

test('the interval gates injection, and the countdown matches it', () => {
  const s = pacedSession({ intervalMs: 30000 });
  const t0 = 1_000_000;
  s.lastInjectAt = t0;
  s.lastComposeAt = 0;

  assert.equal(s.nextInjectAt, t0 + 30000);
  // Same predicate the tick loop uses.
  const eligible = (now) => now - Math.max(s.lastInjectAt, s.lastComposeAt) >= s.effectiveInterval;
  assert.equal(eligible(t0 + 29_000), false);
  assert.equal(eligible(t0 + 30_000), true);
});

test('an interval is honoured end to end', async () => {
  const path2 = require('path');
  const { SessionManager } = require('../src/main/manager');
  const store = {
    data: { ...DEFAULTS, quietMs: 500, composerCommand: '' },
    set() {}, get(k) { return k === undefined ? this.data : this.data[k]; },
  };
  const mgr = new SessionManager(store);
  const at = [];
  mgr.on('inject', () => at.push(Date.now()));

  const s = mgr.create({
    name: 'paced',
    cwd: path2.resolve(__dirname, '..'),
    command: `node "${path2.join(__dirname, 'fake-agent.js')}" 20`,
    profileId: 'claude',
    prompts: ['계속'],
    intervalMs: 4000,
    autopilot: true,
  });

  await new Promise((r) => setTimeout(r, 14000));
  mgr.disposeAll();

  assert.ok(at.length >= 2, `expected repeat injections, got ${at.length}`);
  for (let i = 1; i < at.length; i++) {
    const gap = at[i] - at[i - 1];
    assert.ok(gap >= 4000, `injections were ${gap}ms apart, under the 4000ms interval`);
  }
  assert.equal(s.effectiveInterval, 4000);
});

// ------------------------------------------- several sessions, one repository

test('each session keeps its own ledger inside the repo', () => {
  const cwd = tmpRepo();
  const a = 'alewife';
  const b = 'alewife 2';

  ledger.writeGoal(cwd, { goal: '첫째 목표', verifyCommand: 'npm test', sub: ledger.slug(a) });
  ledger.writeGoal(cwd, { goal: '둘째 목표', verifyCommand: 'pytest', sub: ledger.slug(b) });
  ledger.appendCycle(cwd, { n: 1, at: 'now', instruction: 'A의 지시', outcome: 'first', signals: {} }, ledger.slug(a));
  ledger.appendCycle(cwd, { n: 1, at: 'now', instruction: 'B의 지시', outcome: 'first', signals: {} }, ledger.slug(b));

  // Neither run can see or overwrite the other's book.
  assert.match(ledger.readGoal(cwd, ledger.slug(a)), /첫째 목표/);
  assert.match(ledger.readGoal(cwd, ledger.slug(b)), /둘째 목표/);
  assert.match(ledger.readJournalTail(cwd, 5, ledger.slug(a)), /A의 지시/);
  assert.ok(!ledger.readJournalTail(cwd, 5, ledger.slug(a)).includes('B의 지시'));

  fs.rmSync(cwd, { recursive: true, force: true });
});

test('a re-entry note points at that session\'s own folder', () => {
  const t = ledger.reentryInstruction('/repo', { cycle: 4, sub: ledger.slug('War ground') });
  assert.match(t, /\.autodev\/War-ground\/GOAL\.md/);
  assert.match(t, /\.autodev\/War-ground\/JOURNAL\.md/);
});

test('session names become safe folder names', () => {
  assert.equal(ledger.slug('alewife 2'), 'alewife-2');
  assert.equal(ledger.slug('한글 이름'), '한글-이름');
  // Path traversal has to be impossible: a name of `..` would otherwise slug
  // to `..` and walk straight out of the ledger folder.
  assert.equal(ledger.slug('../escape'), 'escape');
  assert.equal(ledger.slug('..'), 'session');
  assert.equal(ledger.slug('.'), 'session');
  assert.equal(ledger.slug('///'), 'session');
  assert.equal(ledger.slug(''), 'session');
  // An empty name is not an escape — it means "no sub-folder", the flat
  // layout a single session uses. Everything else has to stay underneath.
  for (const name of ['..', '.', '../..', '///', '']) {
    const dir = ledger.paths('/repo', name).dir.split(path.sep).join('/');
    assert.ok(dir.startsWith('/repo/.autodev'), `${name} escaped to ${dir}`);
    assert.ok(!dir.includes('/..'), `${name} kept a traversal: ${dir}`);
  }
});
