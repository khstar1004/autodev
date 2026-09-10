'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { classify, STATE, parseResumeAt, looksLikeShell } = require('../src/main/detector');
const { getProfile } = require('../src/main/profiles');
const { launchArgs } = require('../src/main/session');

const claude = getProfile('claude');
const composer = ['╭──────────╮', '│ >        │', '╰──────────╯', '  ? for shortcuts'].join('\n');

function at(screen, silentMs, profile = claude) {
  return classify({ screen, silentMs, quietMs: 1500, profile, sawOutput: true });
}

test('composer + silence is idle', () => {
  assert.equal(at(composer, 3000).state, STATE.IDLE);
});

test('a busy marker outranks a visible composer', () => {
  const screen = '✻ Thinking… (12s · esc to interrupt)\n' + composer;
  assert.equal(at(screen, 9000).state, STATE.BUSY);
});

test('silence shorter than quietMs is never idle', () => {
  assert.equal(at(composer, 400).state, STATE.BUSY);
});

test('a modal choice is not idle', () => {
  assert.equal(at('Do you want to proceed?\n❯ 1. Yes\n  2. No', 9000).state, STATE.QUESTION);
});

test('no output yet means booting', () => {
  const r = classify({ screen: '', silentMs: 9000, quietMs: 1500, profile: claude, sawOutput: false });
  assert.equal(r.state, STATE.BOOTING);
});

test('usage limit is detected', () => {
  assert.equal(at('Claude usage limit reached · resets at 5pm', 9000).state, STATE.LIMITED);
});

test('silence alone is enough for a profile with no idle signature', () => {
  assert.equal(at('whatever', 4000, getProfile('generic')).state, STATE.IDLE);
});

test('silent output with no composer is still busy', () => {
  assert.equal(at('⏺ Wrote src/a.ts', 9000).state, STATE.BUSY);
});

// The dangerous case: the agent exited and a bare prompt is on screen. Typing
// there would execute the text as a shell command.
test('a bare shell prompt blocks injection', () => {
  const screen = composer + '\n\nC:\\Users\\me\\repo>';
  assert.equal(at(screen, 9000).state, STATE.SHELL);
});

test('shell detection does not fire on an agent composer', () => {
  assert.equal(looksLikeShell(composer), false);
  assert.equal(looksLikeShell('user@box:~/src$'), true);
  assert.equal(looksLikeShell('PS C:\\repo>'), true);
});

test('resume time parses relative and absolute hints', () => {
  const now = new Date('2026-09-10T10:00:00').getTime();
  assert.equal(parseResumeAt('try again in 42 minutes', now), now + 42 * 60000);
  assert.equal(new Date(parseResumeAt('resets at 5pm', now)).getHours(), 17);
  assert.equal(parseResumeAt('nothing useful here', now), null);
});

test('windows launcher quotes the command for cmd, not for argv', () => {
  const args = launchArgs('C:\\Windows\\System32\\cmd.exe', 'node "C:\\a b\\x.js"');
  if (process.platform === 'win32') {
    assert.equal(typeof args, 'string');
    assert.equal(args, '/d /s /c "node "C:\\a b\\x.js""');
  }
});
