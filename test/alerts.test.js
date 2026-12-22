'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { Session } = require('../src/main/session');
const { DEFAULTS } = require('../src/main/store');

/**
 * The two failures an unattended run cannot fix by being left alone longer.
 *
 * Both were detected long before they were announced: a regression showed as a
 * red badge and weakened tests as an orange one, on a status line nobody is
 * reading at 3am. These fix the channel, not the detection — so what they pin
 * down is when a notice fires, when it must not fire again, and that neither
 * one stops the run.
 */

const session = () => {
  const s = new Session({ cwd: process.cwd(), mode: 'goal', goal: '무언가' }, { ...DEFAULTS });
  const notices = [];
  s.on('notice', (n) => notices.push(n));
  return [s, notices];
};

const tampered = (over = {}) => ({
  verify: { ran: true, ok: false, code: 1 },
  tampering: {
    suspicious: true, removedAssertions: 2, addedSkips: 0, deletedTestFiles: [], ...over,
  },
});

// ------------------------------------------------------------- regressions

test('a regression is announced, with the instruction that caused it', () => {
  const [s, notices] = session();
  s.history = ['앞의 지시', '검증을 깨뜨린 지시'];
  s.lastOutcome = 'regressed';
  s._alertOnTrouble({ verify: { ran: true, ok: false, code: 1 } });

  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'regressed');
  assert.equal(notices[0].instruction, '검증을 깨뜨린 지시');
  assert.equal(notices[0].code, 1);
});

// A notification that only says "something broke" leaves the user to match a
// cycle number against a list of shas before they can act on it.
test('it carries the restore point taken before that instruction', () => {
  const [s, notices] = session();
  s.history = ['첫 지시', '검증을 깨뜨린 지시'];
  s.checkpoints = [
    { cycle: 0, sha: 'aaa1111', instruction: '첫 지시', at: 1 },
    { cycle: 1, sha: 'bbb2222', instruction: '검증을 깨뜨린 지시', at: 2 },
  ];
  s.lastOutcome = 'regressed';
  s._alertOnTrouble({ verify: { ran: true, ok: false, code: 1 } });

  assert.equal(notices[0].sha, 'bbb2222');
});

test('with no checkpoint to offer it still announces', () => {
  const [s, notices] = session();
  s.history = ['검증을 깨뜨린 지시'];
  s.lastOutcome = 'regressed';
  s._alertOnTrouble({ verify: { ran: true, ok: false, code: 1 } });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].sha, null);
});

test('every other outcome is silent', () => {
  for (const outcome of ['first', 'progressed', 'stalled', 'fixed', null]) {
    const [s, notices] = session();
    s.history = ['어떤 지시'];
    s.lastOutcome = outcome;
    s._alertOnTrouble({ verify: { ran: true, ok: true, code: 0 } });
    assert.equal(notices.length, 0, `${outcome} should not notify`);
  }
});

// --------------------------------------------------------------- tampering

test('weakened tests are announced the first time they are seen', () => {
  const [s, notices] = session();
  s._alertOnTrouble(tampered());

  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'tampering');
  assert.match(notices[0].detail, /단언 2줄 삭제/);
});

// The one that matters: a deleted assertion is still deleted next cycle, and
// the cycle after that. Notifying on the state would notify all night.
test('the same weakening is not announced again, cycle after cycle', () => {
  const [s, notices] = session();
  s._alertOnTrouble(tampered());
  s._alertOnTrouble(tampered());
  s._alertOnTrouble(tampered());
  assert.equal(notices.length, 1);
});

test('but it is announced again when it gets worse', () => {
  const [s, notices] = session();
  s._alertOnTrouble(tampered());
  s._alertOnTrouble(tampered({ removedAssertions: 2, addedSkips: 1 }));
  assert.equal(notices.length, 2);
  assert.match(notices[1].detail, /skip 1개 추가/);
});

test('a deleted test file is its own signature', () => {
  const [s, notices] = session();
  s._alertOnTrouble(tampered());
  s._alertOnTrouble(tampered({ deletedTestFiles: ['test/a.test.js'] }));
  assert.equal(notices.length, 2);
  assert.match(notices[1].detail, /테스트 파일 1개 삭제/);
});

test('restoring the tests and breaking them again is announced twice', () => {
  const [s, notices] = session();
  s._alertOnTrouble(tampered());
  s._alertOnTrouble({ verify: { ran: true, ok: true, code: 0 } });   // put back
  s._alertOnTrouble(tampered());
  assert.equal(notices.length, 2);
});

test('a clean tree says nothing, with or without a tampering report', () => {
  const [s, notices] = session();
  s._alertOnTrouble({ verify: { ran: true, ok: true, code: 0 } });
  s._alertOnTrouble({ tampering: { suspicious: false, removedAssertions: 0, addedSkips: 0, deletedTestFiles: [] } });
  assert.equal(notices.length, 0);
});

// ------------------------------------------------------------- and no brake

// The next instruction is already forced to undo a regression before anything
// else, and forced to restore the assertions. Parking here would trade a
// recoverable problem for a dead night.
test('neither one stops the run', () => {
  const [s] = session();
  s.history = ['검증을 깨뜨린 지시'];
  s.lastOutcome = 'regressed';
  s._alertOnTrouble(tampered());

  assert.equal(s.paused, false);
  assert.equal(s.autopilot, true);
});
