#!/usr/bin/env node
'use strict';

/**
 * Point the detector at a real agent and report exactly what it sees.
 *
 * Agent TUIs change; a profile that was right last month can be wrong today,
 * and a wrong profile fails quietly — autopilot either stalls forever or
 * interrupts the agent mid-work. This is how you check, against the real
 * thing, without guessing:
 *
 *   node tools/detector-probe.js "claude" claude
 *   node tools/detector-probe.js "codex" codex --seconds 30
 *   node tools/detector-probe.js "claude" claude --turn "ok"
 *
 * Without `--turn` nothing is ever typed into the agent, so it costs nothing.
 * With `--turn` one real prompt is sent, which is the only way to measure the
 * dangerous window: whether the screen ever goes quiet long enough to look
 * finished while the agent is still working.
 */

const path = require('path');
const { Session } = require('../src/main/session');
const { DEFAULTS } = require('../src/main/store');
const { classify } = require('../src/main/detector');
const { getProfile, guessProfile } = require('../src/main/profiles');

function parse(argv) {
  const opts = { seconds: 25, turn: null, cwd: process.cwd() };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seconds') opts.seconds = Number(argv[++i]);
    else if (a === '--turn') opts.turn = argv[++i];
    else if (a === '--cwd') opts.cwd = path.resolve(argv[++i]);
    else rest.push(a);
  }
  opts.command = rest[0];
  opts.profileId = rest[1] || guessProfile(rest[0] || '');
  return opts;
}

const opts = parse(process.argv.slice(2));
if (!opts.command) {
  process.stderr.write('usage: detector-probe "<command>" [profileId] [--turn "<prompt>"] [--seconds N] [--cwd DIR]\n');
  process.exit(1);
}

const cfg = { ...DEFAULTS };
const prof = getProfile(opts.profileId);

/** Every pattern that fires on this screen, with the text that matched it. */
function hits(screen) {
  const out = [];
  for (const kind of ['busy', 'question', 'idle', 'limit']) {
    for (const src of prof[kind] || []) {
      let re;
      try {
        re = new RegExp(src, 'im');
      } catch {
        out.push(`${kind}: /${src}/  ←  INVALID REGEX`);
        continue;
      }
      const m = re.exec(screen);
      if (m) out.push(`${kind}: /${src}/  ←  ${JSON.stringify(m[0].slice(0, 60))}`);
    }
  }
  return out;
}

const session = new Session(
  { name: 'probe', cwd: opts.cwd, command: opts.command, profileId: opts.profileId, prompts: ['x'], autopilot: false },
  cfg,
);

const timeline = [];
let sent = false;
let sentAt = 0;
let turnDone = false;
let longestWorkingSilence = 0;
const risky = [];

console.log(`profile: ${prof.label} (${prof.id})   quietMs: ${cfg.quietMs}`);
console.log(`command: ${opts.command}\n`);

session.start();
const t0 = Date.now();

const timer = setInterval(() => {
  const now = Date.now();
  const silentMs = now - session.lastOutputAt;
  const r = classify({
    screen: session.screenText(),
    silentMs,
    quietMs: cfg.quietMs,
    profile: prof,
    sawOutput: session.sawOutput,
  });

  const last = timeline[timeline.length - 1];
  if (!last || last.state !== r.state || last.reason !== r.reason) {
    const t = ((now - t0) / 1000).toFixed(1).padStart(5);
    console.log(`[${t}s] ${r.state.padEnd(9)} ${r.reason}`);
    for (const line of hits(session.screenText())) console.log(`         ${line}`);
    timeline.push(r);
  }

  if (opts.turn && !sent && r.state === 'idle') {
    sent = true;
    sentAt = now;
    console.log(`\n--- sending one real prompt: ${opts.turn}\n`);
    session.inject(opts.turn);
    return;
  }

  // The window that matters: after the prompt lands, does the screen ever go
  // quiet enough to look finished while the agent is still working?
  if (sent && !turnDone && now - sentAt > 1500) {
    if (r.state === 'idle') {
      turnDone = true;
      console.log(`\n--- turn complete after ${((now - sentAt) / 1000).toFixed(1)}s\n`);
    } else {
      longestWorkingSilence = Math.max(longestWorkingSilence, silentMs);
      if (silentMs >= cfg.quietMs) risky.push({ silentMs, state: r.state, reason: r.reason });
    }
  }
}, 250);

setTimeout(() => {
  clearInterval(timer);
  const screen = session.screenText();

  console.log('\n=== patterns matching the final screen ===');
  const list = hits(screen);
  console.log(list.length ? list.join('\n') : '(none — the profile sees nothing here)');

  if (opts.turn) {
    console.log('\n=== premature-injection risk ===');
    console.log(`longest silence while still working: ${longestWorkingSilence}ms (quietMs ${cfg.quietMs})`);
    console.log(risky.length
      ? `  ${risky.length} tick(s) went quiet past the threshold; held by: ${[...new Set(risky.map((x) => x.reason))].join(', ')}`
      : '  none — nothing looked finished while the agent was working');
    if (!turnDone) console.log('  WARNING: the end of the turn was never detected — the idle pattern is wrong');
  }

  console.log('\n=== final screen ===');
  console.log(screen.split('\n').map((l, i) => `${String(i).padStart(2)}| ${l}`).join('\n'));

  session.dispose();
  process.exit(0);
}, opts.seconds * 1000);
