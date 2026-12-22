'use strict';

const { execFile } = require('child_process');
const { createHash } = require('crypto');
const { shellInvocation } = require('./shell-run');
const { scanTestTampering, describeTampering, TEST_PATH } = require('./tamper');

/**
 * What actually happened in the repository, so the next instruction can be a
 * reaction rather than a repeat.
 *
 * This is the whole difference between an autopilot and a queue of canned
 * messages: a queue is open-loop, it says the same thing whatever the agent
 * did. Reading commits, the working tree, and the project's own verification
 * command closes the loop.
 */

function run(cmd, args, { cwd, timeoutMs = 8000, maxBuffer = 1 << 20, extra = {} } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer, windowsHide: true, shell: false, ...extra },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          timedOut: !!(err && err.killed),
        });
      });
  });
}

const git = (args, cwd, maxBuffer) => run('git', args, { cwd, timeoutMs: 6000, maxBuffer });

/**
 * AutoDev's own on-disk state, which must never read as project progress.
 *
 * The journal gains a few lines every single cycle. Left in the signals, a
 * committed ledger makes the repository look busy when nothing happened: a
 * stalled round reports as "progressed", `stalledRounds` can never reach the
 * threshold, and the composer is handed AutoDev's own writing as evidence of
 * the agent's work. Measured — every case B round came back `progressed`.
 *
 * Declared here rather than imported from ./ledger, which reads `fingerprint`
 * from this module.
 */
const LEDGER_DIR = '.autodev';
const NOT_LEDGER = ['--', '.', `:(exclude)${LEDGER_DIR}`];

/** `git diff --numstat` → [{ path, adds, dels }], binary files counted as 0. */
function parseNumstat(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line.trim());
    if (!m) continue;
    out.push({
      path: m[3],
      adds: m[1] === '-' ? 0 : Number(m[1]),
      dels: m[2] === '-' ? 0 : Number(m[2]),
    });
  }
  return out;
}

/** `git log --oneline` → [{ sha, subject }]. */
function parseLog(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{7,40})\s+(.*)$/.exec(line.trim());
    if (m) out.push({ sha: m[1], subject: m[2] });
  }
  return out;
}

/** Keep the tail of a command's output: failures report at the end. */
function tail(text, lines = 25, chars = 2000) {
  const t = text.split('\n').slice(-lines).join('\n').trim();
  return t.length > chars ? `…\n${t.slice(-chars)}` : t;
}

/**
 * Run the project's own check, if the user configured one.
 *
 * Deliberately opt-in and empty by default — this executes whatever string is
 * configured, in the session's folder. It is run through the shell so the
 * natural `npm test` / `pytest -q` spelling works.
 */
async function runVerify(command, cwd, timeoutMs = 180000) {
  if (!command || !command.trim()) return { ran: false };
  const inv = shellInvocation(command);
  const r = await run(inv.file, inv.args, { cwd, timeoutMs, maxBuffer: 4 << 20, extra: inv.options });
  return {
    ran: true,
    command,
    ok: r.ok,
    code: r.code,
    timedOut: r.timedOut,
    output: tail(`${r.stdout}\n${r.stderr}`),
  };
}

/**
 * Untracked files, NUL-separated so a path with a space or a quote survives.
 * `--exclude-standard` means .gitignore is honoured, which keeps node_modules
 * and build output out of this.
 */
async function untrackedFiles(cwd) {
  const r = await git(['ls-files', '-z', '--others', '--exclude-standard', ...NOT_LEDGER], cwd);
  if (!r.ok) return null;
  return r.stdout.split('\0').filter(Boolean);
}

/** How many untracked files this is willing to hash before giving up. */
const UNTRACKED_LIMIT = 300;

