'use strict';

/**
 * Agent profiles.
 *
 * Detection works on the *rendered screen* (the last N rows of a headless
 * xterm buffer, ANSI already applied and stripped away), not on the raw PTY
 * byte stream. That matters: TUI agents redraw spinners and progress lines
 * constantly, so raw-stream matching produces garbage. The screen is what a
 * human would see.
 *
 * Every pattern list is an array of regex *sources* so the whole thing stays
 * editable from the settings UI without shipping code.
 *
 *   busy      -> agent is actively working. Never inject.
 *   question  -> agent is blocked on a modal choice (permission, plan
 *                approval, file overwrite). Never inject: typing here would
 *                answer the dialog with prose.
 *   idle      -> composer is back and waiting for input.
 *   limit     -> provider usage/rate limit. Park the session until it clears.
 *
 * `interrupt` is not a pattern but a keystroke: what this agent's TUI listens
 * for to abandon the turn it is in the middle of. Every one of them advertises
 * it on screen while it works ("esc to interrupt"), which is where these come
 * from. Aider and a bare shell have no such key, so they get Ctrl+C.
 *
 * A session counts as idle only when `idle` matches, `busy`/`question` do not,
 * and the PTY has been silent for `quietMs`. A profile with no `idle` patterns
 * falls back to silence alone (see detector.js).
 */
const PROFILES = [
  {
    id: 'claude',
    label: 'Claude Code',
    command: 'claude',
    args: [],
    interrupt: '\u001b',
    launch: {
      base: 'claude',
      resumeArgs: '--continue',
      // Other spellings of the same thing, as regex sources.
      resumeAlias: ['-c', '--resume(?:[= ]\\S+)?'],
      unattendedArgs: '--dangerously-skip-permissions',
    },
    busy: [
      'esc to interrupt',
      'ctrl\\+b to run in background',
      '\\(esc\\)',
    ],
    // Structural only. Prose like "Do you want to proceed?" or "Would you
    // like to…" ends ordinary assistant messages all the time; matching it
    // parks autopilot on a screen where nothing is actually waiting. The
    // selection cursor in front of a numbered option only ever renders inside
    // a real dialog.
    question: [
      '❯\\s*\\d+\\.\\s',
      "Yes, and don't ask again",
      '\\[y/n\\]',
    ],
    idle: [
      '\\?\\s*for shortcuts',
      '│\\s*>\\s',
      '^\\s*>\\s*$',
      // 2.1.x drops the composer border and draws a full-width rule, the `❯`
      // line, and a second rule. Matching the rule *together with* the `❯` is
      // what makes this survive a real screen. A bare-`❯` pattern misses both
      // of the shapes an idle composer actually takes: an empty composer
      // carries a grey `Try "…"` hint, and when the rule fills the row
      // exactly the `❯` wraps onto the end of it instead of onto a line of
      // its own. Measured on a stuck session — neither shape matched, so
      // autopilot never once saw an idle screen and never injected.
      //
      // The rule is also what keeps this off the transcript above: past user
      // turns are echoed with the same `❯` prefix, and only the live composer
      // sits directly under a rule. The lookahead keeps a dialog's selection
      // cursor (`❯ 1. Yes`) from reading as a composer.
      '─{20,}[ \\t]*\\n?[ \\t]*❯(?!\\s*\\d+\\.)',
    ],
    limit: [
      'usage limit reached',
      'Claude usage limit',
      'rate.?limit',
    ],
    // The onboarding gate that opens a folder for the first time. Not a
    // permission request about a piece of work — it asks whether the folder
    // itself is trusted, and `--dangerously-skip-permissions` does not skip it.
    startupGate: [
      'Yes, I trust this folder',
      'Is this a project you created',
    ],
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    args: [],
    interrupt: '\u001b',
    launch: {
      base: 'codex',
      // codex resumes through a subcommand, not a flag, so it replaces the base
      resumeCommand: 'codex resume --last',
      resumeAlias: ['resume(?:[= ]\\S+)?'],
      unattendedArgs: '--full-auto',
    },
    busy: [
      'Esc to interrupt',
      'esc to stop',
    ],
    // Codex draws its selection cursor as `›`, not `❯`. The first screen in an
    // untrusted folder is a numbered trust dialog — measured, not guessed.
    question: [
      '›\\s*\\d+\\.\\s',
      'Do you trust the contents',
      'Press enter to continue',
      'Allow command\\?',
      '\\[y/n\\]',
    ],
    idle: [
      'send\\s+⏎',
      '│\\s*>\\s',
      'Ctrl\\+D to exit',
      // Current Codex CLI draws the focused composer as a single `›` line
      // with this placeholder, followed by its keyboard hint. Keep these
      // markers separate from the busy `esc to interrupt` marker: a screen
      // that still says Working must remain protected from injection.
      '›\\s*Ask Codex to do anything',
      '\\?\\s*for shortcuts',
    ],
    limit: [
      'usage limit',
      'rate.?limit',
      'quota exceeded',
    ],
    startupGate: [
      'Do you trust the contents of this directory',
      'Yes, continue',
    ],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    command: 'gemini',
    args: [],
    interrupt: '\u001b',
    launch: {
      base: 'gemini',
      // no verified non-interactive resume flag; the UI disables the option
      resumeArgs: null,
      unattendedArgs: '--yolo',
    },
    busy: ['esc to cancel', '\\bThinking\\b', 'esc to interrupt'],
    question: ['Apply this change\\?', '\\[y/n\\]', '❯\\s*1\\.\\s'],
    idle: ['Type your message', '│\\s*>\\s'],
    limit: ['quota exceeded', 'rate.?limit', 'usage limit'],
    startupGate: ['Do you trust', 'trust this folder'],
  },
  {
    id: 'aider',
    label: 'Aider',
    command: 'aider',
    args: [],
    interrupt: '\u0003',
    launch: {
      base: 'aider',
      resumeArgs: '--restore-chat-history',
      unattendedArgs: '--yes-always',
    },
    busy: ['\\bThinking\\b', 'Applying edit'],
    question: ['\\(Y\\)es/\\(N\\)o', 'Add .* to the chat\\?'],
    idle: ['^\\s*>\\s*$', 'multi\\. line'],
    limit: ['rate.?limit', 'quota exceeded'],
  },
  {
    id: 'generic',
    label: 'Generic (silence only)',
    command: '',
    args: [],
    interrupt: '\u0003',
    launch: {
      base: '',
      resumeArgs: null,
      unattendedArgs: null,
    },
    busy: [],
    question: [],
    idle: [],
    limit: ['rate.?limit', 'usage limit', 'quota exceeded'],
  },
];

