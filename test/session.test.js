'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { Session } = require('../src/main/session');
const { SessionManager } = require('../src/main/manager');
const { DEFAULTS } = require('../src/main/store');

const cfg = (over = {}) => ({ ...DEFAULTS, ...over });
const make = (opts = {}, over = {}) => new Session({
  cwd: process.cwd(), command: 'x', profileId: 'claude', ...opts,
}, cfg(over));

test('the fallback prompt is peeked, not consumed', () => {
  const s = make({ prompts: ['a', 'b'] });
  assert.equal(s.peekPrompt(), 'a');
  assert.equal(s.peekPrompt(), 'a', 'peeking twice must not advance');
  assert.equal(s.nextPrompt(), 'a');
  assert.equal(s.peekPrompt(), 'b');
});

// The goal also lives in `.autodev/GOAL.md`, which the agent is told to read
// and obey after every context reset. An edit that only moved the field left
// the agent following the old goal — and the old verify command — for the
// rest of the run.
test('editing the goal marks the on-disk copy stale', () => {
  const s = make({ mode: 'goal', goal: 'A', verifyCommand: 'npm test' });
  s.goalWritten = true;

  assert.equal(s.setGoal({ goal: 'A' }), false, 'an identical goal is not a change');
  assert.equal(s.goalWritten, true);

  assert.equal(s.setGoal({ goal: 'B' }), true);
  assert.equal(s.goal, 'B');
  assert.equal(s.goalWritten, false, 'the next round must rewrite GOAL.md');

  s.goalWritten = true;
  assert.equal(s.setGoal({ verifyCommand: 'pytest -q' }), true);
  assert.equal(s.goalWritten, false, 'the verify command is written into GOAL.md too');
});

test('a goal edit from the window routes through the session', () => {
  const store = { data: cfg(), set() {}, get(k) { return k === undefined ? this.data : this.data[k]; } };
  const mgr = new SessionManager(store);
  const s = make({ mode: 'goal', goal: 'A', verifyCommand: 'a' });
  mgr.sessions.set(s.id, s);
  s.goalWritten = true;

  mgr.update(s.id, { goal: 'B', verifyCommand: 'b' });
  assert.equal(s.goal, 'B');
  assert.equal(s.verifyCommand, 'b');
  assert.equal(s.goalWritten, false);
  mgr.disposeAll();
});

// A reset that follows an injection kills the PTY before the deferred Enter
// lands, so the instruction is written into a dead process. It has to replace
// a round instead of trailing one.
test('a context reset is due between rounds, never after an injection', () => {
  const s = make({ mode: 'goal', goal: 'g' }, { contextResetCycles: 3 });

  s.cycles = 0;
  assert.equal(s._resetDue(), false, 'nothing to reset before the first round');

  s.cycles = 3;
  assert.equal(s._resetDue(), true);

  // Once the re-entry note is queued the reset has happened; the fresh agent
  // is still waiting to be told where it is.
  s.pendingInstruction = 'read .autodev/GOAL.md';
  assert.equal(s._resetDue(), false);
  s.pendingInstruction = null;

  s.cycles = 4;
  assert.equal(s._resetDue(), false);
});

test('resets are off in fixed mode and when the interval is zero', () => {
  const fixed = make({ mode: 'fixed' }, { contextResetCycles: 3 });
  fixed.cycles = 3;
  assert.equal(fixed._resetDue(), false);

  const off = make({ mode: 'goal', goal: 'g' }, { contextResetCycles: 0 });
  off.cycles = 9;
  assert.equal(off._resetDue(), false);
});

// A "fresh context" restart that still carries a resume flag silently undoes
// the one thing the reset exists to do. `--continue` is not the only spelling
// a user can have typed.
test('a fresh-context relaunch drops every way of resuming', () => {
  const { stripResume } = require('../src/main/profiles');
  const keep = '--dangerously-skip-permissions';

  assert.equal(stripResume('claude', `claude --continue ${keep}`), `claude ${keep}`);
  assert.equal(stripResume('claude', `claude -c ${keep}`), `claude ${keep}`);
  assert.equal(stripResume('claude', `claude --resume 98b1d648 ${keep}`), `claude ${keep}`);
  assert.equal(stripResume('claude', 'claude --resume=abc --verbose'), 'claude --verbose');
  assert.equal(stripResume('codex', 'codex resume --last --full-auto'), 'codex --full-auto');
  assert.equal(stripResume('codex', 'codex resume abc123 --full-auto'), 'codex --full-auto');
});

test('a fresh-context relaunch keeps the flags the user chose', () => {
  const { stripResume } = require('../src/main/profiles');
  assert.equal(stripResume('claude', 'claude --model opus --verbose'), 'claude --model opus --verbose');
  assert.equal(stripResume('claude', 'claude --dangerously-skip-permissions'),
    'claude --dangerously-skip-permissions');
  assert.equal(stripResume('codex', 'codex --full-auto'), 'codex --full-auto');
});

// Stopping is the one control that has to work while everything else is in
// motion: the agent mid-turn, a composer round out, a re-entry note queued.
test('stop interrupts the agent and takes autopilot down with it', () => {
  const s = make({ mode: 'goal', goal: 'g', prompts: ['p'] });
  const written = [];
  s.pty = { write: (d) => written.push(d) };          // stand-in for the PTY
  s.autopilot = true;
  s.armed = true;
  s.pendingInstruction = 'read .autodev/GOAL.md';

  const seq = s.stopSeq;
  s.stop();

  assert.equal(s.autopilot, false, 'nothing more may be injected');
  assert.equal(s.pendingInstruction, null, 'a queued re-entry note is dropped too');
  assert.deepEqual(written, ['\u001b'], "Claude Code's own interrupt key");
  assert.ok(s.stopSeq > seq);
  assert.equal(s._abandoned(seq), true, 'the round in flight must not inject');
});

test('every profile knows how to interrupt its agent', () => {
  const { PROFILES } = require('../src/main/profiles');
  for (const p of PROFILES) {
    assert.ok(p.interrupt, `${p.id} has no interrupt key`);
    assert.match(p.interrupt, /^[\u0000-\u001f]+$/, `${p.id}: expected a control key`);
  }
});

// An injection is text, then Enter a moment later. A stop inside that gap has
// to take the Enter with it, or the instruction being called back is sent.
test('stop cancels an Enter that has not been written yet', async () => {
  const s = make({ prompts: ['p'] }, { submitDelayMs: 60 });
  const written = [];
  s.pty = { write: (d) => written.push(d) };
  s.autopilot = true;

  s.inject('한 줄');
  s.stop();
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(written.filter((d) => d === '\r').length, 0, 'the Enter must never land');
  assert.ok(written.includes('\u001b'), 'the interrupt still goes out');
});
