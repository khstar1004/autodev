// Integration test: real PTY + real shell + fake agent, no Electron.
const path = require('path');
const { SessionManager } = require('../src/main/manager');
const { DEFAULTS } = require('../src/main/store');

const fakeStore = {
  data: { ...DEFAULTS, quietMs: 800, cooldownMs: 1000, stuckMs: 15000 },
  set() {},
  get(k) { return k === undefined ? this.data : this.data[k]; },
};

const mgr = new SessionManager(fakeStore);
const injected = [];
const states = [];

mgr.on('inject', (i) => { injected.push(i.text); console.log(`  → inject #${i.injections}: ${i.text}`); });
mgr.on('state', (s) => {
  const last = states[states.length - 1];
  if (!last || last !== s.state) { states.push(s.state); console.log(`  state: ${s.state} (${s.reason})`); }
});
mgr.on('notice', (n) => console.log('  notice:', n.kind));

const s = mgr.create({
  name: 'itest',
  cwd: path.resolve(__dirname, '..'),
  command: `node "${path.join(__dirname, 'fake-agent.js')}"`,
  profileId: 'claude',
  prompts: ['계속 고도화해', '테스트도 돌려'],
  autopilot: true,
});

setTimeout(() => {
  console.log('\n--- result ---');
  console.log('injections:', injected);
  console.log('states seen:', states.join(' -> '));
  const ok = injected.length === 3
    && injected[0] === '계속 고도화해'
    && injected[1] === '테스트도 돌려'
    && injected[2] === '계속 고도화해'
    && s.exited === true;
  console.log('exited:', s.exited, 'code:', s.exitCode);
  console.log(ok ? 'PASS: 3 injections, prompts rotated, stopped when agent exited' : 'FAIL');
  console.log('final screen tail:\n' + s.screenText().split('\n').filter(Boolean).slice(-6).join('\n'));
  mgr.disposeAll();
  process.exit(ok ? 0 : 1);
}, 16000);