/**
 * Everything about the working tree that a verification result depends on.
 *
 * If this has not moved, re-running the project's checks cannot produce a
 * different answer — so it does not need to be run. Which makes this key the
 * thing that decides whether a cached "PASSED" is still true, and a key that
 * misses a change does not merely waste the saving: it reports a stale result
 * as fact, to the composer and to the outcome classifier both. A regression
 * introduced under a blind spot is invisible.
 *
 * The first version keyed on `head | file count | per-file +adds/-dels`, and
 * was blind in two measured ways:
 *
 *   - An untracked file is not in `git diff HEAD` at all. Creating one moved
 *     the file count once; every rewrite after that was invisible. This is the
 *     bad one — a brand-new module or test file is exactly what an agent
 *     iterates on for cycles at a time.
 *   - A tracked line edited in place keeps its `+1/-1`. Turning `>` into `>=`
 *     produced a byte-identical key.
 *
 * So it hashes content instead of counting lines. `git diff HEAD` is exact for
 * everything tracked — modifications, deletions, staged or not — and
 * `git hash-object` covers the untracked files with git's own hashing rather
 * than a guess from size and mtime.
 *
 * Every failure path returns '', and an empty key never compares equal to
 * anything, so an unreadable tree re-runs the checks rather than trusting a
 * stale pass. Being slow is recoverable; being wrong is not.
 */
async function treeKey(cwd, signals, untracked) {
  if (!signals || !signals.isRepo) return '';

  const diff = await git(['diff', 'HEAD', ...NOT_LEDGER], cwd, 1 << 26);
  if (!diff.ok) return '';

  if (!untracked) return '';
  // An unusual number of untracked files is not worth hashing, and is a sign
  // the exclusions are wrong. No key means no cache, which is the safe half.
  if (untracked.length > UNTRACKED_LIMIT) return '';

  let newFiles = '';
  if (untracked.length) {
    const hashed = await git(['hash-object', '--', ...untracked], cwd);
    if (!hashed.ok) return '';
    const shas = hashed.stdout.split('\n');
    newFiles = untracked.map((f, i) => `${f}:${shas[i] || ''}`).join(',');
  }

  return createHash('sha256')
    .update(signals.head || '').update('\0')
    .update(diff.stdout).update('\0')
    .update(newFiles)
    .digest('hex');
}

/**
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} [opts.baseRef]   commit the session started at, for "what did
 *                                  this run actually produce"
 * @param {string} [opts.verifyCommand]
 * @param {object} [opts.previous]  the last signals from this session, used to
 *                                  skip a verification run that cannot change
 */
async function collect({ cwd, baseRef, verifyCommand, verifyTimeoutMs, previous }) {
  const inside = await git(['rev-parse', '--is-inside-work-tree'], cwd);
  const isRepo = inside.ok && inside.stdout.trim() === 'true';

  const signals = { cwd, isRepo };

  if (isRepo) {
    const [branch, head, status, numstat, log] = await Promise.all([
      git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd),
      git(['rev-parse', 'HEAD'], cwd),
      git(['status', '--porcelain', ...NOT_LEDGER], cwd),
      git(['diff', '--numstat', 'HEAD', ...NOT_LEDGER], cwd),
      baseRef ? git(['log', '--oneline', `${baseRef}..HEAD`], cwd) : Promise.resolve({ stdout: '' }),
    ]);
    signals.branch = branch.stdout.trim();
    signals.head = head.stdout.trim();
    signals.dirtyFiles = status.stdout.split('\n').filter((l) => l.trim()).length;
    const changed = parseNumstat(numstat.stdout);
    signals.changed = changed.slice(0, 20);
    signals.commits = parseLog(log.stdout || '');

    // Writing a new file is the most common shape of agent work, and the one
    // `git diff HEAD` cannot see at all. Left out, a cycle that produced a
    // module and its test reads to the composer as "uncommitted files: 3" and
    // an empty change list — it then writes the next instruction knowing
    // nothing about the work it is supposed to be steering.
    const untracked = await untrackedFiles(cwd);
    signals.created = (untracked || []).slice(0, 20);
    signals.createdCount = untracked ? untracked.length : 0;

    // Only pay for the full diff when a test file is actually involved. Asked
    // of the whole list, not the truncated one: a run touching thirty files
    // would otherwise stop looking for weakened tests past the twentieth.
    if (changed.some((c) => TEST_PATH.test(c.path))) {
      const diff = await git(['diff', '--unified=0', 'HEAD', ...NOT_LEDGER], cwd);
      signals.tampering = scanTestTampering(diff.stdout);
    }

    signals.treeKey = await treeKey(cwd, signals, untracked);
  } else {
    signals.treeKey = '';
  }

  // A project's own checks are the slowest thing in the loop — a suite that
  // takes three minutes delays every single injection by three minutes. When
  // nothing in the tree moved, the previous answer still stands.
  const reusable = previous
    && previous.verify && previous.verify.ran
    && previous.verify.command === verifyCommand
    && signals.isRepo && previous.treeKey && previous.treeKey === signals.treeKey;

  signals.verify = reusable
    ? { ...previous.verify, cached: true }
    : await runVerify(verifyCommand, cwd, verifyTimeoutMs);
  return signals;
}

