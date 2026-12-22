// Integration test for goal mode: a real PTY running the fake agent, with the
// composer pointed at a stub so the loop is deterministic and costs nothing.
//
// What this proves is the thing a message queue cannot do — the text that gets
// injected is derived from the repository's state at that moment, and changes
// when that state changes.
const path = require('path');
const { SessionManager } = require('../src/main/manager');
const { DEFAULTS } = require('../src/main/store');

const stub = path.join(__dirname, 'stub-composer.js');

const store = {
  data: {
    ...DEFAULTS,
    quietMs: 800,
    cooldownMs: 500,
    composerCommand: `node "${stub}"`,
    composerTimeoutMs: 15000,
  },
  set() {},
  get(k) { return k === undefined ? this.data : this.data[k]; },
};

const mgr = new SessionManager(store);
const injected = [];
mgr.on('inject', (i) => { injected.push(i.text); console.log(`  → ${i.text}`); });
mgr.on('notice', (n) => console.log('  notice:', n.kind));

const s = mgr.create({
  name: 'goal',
  cwd: path.resolve(__dirname, '..'),
  command: `node "${path.join(__dirname, 'fake-agent.js')}"`,
  profileId: 'claude',
  mode: 'goal',
  goal: '테스트를 모두 통과시킨다',
  prompts: ['계속 고도화해'],
  autopilot: true,
});

setTimeout(() => {
  console.log('\n--- result ---');
  console.log('injected:', injected);
  console.log('history recorded:', s.history);
  console.log('mode:', s.mode, '| composerCommand:', store.data.composerCommand);
  console.log('last compose error:', JSON.stringify(s.lastComposeError));

  const composed = injected.filter((t) => t.startsWith('STUB:'));
  const sawGoal = injected.some((t) => t.includes('goal=테스트를 모두 통과시킨다'));
  const sawRepoState = injected.some((t) => /repo=(clean|dirty)/.test(t));
  const grew = injected.length >= 2 && /hist=1/.test(injected[1]);
  // The repository is only half of what the agent leaves behind; the other
  // half is the last thing it said. The fake agent signs off with `done #N`,
  // so seeing that come back through the composer proves the whole path —
  // screen buffer, chrome stripping, prompt — carried the agent's own words.
  const heardAgent = injected.some((t) => /said=.*done #\d/.test(t));
  // Re-read every round, not captured once: each instruction carries the sign
  // off of the turn immediately before it.
  const saidPerRound = injected.map((t) => (/said=(.*)$/.exec(t) || [, ''])[1]);
  const trackedTurns = new Set(saidPerRound).size === saidPerRound.length;

  const ok = composed.length >= 2 && sawGoal && sawRepoState && grew
    && heardAgent && trackedTurns
    && s.history.length === injected.length;

  console.log('\nchecks:');
  console.log(`  composer produced every instruction : ${composed.length === injected.length}`);
  console.log(`  goal reached the composer           : ${sawGoal}`);
  console.log(`  repository state reached it         : ${sawRepoState}`);
  console.log(`  prior instructions were passed on   : ${grew}`);
  console.log(`  the agent's own closing words too   : ${heardAgent}`);
  console.log(`  re-read each round, not cached      : ${trackedTurns} (${saidPerRound.join(' / ')})`);
  console.log(`  history kept in sync                : ${s.history.length === injected.length}`);
  console.log(ok ? '\nPASS: injections are composed from live repo state, not replayed'
                 : '\nFAIL');
  mgr.disposeAll();
  process.exit(ok ? 0 : 1);
}, 17000);
