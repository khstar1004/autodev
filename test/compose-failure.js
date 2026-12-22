// Goal mode when the composer never produces anything usable.
//
// Measured before the guard existed: 73 one-shot composer processes in 20
// seconds, no injection, nothing on screen to explain it. A round that sends
// nothing does not move `lastInjectAt`, so the very next tick started another
// one — an unbounded loop of billed agent calls. The session must pace those
// rounds and then park itself.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SessionManager } = require('../src/main/manager');
const { DEFAULTS } = require('../src/main/store');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-compose-'));
const log = path.join(dir, 'calls.log');
const silent = path.join(dir, 'silent-composer.js');
fs.writeFileSync(silent, [
  `require('fs').appendFileSync(${JSON.stringify(log)}, 'call\\n');`,
  'process.stdin.resume();',
  "process.stdin.on('end', () => process.stdout.write('\\n'));",
].join('\n'));

const store = {
  data: { ...DEFAULTS, quietMs: 800, cooldownMs: 500, composerCommand: `node "${silent}"`, composerTimeoutMs: 8000 },
  set() {},
  get(k) { return k === undefined ? this.data : this.data[k]; },
};

const mgr = new SessionManager(store);
const injected = [];
const notices = [];
mgr.on('inject', (i) => injected.push(i.text));
mgr.on('notice', (n) => notices.push(n.kind));

const s = mgr.create({
  name: 'compose-failure',
  cwd: path.resolve(__dirname, '..'),
  command: `node "${path.join(__dirname, 'fake-agent.js')}"`,
  profileId: 'claude',
  mode: 'goal',
  goal: '무언가를 개선한다',
  prompts: ['fallback'],
  autopilot: true,
});
// The prompt list is user-editable and empty entries are filtered out, so an
// empty safety net is reachable from the UI — and that is what turns a failing
// composer into a loop that injects nothing at all.
mgr.update(s.id, { prompts: [''] });

setTimeout(() => {
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
  console.log('composer processes spawned:', calls);
  console.log('injections:', injected.length);
  console.log('notices:', notices.join(', ') || '(none)');
  console.log('paused:', s.paused, '|', s.pausedReason, '| failures:', s.composeFailures);

  const bounded = calls <= 6;
  const parked = s.paused && s.pausedReason === '다음 지시를 만들지 못했습니다';
  const told = notices.includes('composeFailed');
  const ok = bounded && parked && told && injected.length === 0;

  console.log('\nchecks:');
  console.log(`  retries stayed bounded (<=6 in 15s) : ${bounded}`);
  console.log(`  session parked itself              : ${parked}`);
  console.log(`  the user was told why              : ${told}`);
  console.log(ok ? '\nPASS: a failing composer parks the session instead of spinning'
                 : '\nFAIL');
  mgr.disposeAll();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}, 15000);
