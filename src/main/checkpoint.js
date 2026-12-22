'use strict';

const { execFile } = require('child_process');

/**
 * A restore point before each instruction, without touching the user's repo.
 *
 * An unattended run can go backwards: a cycle breaks a check that used to
 * pass, and by the time anyone looks there are three more cycles on top of it.
 * Being able to say "put it back to before that instruction" is the difference
 * between reading the journal and being able to act on it.
 *
 * `git stash create` is the right tool: it writes a commit object capturing
 * the working tree and leaves everything else alone — no branch moves, no
 * stash entries, no staged changes, nothing in `git log`. The object simply
 * sits in the object store until git garbage-collects it.
 *
 * Restoring is deliberately manual. Reverting an agent's work automatically,
 * while nobody is watching, is not a decision this should make on its own.
 */

function git(args, cwd, timeoutMs = 10000) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 22 },
      (err, stdout, stderr) => resolve({
        ok: !err,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
      }));
  });
}

/**
 * Capture the current working tree.
 * @returns {Promise<string|null>} a commit sha, or null when there is nothing
 *   to capture (a clean tree) or this is not a repository.
 */
async function capture(cwd) {
  const r = await git(['stash', 'create'], cwd);
  if (!r.ok) return null;
  return r.stdout || null;      // empty output means the tree was clean
}

/**
 * Put tracked files back to how they looked at `sha`.
 *
 * Files the agent *created* since then are left in place: deleting untracked
 * files on a restore risks destroying something the user made, and that is not
 * a risk worth taking to undo a bad cycle.
 */
async function restore(cwd, sha) {
  if (!sha) return { ok: false, error: 'no checkpoint' };
  const r = await git(['checkout', sha, '--', '.'], cwd, 20000);
  return r.ok ? { ok: true } : { ok: false, error: r.stderr || 'restore failed' };
}

/** Is this sha still in the object store? Checkpoints can be collected. */
async function exists(cwd, sha) {
  if (!sha) return false;
  const r = await git(['cat-file', '-e', `${sha}^{commit}`], cwd);
  return r.ok;
}

module.exports = { capture, restore, exists };
