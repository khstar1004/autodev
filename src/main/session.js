'use strict';

const path = require('path');
const { EventEmitter } = require('events');
const pty = require('@lydell/node-pty');
const { Terminal } = require('@xterm/headless');
const { STATE, classify, parseResumeAt } = require('./detector');
const { guessProfile, resolveProfile } = require('./profiles');

/**
 * Cap on how many rendered rows the detector reads. The whole visible screen
 * is what a human judges "is it done?" from, so the scan covers the viewport;
 * the cap only guards against a maximised 200-row terminal.
 */
const SCAN_ROWS = 60;
/** Raw PTY bytes kept so a reopened window can replay the terminal. */
const SCROLLBACK_BYTES = 512 * 1024;

let seq = 0;

function defaultShell() {
  if (process.platform === 'win32') {
    return process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
  }
  return process.env.SHELL || '/bin/bash';
}

/**
 * Build the launcher arguments for `command` under `shell`.
 *
 * On Windows node-pty treats a *string* `args` as a verbatim command line and
 * an array as argv it will re-quote itself. Re-quoting breaks `cmd /c`, whose
 * quoting rules are its own, so Windows shells get a hand-built string and
 * POSIX shells get a normal argv array.
 */
function launchArgs(shell, command) {
  const isWin = process.platform === 'win32';
  const base = shell.replace(/\\/g, '/').split('/').pop().toLowerCase();

  if (!command) return isWin ? [] : ['-i'];
  if (!isWin) return ['-lc', command];

  if (base === 'powershell.exe' || base === 'pwsh.exe') {
    // -Command consumes the rest of the line, so no extra quoting is needed.
    return `-NoLogo -NoProfile -Command ${command}`;
  }
  // /s tells cmd to strip exactly the outer quote pair we add here.
  return `/d /s /c "${command}"`;
}

/**
 * One managed terminal running one coding agent.
 *
 * Holds the PTY, a headless mirror of its screen, and the autopilot counters.
 * `tick()` is the whole control loop; everything else is plumbing around it.
 */
class Session extends EventEmitter {
  constructor(opts, cfg) {
    super();
    this.id = opts.id || `s${++seq}-${Date.now().toString(36)}`;
    this.name = opts.name || path.basename(opts.cwd || process.cwd());
    this.cwd = opts.cwd || process.cwd();
    this.command = opts.command || 'claude';
    this.profileId = opts.profileId || guessProfile(this.command);
    this.prompts = opts.prompts && opts.prompts.length ? opts.prompts : ['계속 고도화해'];
    this.promptIndex = 0;
    this.autopilot = opts.autopilot !== false;
    this.remaining = Number.isFinite(opts.remaining) ? opts.remaining : Infinity;

    this.cfg = cfg;                 // live reference to the Store's data
    this.state = STATE.BOOTING;
    this.reason = 'not started';
    this.injections = 0;
    this.lastInjectAt = 0;
    this.startedAt = 0;
    this.lastOutputAt = Date.now();
    this.sawOutput = false;
    this.armed = false;             // must observe non-idle before injecting again
    this.paused = false;            // parked by a question / limit / stuck check
    this.pausedReason = '';
    this.resumeAt = 0;
    this.exited = false;
    this.exitCode = null;

    this.cols = opts.cols || 120;
    this.rows = opts.rows || 32;
    this.scrollback = '';

    this.term = new Terminal({ cols: this.cols, rows: this.rows, allowProposedApi: true });
    this.pty = null;
  }

  get profile() {
    return resolveProfile(this.profileId, this.cfg.overrides);
  }

