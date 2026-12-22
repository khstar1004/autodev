// Stopping a run mid-turn.
//
// Switching autopilot off only cancels the *next* injection — the agent keeps
// working on the turn it is already in, and that turn can run for minutes.
// A stop has to reach the agent itself, and the run has to stay stopped
// afterwards: the interrupt puts the agent straight back at its composer,
// which is exactly the screen autopilot injects into.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { SessionManager } = require('../src/main/manager');
const { DEFAULTS } = require('../src/main/store');

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-stop-'));
const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
git('init', '-q');
git('config', 'user.email', 't@example.com');
git('config', 'user.name', 'test');
fs.writeFileSync(path.join(repo, 'a.txt'), 'seed\n');
git('add', '.');
git('commit', '-qm', 'seed');

// An agent with a long turn, which records the interrupt key and every
// instruction it is given.
const seen = path.join(os.tmpdir(), `autodev-stop-seen-${process.pid}.log`);
const agent = path.join(os.tmpdir(), `autodev-stop-agent-${process.pid}.js`);
fs.writeFileSync(agent, `
const fs = require('fs');
const SEEN = ${JSON.stringify(seen)};
process.stdout.write('\\x1b[2J\\x1b[H stop-agent ready\\r\\n');
function composer() {
  process.stdout.write('\\r\\n\\u256d' + '\\u2500'.repeat(40) + '\\u256e\\r\\n');
  process.stdout.write('\\u2502 > ' + ' '.repeat(36) + '\\u2502\\r\\n');
  process.stdout.write('\\u2570' + '\\u2500'.repeat(40) + '\\u256f\\r\\n');
  process.stdout.write('  ? for shortcuts\\r\\n');
}
let buf = '', working = null;
process.stdin.setRawMode && process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  const s = d.toString('utf8');
  if (s === '\\x1b') {                       // the interrupt key, on its own
    fs.appendFileSync(SEEN, 'INTERRUPT\\n');
    if (working) { clearInterval(working); working = null; }
    process.stdout.write('\\x1b[2J\\x1b[H\\u23fa interrupted\\r\\n');
    composer();                             // straight back to the composer
    return;
  }
  for (const ch of s) {
    if (ch === '\\r' || ch === '\\n') {
      const line = buf.replace(/\\x1b\\[20[01]~/g, '').trim();
      buf = '';
      if (!line) continue;
      fs.appendFileSync(SEEN, 'LINE ' + line + '\\n');
      process.stdout.write('\\x1b[2J\\x1b[H\\u23fa received\\r\\n');
      let t = 0;
      working = setInterval(() => {         // a long turn, on purpose
        t += 1;
        process.stdout.write('\\u273b Working... (' + t + 's \\u00b7 esc to interrupt)\\r\\n');
        if (t >= 40) { clearInterval(working); working = null; composer(); }
      }, 400);
    } else if (ch === '\\x03') process.exit(0);
    else buf += ch;
  }
});
setTimeout(composer, 200);
`);

const stub = path.join(__dirname, 'stub-composer.js');

const store = {
  data: {
    ...DEFAULTS,
    quietMs: 700,
    cooldownMs: 300,
    contextResetCycles: 0,
    composerCommand: `node "${stub}"`,
    composerTimeoutMs: 15000,
  },
  set() {}, get(k) { return k === undefined ? this.data : this.data[k]; },
};

const mgr = new SessionManager(store);
const s = mgr.create({
  name: 'stop',
  cwd: repo,
  command: `node "${agent}"`,
  profileId: 'claude',
  mode: 'goal',
  goal: '중단이 실제로 먹히는지 확인한다',
  prompts: ['fallback'],
  autopilot: true,
});

const read = () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').split('\n').filter(Boolean) : []);
const lineCount = (log) => log.filter((l) => l.startsWith('LINE ')).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wait until the agent is genuinely mid-turn — that is what there is to stop. */
async function waitForWork(deadlineMs) {
  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    // The agent's own log, not our optimistic state: `inject()` flips the
    // session to busy the moment it writes the text, a step before the agent
    // has actually been handed anything.
    if (lineCount(read()) >= 1 && s.state === 'busy') return true;
    await sleep(200);
  }
  return false;
}

(async () => {
  const wasWorking = await waitForWork(30000);
  const before = read();
  console.log(`agent mid-turn after ${s.injections} injection(s): ${wasWorking} (state=${s.state})`);

  s.stop();

  // Long enough for the agent to land back on its composer and for several
  // injection windows to pass. Without the stop, autopilot fills every one.
  await sleep(9000);

  const after = read();
  const interrupted = after.includes('INTERRUPT');
  const quiet = lineCount(after) === lineCount(before);

  console.log('\n--- result ---');
  console.log('agent heard :', after.join(' | ') || '(nothing)');
  console.log('state now   :', s.state, '| autopilot:', s.autopilot, '| injections:', s.injections);

  // The other half of it: an injection is text, then Enter a moment later. A
  // stop landing in that gap has to take the Enter with it, or the very
  // instruction the user is calling back gets submitted anyway.
  const beforeRace = lineCount(read());
  s.inject('SHOULD NEVER ARRIVE');
  s.stop();
  await sleep(2000);
  const raceHeld = lineCount(read()) === beforeRace;

  const ok = wasWorking && interrupted && s.autopilot === false && quiet && raceHeld;

  console.log('\nchecks:');
  console.log(`  the agent was actually mid-turn      : ${wasWorking}`);
  console.log(`  the interrupt reached the agent      : ${interrupted}`);
  console.log(`  autopilot went off                   : ${s.autopilot === false}`);
  console.log(`  nothing was injected in the 9s after : ${quiet}`);
  console.log(`  a stop inside the submit gap holds   : ${raceHeld}`);
  console.log(ok ? '\nPASS: stop interrupts the turn and the run stays stopped' : '\nFAIL');

  mgr.disposeAll();
  for (const f of [seen, agent]) { try { fs.rmSync(f, { force: true }); } catch {} }
  try { fs.rmSync(repo, { recursive: true, force: true }); } catch {}
  process.exit(ok ? 0 : 1);
})();