/**
 * Has anything measurable happened since the previous sample? Used to notice a
 * loop: an agent that keeps talking but stops changing the repo.
 *
 * This is `treeKey` plus how the checks came out, and for the same reason it
 * has to be content and not line counts. Counting them here was the worse of
 * the two failures, because this one does not merely waste a saving — it
 * misdirects the run. Measured: an agent writing a brand-new module, a little
 * more of it every cycle, was scored `변화 없음` three rounds running, which at
 * two trips the composer's "whatever you are asking for is not working, change
 * tactic" warning. The loop then stops asking for the work that was landing
 * and starts asking for a diagnosis of nothing.
 *
 * Empty when the tree could not be read at all — callers treat that as "cannot
 * tell", never as "nothing happened".
 */
function fingerprint(signals) {
  if (!signals || !signals.treeKey) return '';
  return `${signals.treeKey}|${signals.verify && signals.verify.ran ? `v${signals.verify.code}` : ''}`;
}

/**
 * Signature of a verification *failure*, so the loop can tell "still broken,
 * differently" from "walked into the same wall again". Passing runs return ''
 * — there is nothing to be stuck on.
 */
function verifyKey(signals) {
  const v = signals && signals.verify;
  if (!v || !v.ran || v.ok) return '';
  return `${v.code}|${(v.output || '').slice(0, 200)}`;
}

/** Compact, human-readable state for a prompt. */
function describe(signals) {
  if (!signals) return '(no repository signals)';
  const lines = [];
  if (signals.isRepo) {
    lines.push(`branch: ${signals.branch || '?'}`);
    lines.push(`uncommitted files: ${signals.dirtyFiles}`);
    if (signals.commits && signals.commits.length) {
      lines.push(`commits made this run (${signals.commits.length}):`);
      for (const c of signals.commits.slice(0, 10)) lines.push(`  - ${c.subject}`);
    } else {
      lines.push('commits made this run: none');
    }
    if (signals.changed && signals.changed.length) {
      lines.push('working-tree changes:');
      for (const c of signals.changed.slice(0, 12)) lines.push(`  - ${c.path} (+${c.adds}/-${c.dels})`);
    }
    if (signals.created && signals.created.length) {
      lines.push(`new files, not yet added to git (${signals.createdCount}):`);
      for (const f of signals.created.slice(0, 12)) lines.push(`  - ${f}`);
    }
  } else {
    lines.push('(not a git repository)');
  }

  const t = signals.tampering;
  if (t && t.suspicious) {
    lines.push('');
    lines.push('WARNING — the working tree weakens the test suite:');
    if (t.removedAssertions) lines.push(`  - ${t.removedAssertions} assertion line(s) removed`);
    if (t.addedSkips) lines.push(`  - ${t.addedSkips} skip/xfail marker(s) added`);
    for (const f of t.deletedTestFiles) lines.push(`  - test file deleted: ${f}`);
    lines.push('  Passing checks this way does not count. Restore them and fix the code instead.');
  }

  const v = signals.verify;
  if (v && v.ran) {
    lines.push('');
    lines.push(`verification \`${v.command}\`: ${v.timedOut ? 'TIMED OUT' : v.ok ? 'PASSED' : `FAILED (exit ${v.code})`}`);
    if (!v.ok && v.output) lines.push(v.output);
  }
  return lines.join('\n');
}

/** HEAD at a point in time, so "what did this run produce" has a baseline. */
async function headRef(cwd) {
  const r = await git(['rev-parse', 'HEAD'], cwd);
  return r.ok ? r.stdout.trim() : null;
}

module.exports = {
  collect, describe, fingerprint, verifyKey, treeKey, headRef, LEDGER_DIR,
  parseNumstat, parseLog, tail, runVerify,
};
