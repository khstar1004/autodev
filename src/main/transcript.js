'use strict';

const { compile, anyMatch } = require('./detector');

/**
 * What the agent said just before it stopped.
 *
 * The loop reads the repository and the project's own checks, which is what
 * makes it a closed loop rather than a message queue. But the repository is
 * only half of what an agent leaves behind. The other half is the last thing
 * it said, and until now nothing read it — so a turn that ended with
 *
 *   "I can't continue: DATABASE_URL isn't set and I have no way to read it."
 *
 * produced exactly the same signals as a turn that ended having done nothing
 * at all: no commits, no changed files, verification unchanged. The composer
 * saw "stalled", changed tactic, and asked for a diagnosis of a problem the
 * agent had already diagnosed out loud. The run then repeats that forever,
 * because the one fact that would end it is on screen and nowhere else.
 *
 * So the closing message is collected too — as a *claim*, clearly separated
 * from the evidence. See composer.js for the framing it is given; nothing here
 * decides anything, it only extracts text.
 *
 * Working on the rendered screen rather than the raw stream is the same choice
 * detector.js makes: TUI agents redraw constantly, and the scrollback is full
 * of half-painted frames. The screen is what a human would have read.
 */

/** Rules, borders and other pure-decoration rows. */
const CHROME_ONLY = /^[\s─-╿\-_=~*·•+|]*$/;

/** The left gutter some agents draw down the side of their own output. */
const GUTTER = /^\s*(?:[│|]\s?|[⏺●○⚬•]\s+)/;

/**
 * Footer hints and empty composers.
 *
 * Kept narrow and short-line-only on purpose: "esc to interrupt" is a footer,
 * but a sentence about pressing escape is prose, and eating prose here would
 * throw away the very message this module exists to keep.
 */
const FOOTER = [
  /^[\s]*[❯›>]\s*$/,
  /^[\s]*[❯›>]\s+(?:Try|Ask|Type|What)\b/i,
  /for shortcuts/i,
  /send\s*⏎/i,
  /to interrupt\b/i,
  /^\s*\?\s+\S/,
  /^\s*(?:esc|ctrl|shift|tab|enter|alt|⌘)\b[^.!?]{0,60}$/i,
  /^\s*[⏵⏴▶▸►]{1,2}\s/,                                        // mode indicators
  /\((?:esc|ctrl|shift|tab|alt|enter|⏎|⌘)[^)]{0,40}\)\s*$/i,   // "(shift+tab to cycle)"
];

/** A line that is an echo of a turn the *user* sent, not agent output. */
const USER_ECHO = /^\s*[❯›>]\s+\S/;

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function isChrome(line, idle, busy) {
  if (!line.trim()) return true;
  if (CHROME_ONLY.test(line)) return true;
  if (anyMatch(idle, line) || anyMatch(busy, line)) return true;
  return FOOTER.some((re) => re.test(line));
}

/**
 * @param {string} screen        rendered, ANSI-free screen text
 * @param {object} opts
 * @param {object} opts.profile  resolved agent profile (for its own patterns)
 * @param {string} [opts.instruction]  what was last injected, so its echo and
 *                                     everything above it can be dropped
 * @param {number} [opts.maxLines]
 * @param {number} [opts.maxChars]
 * @returns {string} '' when nothing readable is left
 */
function agentMessage(screen, { profile = {}, instruction = '', maxLines = 14, maxChars = 1200 } = {}) {
  const idle = compile(profile.idle);
  const busy = compile(profile.busy);

  let lines = String(screen || '').split('\n').map((l) => l.replace(/\s+$/, ''));

  // Drop the composer box and the footer under it. Bounded, so a screen that
  // is somehow all chrome does not silently become "the agent said nothing" —
  // and so an unfamiliar TUI costs a couple of noisy lines at worst.
  let cut = 0;
  while (lines.length && cut < 12 && isChrome(lines[lines.length - 1], idle, busy)) {
    lines.pop();
    cut += 1;
  }

  // Find where this turn began. The instruction AutoDev sent is the exact
  // marker when the agent echoes it; a user-turn sigil is the fallback. Either
  // way, everything above it belongs to an earlier round and is already in the
  // journal.
  const key = norm(instruction).slice(0, 24);
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const n = norm(lines[i].replace(GUTTER, ''));
    if (key && n.includes(key)) { start = i + 1; break; }
    if (start < 0 && USER_ECHO.test(lines[i])) start = i + 1;
  }
  if (start > 0) lines = lines.slice(start);

  lines = lines
    .map((l) => l.replace(GUTTER, '').replace(/\s+$/, ''))
    .filter((l, i, a) => l.trim() || (i > 0 && a[i - 1].trim()));   // collapse blank runs

  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();

  let text = lines.slice(-maxLines).join('\n').trim();
  if (text.length > maxChars) text = `…\n${text.slice(-maxChars)}`;
  return /\w|[ㄱ-힝一-鿿]/.test(text) ? text : '';
}

module.exports = { agentMessage, isChrome, CHROME_ONLY, FOOTER, USER_ECHO };
