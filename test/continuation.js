// The continuation loop: after N cycles the agent is restarted with an empty
// context and told to pick the run up from `.autodev/` on disk.
//
// This is the pattern long-horizon harnesses converge on — state in the
// filesystem, context deliberately thrown away — and it is the one thing a
// queue of pre-written messages structurally cannot do.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { SessionManager } = require('../src/main/manager');
const { DEFAULTS } = require('../src/main/store');
const ledger = require('../src/main/ledger');

// A throwaway git repo, so the signals are real ones.
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-cont-'));
const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
git('init', '-q');
git('config', 'user.email', 't@example.com');
git('config', 'user.name', 'test');
fs.writeFileSync(path.join(repo, 'a.txt'), 'seed\n');
git('add', '.');
git('commit', '-qm', 'seed');

const store = {
  data: {
    ...DEFAULTS,
    quietMs: 700,
    cooldownMs: 300,
    contextResetCycles: 2,
    composerCommand: `node "${path.join(__dirname, 'stub-composer.js')}"`,
    composerTimeoutMs: 15000,
  },
  set() {}, get(k) { return k === undefined ? this.data : this.data[k]; },
};

const mgr = new SessionManager(store);
const injected = [];
const notices = [];
mgr.on('inject', (i) => { injected.push(i.text); console.log(`  → ${i.text.slice(0, 70)}`); });
mgr.on('notice', (n) => { notices.push(n.kind); console.log('  notice:', n.kind); });

const s = mgr.create({
  name: 'cont',
  cwd: repo,
  command: `node "${path.join(__dirname, 'fake-agent.js')}" 40`,
  profileId: 'claude',
  mode: 'goal',
  goal: '루프가 계속 도는지 확인한다',
  prompts: ['계속 고도화해'],
  autopilot: true,
});

setTimeout(() => {
  // Each session keeps its own book under `.autodev/<name>/`, so two runs in
  // one repository cannot overwrite each other's goal or journal.
  const sub = ledger.slug(s.name);
  const reentry = injected.filter((t) => t.includes(`${ledger.DIR}/${sub}/GOAL.md`));
  const goalFile = ledger.readGoal(repo, sub);
  const journal = ledger.readJournalTail(repo, 10, sub);

  console.log('\n--- result ---');
  console.log('cycles:', s.cycles, '| context resets:', s.contextResets);
  console.log('GOAL.md written      :', !!goalFile);
  console.log('journal entries      :', (journal.match(/^## /gm) || []).length);
  console.log('re-entry injections  :', reentry.length);
  console.log('contextReset notices :', notices.filter((k) => k === 'contextReset').length);

  // The bug this guards: killing the old PTY fires its `onExit` after the
  // replacement is already running. Without a generation tag that stale event
  // marked the session exited and switched autopilot off, so the run died on
  // the very first reset.
  console.log('survived resets      :', !s.exited && s.autopilot);

  const ok = !s.exited && s.autopilot
    && s.contextResets >= 1
    && reentry.length >= 1
    && !!goalFile
    && /약화/.test(goalFile)
    && (journal.match(/^## /gm) || []).length >= 1
    && notices.includes('contextReset');

  console.log(ok
    ? '\nPASS: context reset restarted the agent and handed it the on-disk state'
    : '\nFAIL');
  mgr.disposeAll();
  try { fs.rmSync(repo, { recursive: true, force: true }); } catch {}
  process.exit(ok ? 0 : 1);
}, 30000);