  /**
   * The agent runs as the PTY's own process, launched through the shell only
   * so PATH shims resolve (`claude` is a `.cmd` on Windows). Running it as a
   * command inside a long-lived interactive shell instead would leave a bare
   * prompt behind when the agent exits — and autopilot would then type its
   * prompts straight into that shell as commands.
   */
  start() {
    if (this.pty) return;
    const shell = this.cfg.shell || defaultShell();
    const isWin = process.platform === 'win32';
    const args = launchArgs(shell, this.command);

    this.exited = false;
    this.exitCode = null;
    this.sawOutput = false;
    this.lastOutputAt = Date.now();
    this.startedAt = Date.now();

    this.pty = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols: this.cols,
      rows: this.rows,
      cwd: this.cwd,
      env: { ...process.env, TERM: 'xterm-256color', AUTODEV_SESSION: this.id },
      useConpty: isWin ? true : undefined,
    });

    this.pty.onData((d) => this._onData(d));
    this.pty.onExit(({ exitCode }) => {
      this.exited = true;
      this.exitCode = exitCode;
      this.autopilot = false;
      this.state = STATE.BOOTING;
      this.reason = `agent exited (${exitCode})`;
      this.emit('notice', { id: this.id, kind: 'exited', exitCode });
      this.emit('state', this.snapshot());
    });

    this.emit('state', this.snapshot());
  }

  /** Relaunch the agent in the same session, keeping counters and prompts. */
  restart() {
    if (this.pty) {
      try {
        this.pty.kill();
      } catch {
        // Already gone.
      }
      this.pty = null;
    }
    this.term.reset();
    this.scrollback = '';
    this.armed = false;
    this.paused = false;
    this.pausedReason = '';
    this.start();
  }

  _onData(d) {
    this.lastOutputAt = Date.now();
    this.sawOutput = true;
    this.term.write(d);
    this.scrollback += d;
    if (this.scrollback.length > SCROLLBACK_BYTES) {
      this.scrollback = this.scrollback.slice(-SCROLLBACK_BYTES);
    }
    this.emit('data', d);
  }

  /**
   * Plain text of the visible screen.
   *
   * Reads the viewport from `baseY` (not the last N rows of it) because a
   * short session leaves the bottom of the screen blank — an agent that has
   * only printed a few lines still has its composer near the top.
   */
  screenText() {
    const buf = this.term.buffer.active;
    const end = buf.baseY + this.term.rows;
    const start = Math.max(buf.baseY, end - SCAN_ROWS);
    const lines = [];
    for (let y = start; y < end; y++) {
      const line = buf.getLine(y);
      lines.push(line ? line.translateToString(true) : '');
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join('\n');
  }

  resize(cols, rows) {
    if (!cols || !rows) return;
    this.cols = cols;
    this.rows = rows;
    this.term.resize(cols, rows);
    try {
      if (this.pty) this.pty.resize(cols, rows);
    } catch {
      // A resize racing with process exit throws; the session is going away
      // anyway so there is nothing useful to do here.
    }
  }

  /** Raw keystrokes from the UI terminal. */
  write(data) {
    if (this.pty) this.pty.write(data);
  }

  /**
   * Type `text` into the agent and submit it.
   *
   * Bracketed paste keeps TUIs from interpreting individual characters (a
   * leading `/` opening a command menu, newlines submitting early), and the
   * delay before Enter lets the composer settle after the paste.
   */
  inject(text) {
    if (!this.pty) return false;
    const body = this.cfg.bracketedPaste ? `\x1b[200~${text}\x1b[201~` : text;
    this.pty.write(body);
    setTimeout(() => {
      if (this.pty) this.pty.write('\r');
    }, this.cfg.submitDelayMs);

    this.injections += 1;
    this.lastInjectAt = Date.now();
    this.armed = false;
    this.state = STATE.BUSY;
    this.reason = 'just injected';
    if (Number.isFinite(this.remaining)) {
      this.remaining -= 1;
      if (this.remaining === 0) this.emit('notice', { id: this.id, kind: 'finished' });
    }
    this.emit('inject', { id: this.id, text, injections: this.injections });
    this.emit('state', this.snapshot());
    return true;
  }

  nextPrompt() {
    if (!this.prompts.length) return '';
    const p = this.prompts[this.promptIndex % this.prompts.length];
    this.promptIndex += 1;
    return p;
  }

  pause(reason) {
    this.paused = true;
    this.pausedReason = reason;
    this.emit('state', this.snapshot());
  }

  resume() {
    this.paused = false;
    this.pausedReason = '';
    this.resumeAt = 0;
    this.armed = true;
    this.emit('state', this.snapshot());
  }

  /**
   * One scheduler tick. Called from a single global ticker so N sessions cost
   * one timer, not N.
   */
  tick(now) {
    if (!this.pty || this.exited) return;

    const silentMs = now - this.lastOutputAt;
    const { state, reason } = classify({
      screen: this.screenText(),
      silentMs,
      quietMs: this.cfg.quietMs,
      profile: this.profile,
      sawOutput: this.sawOutput,
    });

    const prev = this.state;
    this.state = state;
    this.reason = reason;

    if (state !== STATE.IDLE) this.armed = true;

    if (state === STATE.LIMITED && !this.paused) {
      const at = parseResumeAt(this.screenText(), now);
      this.resumeAt = at || now + 15 * 60000;
      this.pause('usage limit');
      this.emit('notice', { id: this.id, kind: 'limit', resumeAt: this.resumeAt });
    }

    if (this.paused && this.resumeAt && now >= this.resumeAt) this.resume();

    if (state === STATE.QUESTION) {
      const policy = this.cfg.onQuestion;
      if (policy === 'auto-yes' && now - this.lastInjectAt > this.cfg.cooldownMs) {
        this.lastInjectAt = now;
        this.pty.write('\r');
      } else if (policy === 'pause' && !this.paused) {
        this.pause('waiting on a prompt');
        this.emit('notice', { id: this.id, kind: 'question' });
      }
    } else if (this.paused && this.pausedReason === 'waiting on a prompt') {
      this.resume();
    }

    // An injection that produced no reaction means the text probably went
    // nowhere (agent exited, composer not focused). Stop rather than spam.
    if (!this.armed && state === STATE.IDLE && now - this.lastInjectAt > this.cfg.stuckMs) {
      this.pause('injection had no effect');
      this.emit('notice', { id: this.id, kind: 'stuck' });
    }

    const canInject =
      this.cfg.master &&
      this.autopilot &&
      !this.paused &&
      this.armed &&
      this.remaining > 0 &&
      state === STATE.IDLE &&
      now - this.lastInjectAt >= this.cfg.cooldownMs;

    if (canInject) {
      const text = this.nextPrompt();
      if (text) this.inject(text);
    } else if (state !== prev) {
      this.emit('state', this.snapshot());
    }
  }

  snapshot() {
    return {
      id: this.id,
      name: this.name,
      cwd: this.cwd,
      command: this.command,
      profileId: this.profileId,
      prompts: this.prompts,
      autopilot: this.autopilot,
      remaining: this.remaining === Infinity ? null : this.remaining,
      state: this.state,
      reason: this.reason,
      injections: this.injections,
      startedAt: this.startedAt,
      lastInjectAt: this.lastInjectAt,
      paused: this.paused,
      pausedReason: this.pausedReason,
      resumeAt: this.resumeAt,
      exited: this.exited,
      exitCode: this.exitCode,
    };
  }

  dispose() {
    try {
      if (this.pty) this.pty.kill();
    } catch {
      // Already dead; nothing to clean up.
    }
    this.pty = null;
    this.term.dispose();
    this.removeAllListeners();
  }
}

module.exports = { Session, defaultShell, launchArgs, STATE };
