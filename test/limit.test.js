'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { classify, STATE } = require('../src/main/detector');
const { getProfile } = require('../src/main/profiles');
const { Session } = require('../src/main/session');
const { DEFAULTS } = require('../src/main/store');

/**
 * Waiting out a usage limit, and then actually carrying on.
 *
 * The message that parks a session is read off a transcript, and nothing
 * scrolls it away — the run is parked and its user is asleep. Believed
 * unconditionally it is fatal twice over: the state pins at `limited`, so the
 * run can never inject again; and the instant the wait expires the same
 * sentence re-parks it, re-parsing a time that has just passed into the same
 * time *tomorrow*. Measured before the fix: a limit at 3pm cost the whole
 * night, 250ms after the wait it was supposed to serve.
 */

const claude = getProfile('claude');
const COMPOSER = ['╭──────────╮', '│ >        │', '╰──────────╯', '  ? for shortcuts'];
const limitScreen = (mins) => [
  `Claude usage limit reached. Try again in ${mins} minutes.`, '', ...COMPOSER,
].join('\n');
const doneScreen = ['⏺ 끝났습니다.', '', ...COMPOSER].join('\n');

// ------------------------------------------------------------- the classifier

test('a limit on screen is a limit', () => {
  const r = classify({ screen: limitScreen(30), silentMs: 9000, quietMs: 1500, profile: claude, sawOutput: true });
  assert.equal(r.state, STATE.LIMITED);
});

test('a limit already waited out classifies as whatever else is on screen', () => {
  const r = classify({
    screen: limitScreen(30), silentMs: 9000, quietMs: 1500, profile: claude, sawOutput: true,
    ignoreLimit: true,
  });
  assert.equal(r.state, STATE.IDLE, 'the composer is right there, and the wait is served');
});

test('ignoring the limit does not ignore anything else', () => {
  const busy = `✻ Thinking… (12s · esc to interrupt)\n${limitScreen(30)}`;
  const r = classify({
    screen: busy, silentMs: 9000, quietMs: 1500, profile: claude, sawOutput: true, ignoreLimit: true,
  });
  assert.equal(r.state, STATE.BUSY);
});

// ---------------------------------------------------------------- the session

/**
 * A session on a scripted screen and a clock the test moves.
 *
 * `now` starts from the real clock because `inject()` stamps itself with
 * `Date.now()`. The stuck watchdog is then still measuring against that real
 * stamp while the test has jumped half an hour forward, so it is turned off
 * here — these tests are about the limit, and in a live session both clocks
 * are the same one.
 */
function scripted(screen) {
  const s = new Session(
    { cwd: process.cwd(), prompts: ['다음'] },
    { ...DEFAULTS, keepCheckpoints: false, cooldownMs: 0, stuckMs: 24 * 3600000 },
  );
  s.pty = { write() {}, kill() {}, resize() {} };
  s.screenText = () => screen();
  s.sawOutput = true;
  s.startedAt = Date.now();
  s.armed = true;
  return s;
}

test('a limit parks the session until the time it names', () => {
  let screen = limitScreen(30);
  const s = scripted(() => screen);
  const now = Date.now();
  s.lastOutputAt = now - 9000;
  s.tick(now);

  assert.equal(s.paused, true);
  assert.equal(s.pausedReason, 'usage limit');
  const waited = s.resumeAt - now;
  assert.ok(waited > 29 * 60000 && waited <= 30 * 60000 + 1000, `parked for ${waited}ms`);
});

// The whole point. Before the fix this injected zero times, ever.
test('once the wait is served the run gets its attempt back', () => {
  let screen = limitScreen(30);
  const s = scripted(() => screen);
  let now = Date.now();
  s.lastOutputAt = now - 9000;
  s.tick(now);
  assert.equal(s.injections, 0);

  now = s.resumeAt + 250;           // the wait expires
  s.lastOutputAt = now - 9000;
  s.tick(now);                      // this tick resumes
  now += 250;
  s.lastOutputAt = now - 9000;
  s.tick(now);                      // and this one would have re-parked

  assert.equal(s.paused, false, 'the same sentence must not park it again');
  assert.equal(s.injections, 1, 'the run is owed one attempt');
});

// And if it really is still limited, the agent says so again — and the next
// park is read off that fresh answer, not off the sentence already served.
test('a limit that is still real parks again, on the new time', () => {
  let screen = limitScreen(30);
  const s = scripted(() => screen);
  let now = Date.now();
  s.lastOutputAt = now - 9000;
  s.tick(now);

  now = s.resumeAt + 250;
  s.lastOutputAt = now - 9000;
  s.tick(now);
  now += 250;
  s.lastOutputAt = now - 9000;
  s.tick(now);                      // injects
  assert.equal(s.injections, 1);

  screen = limitScreen(45);         // the agent answers: still limited
  now += 250;
  s.lastOutputAt = now - 9000;
  s.tick(now);

  assert.equal(s.paused, true);
  assert.equal(s.pausedReason, 'usage limit');
  const waited = s.resumeAt - now;
  assert.ok(waited > 44 * 60000, `parked for ${waited}ms — read from the new message`);
});

test('a limit that has cleared leaves the run going', () => {
  let screen = limitScreen(30);
  const s = scripted(() => screen);
  let now = Date.now();
  s.lastOutputAt = now - 9000;
  s.tick(now);

  screen = doneScreen;              // it cleared while parked
  now = s.resumeAt + 250;
  s.lastOutputAt = now - 9000;
  s.tick(now);
  now += 250;
  s.lastOutputAt = now - 9000;
  s.tick(now);

  assert.equal(s.paused, false);
  assert.equal(s.injections, 1);
});

// Someone at the keyboard changes what the next message means: it is an answer
// to them, and a limit in it is news rather than the sentence already served.
test('typing into the agent makes the next limit believable again', () => {
  const screen = limitScreen(30);
  const s = scripted(() => screen);
  let now = Date.now();
  s.lastOutputAt = now - 9000;
  s.tick(now);

  now = s.resumeAt + 250;
  s.lastOutputAt = now - 9000;
  s.tick(now);
  assert.equal(s.limitServed, true);

  s.write('안녕');
  assert.equal(s.limitServed, false);

  now += 250;
  s.lastOutputAt = now - 9000;
  s.tick(now);
  assert.equal(s.paused, true, 'the limit is believed again');
});
