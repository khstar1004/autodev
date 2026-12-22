// Every instruction AutoDev injects has to actually reach the agent.
//
// The agent here writes down each line it receives, so "sent" and "heard" can
// be compared directly. That is the only way this failure shows up: the app's
// own counters said 19 injections while the agent had seen 10 of them.
//
// The bug: a context reset ran in the same `finally` as `inject()`, so
// `restart()` killed the PTY before the deferred Enter was written. With a
// reset every 2 cycles, 9 of 19 instructions vanished and the agent received
// nothing but re-entry notes — the run did no work at all.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { SessionManager } = require('../src/main/manager');
const { DEFAULTS } = require('../src/main/store');

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-delivery-'));
const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
git('init', '-q');
git('config', 'user.email', 't@example.com');
git('config', 'user.name', 'test');
fs.writeFileSync(path.join(repo, 'a.txt'), 'seed\n');
git('add', '.');
git('commit', '-qm', 'seed');

// An agent that records what it hears. Kept out of the repo it works in, so
// its log never shows up in the repository signals.
const heard = path.join(os.tmpdir(), `autodev-heard-${process.pid}.log`);
const agent = path.join(os.tmpdir(), `autodev-loud-agent-${process.pid}.js`);
fs.writeFileSync(agent, `
const fs = require('fs');
const HEARD = ${JSON.stringify(heard)};
process.stdout.write('\\x1b[2J\\x1b[H loud-agent ready\\r\\n');
function composer() {
  process.stdout.write('\\r\\n\\u256d' + '\\u2500'.repeat(40) + '\\u256e\\r\\n');
  process.stdout.write('\\u2502 > ' + ' '.repeat(36) + '\\u2502\\r\\n');
  process.stdout.write('\\u2570' + '\\u2500'.repeat(40) + '\\u256f\\r\\n');
  process.stdout.write('  ? for shortcuts\\r\\n');
}
let n = 0, buf = '';
process.stdin.setRawMode && process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  for (const ch of d.toString('utf8')) {
    if (ch === '\\r' || ch === '\\n') {
      const line = buf.replace(/\\x1b\\[20[01]~/g, '').trim();
      buf = '';
      if (!line) continue;
      n += 1;
      fs.appendFileSync(HEARD, line + '\\n');
      process.stdout.write('\\x1b[2J\\x1b[H\\u23fa received #' + n + '\\r\\n');
      let t = 0;
      const iv = setInterval(() => {
        t += 1;
        process.stdout.write('\\u273b Working... (' + t + 's \\u00b7 esc to interrupt)\\r\\n');
        if (t >= 2) { clearInterval(iv); process.stdout.write('\\x1b[2J\\x1b[H\\u23fa done\\r\\n'); composer(); }
      }, 400);
    } else if (ch === '\\x03') process.exit(0);
    else buf += ch;
  }
});
setTimeout(composer, 200);
`);

const store = {
  data: {
    ...DEFAULTS,
    quietMs: 700,
    cooldownMs: 300,
    contextResetCycles: 2,          // reset often, so the race is hit repeatedly
    composerCommand: `node "${path.join(__dirname, 'stub-composer.js')}"`,
    composerTimeoutMs: 15000,
  },
  set() {}, get(k) { return k === undefined ? this.data : this.data[k]; },
};

const mgr = new SessionManager(store);
const sent = [];
mgr.on('inject', (i) => sent.push(i.text.trim()));

const s = mgr.create({
  name: 'delivery',
  cwd: repo,
  command: `node "${agent}"`,
  profileId: 'claude',
  mode: 'goal',
  goal: '지시가 실제로 전달되는지 확인한다',
  prompts: ['fallback'],
  autopilot: true,
});

setTimeout(async () => {
  // Stop injecting and let the last one land before comparing. `inject()`
  // writes the text, waits `submitDelayMs`, then writes Enter, and the agent
  // appends to its log after that — sampling on the deadline itself failed at
  // random on whichever instruction happened to be in flight.
  s.autopilot = false;
  await new Promise((r) => setTimeout(r, 2000));

  const got = fs.existsSync(heard) ? fs.readFileSync(heard, 'utf8').split('\n').filter(Boolean) : [];
  const lost = sent.filter((t) => !got.includes(t));
  const work = sent.filter((t) => !t.includes('GOAL.md'));

  console.log('\n--- result ---');
  console.log('sent:', sent.length, '| heard:', got.length, '| lost:', lost.length);
  for (const l of lost) console.log('  LOST:', l.slice(0, 70));
  console.log('cycles:', s.cycles, '| context resets:', s.contextResets);

  const delivered = lost.length === 0;
  const reset = s.contextResets >= 2;
  // Resets must not crowd out the real work: without the fix the agent only
  // ever saw re-entry notes.
  const didWork = work.length >= 2;
  const ok = delivered && reset && didWork;

  console.log('\nchecks:');
  console.log(`  every instruction reached the agent : ${delivered}`);
  console.log(`  context resets actually happened    : ${reset} (${s.contextResets})`);
  console.log(`  real instructions still got through : ${didWork} (${work.length})`);
  console.log(ok ? '\nPASS: nothing is lost across a context reset' : '\nFAIL');

  mgr.disposeAll();
  for (const f of [heard, agent]) { try { fs.rmSync(f, { force: true }); } catch {} }
  try { fs.rmSync(repo, { recursive: true, force: true }); } catch {}
  process.exit(ok ? 0 : 1);
}, 30000);
