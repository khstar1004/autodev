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

// Measured against real Claude Code: the agent described this app's own
// pattern list back to itself, and the words matched while nothing at all was
// waiting. A visible composer is the proof that no dialog is open.
test('dialog wording inside transcript text does not fake a modal', () => {
  const transcript = [
    '⏺ tightened the patterns to structural ones ([y/n],',
    "  Yes, and don't ask again) so prose stops parking autopilot.",
    '',
    composer,
  ].join('\n');
  assert.equal(at(transcript, 9000).state, STATE.IDLE);
});

test('a real dialog still wins, because it replaces the composer', () => {
  assert.equal(
    at("Do you want to proceed?\n❯ 1. Yes\n  2. No, and tell Claude what to do", 9000).state,
    STATE.QUESTION,
  );
});

// Claude Code 2.1.x, captured from live sessions. The composer is a full-width
// rule, the `❯` line, and a second rule — and the `❯` line is almost never the
// bare `❯` the old pattern insisted on.
const RULE = '─'.repeat(110);

test('2.x composer showing its placeholder hint is idle', () => {
  const screen = [
    '✻ Crunched for 6s',
    '',
    RULE,
    '❯ Try "how do I log an error?"',
    RULE,
    '  ⏵⏵ auto mode on (shift+tab to cycle)',
  ].join('\n');
  assert.equal(at(screen, 9000).state, STATE.IDLE);
});

// What a stuck session actually looked like: the rule filled the row exactly,
// so `❯` wrapped onto the end of it and the placeholder onto the next line.
// Nothing matched, autopilot sat at "작업 중" for minutes and never injected.
test('2.x composer wrapped onto the end of its rule is still idle', () => {
  const screen = [
    ' ⚠ 1 MCP server needs authentication · run /mcp',
    '',
    RULE + '❯ ',
    'Tr',
    RULE,
    '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents',
  ].join('\n');
  assert.equal(at(screen, 9000).state, STATE.IDLE);
});

// 2.x echoes past user turns with the same `❯` prefix, so the marker alone
// says nothing. Only the one sitting under a rule is the live composer.
test('an echoed user turn is not a composer', () => {
  const screen = [
    '❯ Run this bash command for me, nothing else: python -c "print(1)"',
    '',
    '  Ran 1 shell command',
    '',
    '● Output: 1',
  ].join('\n');
  const r = at(screen, 9000);
  assert.equal(r.state, STATE.BUSY);
  assert.equal(r.reason, 'silent but composer not visible');
});

test('a selection cursor under a rule is a dialog, not a composer', () => {
  const screen = [RULE, '❯ 1. Yes', '  2. No', RULE].join('\n');
  assert.equal(at(screen, 9000).state, STATE.QUESTION);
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

// Measured against real Codex CLI: its trust dialog explains the risk with the
// sentence "Working with untrusted contents…", which the old busy pattern
// matched — reporting "작업 중" for a screen that was blocking on a human.
test('codex trust dialog reads as a question, not as busy', () => {
  const screen = [
    '  Do you trust the contents of this directory? Working with untrusted contents comes with',
    '  higher risk of prompt injection.',
    '',
    '› 1. Yes, continue',
    '  2. No, quit',
    '',
    '  Press enter to continue',
  ].join('\n');
  assert.equal(at(screen, 9000, getProfile('codex')).state, STATE.QUESTION);
});

test('current Codex composer with its placeholder is idle', () => {
  const screen = [
    'May the source be with you.',
    '',
    '› Ask Codex to do anything',
    '? for shortcuts',
  ].join('\n');
  assert.equal(at(screen, 9000, getProfile('codex')).state, STATE.IDLE);
});

test('Codex stays busy while its Working marker is visible', () => {
  const screen = [
    'Working (4m 21s · esc to interrupt) · Running hooks',
    '',
    '› Ask Codex to do anything',
    '? for shortcuts',
  ].join('\n');
  assert.equal(at(screen, 9000, getProfile('codex')).state, STATE.BUSY);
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
