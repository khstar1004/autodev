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
    launch: {
      base: 'claude',
      resumeArgs: '--continue',
      unattendedArgs: '--dangerously-skip-permissions',
    },
    busy: [
      'esc to interrupt',
      'ctrl\\+b to run in background',
      '\\(esc\\)',
    ],
    question: [
      'Do you want to (proceed|continue|create|make|allow)',
      "Yes, and don't ask again",
      'Would you like to',
      '❯\\s*1\\.\\s',
    ],
    idle: [
      '\\?\\s*for shortcuts',
      '│\\s*>\\s',
      '^\\s*>\\s*$',
      // 2.1.x drops the composer border and draws a bare `❯` instead.
      '^\\s*❯\\s*$',
    ],
    limit: [
      'usage limit reached',
      'Claude usage limit',
      'rate.?limit',
    ],
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    args: [],
    launch: {
      base: 'codex',
      // codex resumes through a subcommand, not a flag, so it replaces the base
      resumeCommand: 'codex resume --last',
      unattendedArgs: '--full-auto',
    },
    busy: [
      'Esc to interrupt',
      '\\bWorking\\b',
      'esc to stop',
    ],
    question: [
      'Allow command\\?',
      'Approve\\?',
      '\\[y/n\\]',
    ],
    idle: [
      'send\\s+⏎',
      '│\\s*>\\s',
      'Ctrl\\+D to exit',
    ],
    limit: [
      'usage limit',
      'rate.?limit',
      'quota exceeded',
    ],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    command: 'gemini',
    args: [],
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
  },
  {
    id: 'aider',
    label: 'Aider',
    command: 'aider',
    args: [],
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

module.exports = { PROFILES, getProfile, guessProfile, resolveProfile, buildCommand };
