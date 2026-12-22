'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { Session } = require('../src/main/session');
const { buildPrompt } = require('../src/main/composer');
const { DEFAULTS } = require('../src/main/store');

const cfg = (over = {}) => ({ ...DEFAULTS, ...over });

/** A session with no PTY: enough to exercise the accounting, nothing else. */
const session = (over = {}, conf = {}) => new Session(
  { cwd: process.cwd(), mode: 'goal', goal: '무언가', ...over },
  cfg(conf),
);

// ----------------------------------------------------------- the ceiling

test('no ceiling by default, whatever has been spent', () => {
  const s = session();
  assert.equal(s.cfg.composerBudgetUsd, 0);
  s.composerCostUsd = 999;
  assert.equal(s._overBudget(), false);
});

test('the ceiling holds until it is reached, then stops holding', () => {
  const s = session({}, { composerBudgetUsd: 5 });
  s.composerCostUsd = 4.99;
  assert.equal(s._overBudget(), false);
  s.composerCostUsd = 5;
  assert.equal(s._overBudget(), true);
});

// Only `claude -p --output-format json` reports what it charged. A composer
// that says nothing leaves the total at zero — and a ceiling over a total that
// never moves must not fire, or every custom composer would park on round one.
test('a composer that reports no cost is never capped', () => {
  const s = session({}, { composerBudgetUsd: 2, composerCommand: 'node my-own-thing.js' });
  s.composerCalls = 40;
  assert.equal(s.composerCostUsd, 0);
  assert.equal(s._overBudget(), false);
});

test('a spent run parks itself, tells the user, and does not come back', async () => {
  const s = session({}, { composerBudgetUsd: 1 });
  s.composerCostUsd = 1.2;
  const notices = [];
  s.on('notice', (n) => notices.push(n));

  await s._composeAndInject();

  assert.equal(s.paused, true);
  assert.equal(s.autopilot, false, 'autopilot has to go down too, or resume() restarts the spending');
  assert.match(s.pausedReason, /예산/);
  assert.equal(s.composerCalls, 0, 'it must stop before paying for one more call');

  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'budget');
  assert.equal(notices[0].budgetUsd, 1);
  assert.equal(notices[0].spentUsd, 1.2);
});

test('the ceiling travels to the window so the total can be read against it', () => {
  assert.equal(session({}, { composerBudgetUsd: 5 }).snapshot().composerBudgetUsd, 5);
  assert.equal(session().snapshot().composerBudgetUsd, 0);
});

// ------------------------------------------------------ an exhausted plan

const signals = {
  isRepo: true, branch: 'main', dirtyFiles: 0, commits: [], changed: [],
  verify: { ran: true, ok: true, code: 0, command: 'npm test', output: '' },
};
const prompt = (over = {}) => buildPrompt({
  goal: '프로덕션 수준으로', signals, history: [], stalledRounds: 0, language: 'Korean', ...over,
});

test('with steps left, the composer is aimed at the next one', () => {
  const p = prompt({ plan: '3/7 — 다음: 경계값 테스트를 추가한다' });
  assert.match(p, /Work on the next unchecked step/);
  assert.doesNotMatch(p, /Every step in the plan is ticked/);
});

// The moment a plan-driven run is most likely to drift: no step left to aim
// at, and the goal still open.
test('with every box ticked, it is not told to work on a step that does not exist', () => {
  const p = prompt({ plan: '7/7 — 모든 단계 완료', planExhausted: true });
  assert.doesNotMatch(p, /Work on the next unchecked step/);
  assert.match(p, /Every step in the plan is ticked/);
  assert.match(p, /add that one step/);
});

test('with no plan at all, neither rule appears', () => {
  const p = prompt();
  assert.doesNotMatch(p, /Work on the next unchecked step/);
  assert.doesNotMatch(p, /Every step in the plan is ticked/);
});
