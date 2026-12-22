'use strict';

const { getProfile } = require('./profiles');

/**
 * States a session can be observed in.
 *  booting  - process started, nothing conclusive on screen yet
 *  busy     - agent is producing output / working
 *  question - agent is blocked on a modal choice
 *  idle     - composer is back, safe to inject
 *  limited  - provider usage limit hit
 */
const STATE = {
  BOOTING: 'booting',
  BUSY: 'busy',
  QUESTION: 'question',
  IDLE: 'idle',
  LIMITED: 'limited',
  SHELL: 'shell',
};

/**
 * Last-line signatures of a bare command prompt.
 *
 * If the agent has exited, whatever is left on screen is a shell — and typing
 * a prompt there would *execute* it. Blocking a real idle screen by mistake
 * only costs a missed injection; letting a shell through runs arbitrary text
 * as a command, so these patterns are deliberately biased toward blocking.
 *
 * They must not match an agent composer line, which trims to `│ >`: the
 * Windows pattern requires a drive-letter path, the POSIX ones require a
 * `user@host` prefix or a path ending in `$`/`#`/`%`.
 */
const SHELL_PROMPT = [
  /^(PS )?[A-Za-z]:\\[^\n]*>$/,
  /^\S+@\S+[^\n]*[$#%]$/,
  /^[~/][^\s\n]*\s*[$#%]$/,
];

function looksLikeShell(screen) {
  const lines = screen.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trimEnd();
    if (!line.trim()) continue;
    return SHELL_PROMPT.some((re) => re.test(line.trim()));
  }
  return false;
}

function compile(list) {
  const out = [];
  for (const src of list || []) {
    try {
      out.push(new RegExp(src, 'im'));
    } catch {
      // A bad user-supplied pattern must never take the whole app down;
      // silently skipping keeps the remaining patterns working.
    }
  }
  return out;
}

function anyMatch(regexes, text) {
  for (const re of regexes) if (re.test(text)) return true;
  return false;
}

/**
 * Parse a "resets at 3pm" / "try again in 42 minutes" hint out of a limit
 * message so a parked session can un-park itself instead of waiting for a
 * human. Returns an epoch-ms timestamp, or null when nothing is parseable.
 *
 * `now` is injected so this is testable and so callers control the clock.
 */
function parseResumeAt(text, now) {
  const inMinutes = /(?:try again|retry|resumes?|resets?)\D{0,20}?(\d+)\s*(second|sec|minute|min|hour|hr)/i.exec(text);
  if (inMinutes) {
    const n = Number(inMinutes[1]);
    const unit = inMinutes[2].toLowerCase();
    const ms = unit.startsWith('sec') ? n * 1000 : unit.startsWith('min') ? n * 60000 : n * 3600000;
    return now + ms;
  }
  const at = /resets? at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
  if (at) {
    let hour = Number(at[1]);
    const minute = at[2] ? Number(at[2]) : 0;
    const mer = at[3] && at[3].toLowerCase();
    if (mer === 'pm' && hour < 12) hour += 12;
    if (mer === 'am' && hour === 12) hour = 0;
    const d = new Date(now);
    d.setHours(hour, minute, 0, 0);
    let t = d.getTime();
    if (t <= now) t += 24 * 3600000; // the stated time is tomorrow
    return t;
  }
  return null;
}

/**
 * Classify the current screen.
 *
 * @param {object} opts
 * @param {string} opts.screen     ANSI-free text of the last N rendered rows
 * @param {number} opts.silentMs   how long the PTY has produced no output
 * @param {number} opts.quietMs    silence required before trusting "idle"
 * @param {object} opts.profile    resolved agent profile
 * @param {boolean} opts.sawOutput whether the session has ever produced output
 * @param {boolean} [opts.ignoreLimit] the limit currently on screen has already
 *                                 been waited out; classify the rest normally
 * @returns {{state: string, reason: string}}
 */
function classify({ screen, silentMs, quietMs, profile, sawOutput, ignoreLimit = false }) {
  const p = typeof profile === 'string' ? getProfile(profile) : profile;
  const busy = compile(p.busy);
  const question = compile(p.question);
  const idle = compile(p.idle);
  const limit = compile(p.limit);

  // A limit message is an event, but it is read off a transcript, where it
  // stays long after the limit is over — and nothing scrolls it away, because
  // the session is parked and its user is asleep.
  //
  // Believed unconditionally it is doubly fatal. The state pins at `limited`,
  // so the run can never inject again; and the moment the wait expires the
  // same sentence re-parks the session, re-parsing "resets at 5pm" at 5pm into
  // a time that has just passed — which rolls to 5pm *tomorrow*. Measured: a
  // limit at 3pm cost the whole night, 250ms after the wait it was meant to
  // serve. The caller says when a wait has been served; see `Session.tick`.
  if (!ignoreLimit && anyMatch(limit, screen)) {
    return { state: STATE.LIMITED, reason: 'usage limit on screen' };
  }

  // Busy wins over everything below: agents often keep the composer box
  // painted while streaming, so an idle pattern can match mid-response.
  if (anyMatch(busy, screen)) return { state: STATE.BUSY, reason: 'busy marker on screen' };

  // A modal claim is only believed when the composer is gone.
  //
  // Text patterns cannot be trusted on their own here: agents quote logs,
  // print file contents and describe their own tooling, so any phrase a
  // dialog uses will eventually show up in ordinary transcript text. Observed
  // in the wild — an agent explaining this very pattern list matched three of
  // them at once and parked autopilot on a perfectly idle screen.
  //
  // A real dialog takes over the input area, so a visible composer is proof
  // that nothing modal is waiting, whatever the words above it say.
  const composerVisible = idle.length > 0 && anyMatch(idle, screen);
  if (anyMatch(question, screen) && !composerVisible) {
    return { state: STATE.QUESTION, reason: 'modal prompt on screen' };
  }

  if (!sawOutput) return { state: STATE.BOOTING, reason: 'no output yet' };

  if (silentMs < quietMs) return { state: STATE.BUSY, reason: 'still emitting output' };

  // Checked after the silence gate so a prompt string scrolling past mid-run
  // cannot flip a working session into "shell".
  if (looksLikeShell(screen)) return { state: STATE.SHELL, reason: 'shell prompt, agent not running' };

  if (idle.length === 0) {
    // No idle signature for this agent: fall back to silence alone, but hold
    // out twice as long since we have no positive confirmation.
    return silentMs >= quietMs * 2
      ? { state: STATE.IDLE, reason: 'silent (no idle signature)' }
      : { state: STATE.BUSY, reason: 'waiting out fallback window' };
  }

  if (anyMatch(idle, screen)) return { state: STATE.IDLE, reason: 'composer visible + silent' };

  return { state: STATE.BUSY, reason: 'silent but composer not visible' };
}

module.exports = { STATE, classify, parseResumeAt, compile, anyMatch, looksLikeShell };