function getProfile(id) {
  return PROFILES.find((p) => p.id === id) || PROFILES[PROFILES.length - 1];
}

/** Guess a profile from the command line the user is launching. */
function guessProfile(command) {
  const c = String(command || '').toLowerCase();
  const hit = PROFILES.find((p) => p.command && c.includes(p.command));
  return hit ? hit.id : 'generic';
}

/**
 * Merge user overrides (from settings) onto a built-in profile. Overrides are
 * stored per profile id as partial pattern lists.
 */
function resolveProfile(id, overrides) {
  const base = getProfile(id);
  const ov = (overrides && overrides[id]) || {};
  return {
    ...base,
    busy: ov.busy || base.busy,
    startupGate: ov.startupGate || base.startupGate || [],
    question: ov.question || base.question,
    idle: ov.idle || base.idle,
    limit: ov.limit || base.limit,
  };
}

/**
 * Compose the shell command for a launch choice made in the UI.
 *
 * Keeping this as data + one function means the window never asks the user to
 * remember `--dangerously-skip-permissions`; it also means the exact command
 * can be shown back to them before anything starts.
 */
function buildCommand(profileId, { resume = false, unattended = false } = {}) {
  const l = getProfile(profileId).launch || {};
  if (!l.base) return '';
  let cmd = resume && l.resumeCommand ? l.resumeCommand : l.base;
  if (resume && !l.resumeCommand && l.resumeArgs) cmd += ` ${l.resumeArgs}`;
  if (unattended && l.unattendedArgs) cmd += ` ${l.unattendedArgs}`;
  return cmd;
}

/**
 * The same command, minus whatever would resume the previous conversation.
 *
 * Used when the harness deliberately restarts an agent with an empty context.
 * Only the resume part is removed: rebuilding the command from the profile
 * instead would throw away every other flag the user chose (a model override,
 * a wrapper script, extra arguments), and silently change what runs.
 */
function stripResume(profileId, command) {
  const l = getProfile(profileId).launch || {};
  let out = String(command || '');

  if (l.resumeCommand && out.startsWith(l.resumeCommand)) {
    out = l.base + out.slice(l.resumeCommand.length);
  }
  if (l.resumeArgs) {
    // `\s` inside a template literal is just `s` — the class has to be escaped.
    out = out.replace(new RegExp(`(^|\\s)${escapeRe(l.resumeArgs)}(?=\\s|$)`), '$1');
  }
  // The canonical spelling is not the only one a user can type. A command
  // launched with `-c` or `--resume <id>` would survive the strip and hand the
  // "fresh context" restart the *old* conversation — the one thing the reset
  // exists to throw away, undone silently.
  for (const src of l.resumeAlias || []) {
    out = out.replace(new RegExp(`(^|\\s)${src}(?=\\s|$)`), '$1');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  PROFILES, getProfile, guessProfile, resolveProfile, buildCommand, stripResume,
};
