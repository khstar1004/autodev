'use strict';

const path = require('path');
const { EventEmitter } = require('events');
const pty = require('@lydell/node-pty');
const { Terminal } = require('@xterm/headless');
const { STATE, classify, parseResumeAt, compile, anyMatch } = require('./detector');
const { guessProfile, resolveProfile } = require('./profiles');
const { collect, fingerprint, verifyKey, headRef, describe: describeSignals } = require('./signals');
const { compose } = require('./composer');
const { agentMessage } = require('./transcript');
const { stripResume } = require('./profiles');
const { describeTampering } = require('./tamper');
const ledger = require('./ledger');
const plan = require('./plan');
const checkpoint = require('./checkpoint');
const { withCommandPath } = require('./command-paths');

/**
 * Cap on how many rendered rows the detector reads. The whole visible screen
 * is what a human judges "is it done?" from, so the scan covers the viewport;
 * the cap only guards against a maximised 200-row terminal.
 */
const SCAN_ROWS = 60;
/** Composer rounds that may end without an instruction before parking. */
const MAX_COMPOSE_FAILURES = 3;
/**
 * Instructions this run remembers giving.
 *
 * The composer is told never to repeat an instruction it has already given,
 * and the list it checks against is this one — so the cap is not bookkeeping,
 * it is how long that rule survives. At twelve it expired on cycle thirteen,
 * silently, in exactly the overnight runs this tool exists for: the loop is
 * then free to re-issue cycle 3's instruction on cycle 30 and call it new.
 *
 * Two hundred is past any real run, and bounds the memory at a few hundred KB.
 * Older entries are shortened rather than dropped when the list is handed to
 * the composer (see composer.js) — recognising "I have asked this" needs the
 * opening clause, not the whole sentence.
 */
const MAX_HISTORY = 200;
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

    // How long to wait after the agent finishes before saying the next thing.
    // Null means "use the global default". This is a *floor*, not a schedule:
    // the loop is still driven by the agent going idle, so a turn that takes
    // ten minutes is followed by this gap, not interrupted by it.
    this.intervalMs = Number.isFinite(opts.intervalMs) ? opts.intervalMs : null;

    // 'fixed' replays `prompts`. 'goal' asks a one-shot agent to write each
    // next instruction from the goal and what the repository actually did —
    // the difference between a message queue and a feedback loop.
    this.mode = opts.mode === 'goal' ? 'goal' : 'fixed';
    this.goal = opts.goal || '';
    this.verifyCommand = opts.verifyCommand || '';
    this.baseRef = null;
    this.composing = false;
    this.lastComposeError = '';
    this.lastComposeAt = 0;     // paces retries after a round that sent nothing
    this.composeFailures = 0;
    this.stalledRounds = 0;
    this.lastFingerprint = null;
    this.verifyRepeats = 0;     // same verification failure, round after round
    this.lastVerifyKey = '';
    this.history = [];          // instructions actually sent, oldest first
    this.cycles = 0;            // goal-mode rounds completed
    this.contextResets = 0;
    this.pendingInstruction = null;  // forced next instruction (re-entry)
    this.stopSeq = 0;                // bumped by stop(), abandons the round in flight
    this._submitTimer = null;        // the Enter that is still a moment away
    this.lastOutcome = null;
    this.tamperSig = '';         // what the tree was last reported weakened by
    this.goalWritten = false;
    this.composerCalls = 0;      // one-shot agent invocations made for this run
    this.composerCostUsd = 0;    // what they cost, when the agent reports it
    this.verifyRuns = 0;
    this.verifySkipped = 0;
    this.checkpoints = [];       // { cycle, sha, instruction } — newest last
    this.generation = 0;       // guards against a killed PTY's late events
    this.everIdle = false;     // has the agent ever been ready for input?
    // The limit message on screen has already been waited out. Cleared the
    // moment anything is typed into the agent, so the next one is believed.
    this.limitServed = false;
    this.idleScreen = '';      // the screen as the agent finished, for its own words
    this.startupGateAnswered = false;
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
    this.warnedStalled = false;

    this.cols = opts.cols || 120;
    this.rows = opts.rows || 32;
    this.scrollback = '';

    this.term = new Terminal({ cols: this.cols, rows: this.rows, allowProposedApi: true });
    this.pty = null;
  }

  /** The gap this session actually waits, falling back to the global setting. */
  get effectiveInterval() {
    return this.intervalMs == null ? this.cfg.cooldownMs : this.intervalMs;
  }

  /** When the next injection becomes eligible, for the countdown in the UI. */
  get nextInjectAt() {
    const since = Math.max(this.lastInjectAt, this.lastComposeAt);
    return since ? since + this.effectiveInterval : 0;
  }

  /**
   * This session's own folder under `.autodev/`.
   *
   * Two sessions in one repository would otherwise share GOAL.md and append to
   * the same journal, and a context reset would point both agents at the other
   * one's history.
   */
  get ledgerSub() {
    return ledger.slug(this.name);
  }

  /** Same folder, expressed relative to the repo, for the plan helpers. */
  get ledgerPath() {
    return `${ledger.DIR}/${this.ledgerSub}`;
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
    // Baseline for "commits made this run"; harmless if this is not a repo.
    headRef(this.cwd).then((ref) => { this.baseRef = this.baseRef || ref; });

    this.pty = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols: this.cols,
      rows: this.rows,
      cwd: this.cwd,
      env: withCommandPath({ ...process.env, TERM: 'xterm-256color', AUTODEV_SESSION: this.id }),
      useConpty: isWin ? true : undefined,
    });

    // Every relaunch bumps the generation. Killing a PTY fires its `onExit`
    // *after* the replacement is already running, and without this the stale
    // event marks the fresh session as exited and switches autopilot off —
    // which killed the run on every context reset.
    const gen = ++this.generation;

    this.pty.onData((d) => { if (gen === this.generation) this._onData(d); });
    this.pty.onExit(({ exitCode }) => {
      if (gen !== this.generation) return;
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
    this._cancelPendingSubmit();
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
    this.idleScreen = '';
    this.limitServed = false;
    this.armed = false;
    this.paused = false;
    this.pausedReason = '';
    this.resumeAt = 0;
    // Relaunching is the user saying "try again". A session parked because the
    // composer kept failing would otherwise re-park on its first round.
    this.composeFailures = 0;
    this.start();
  }

  _onData(d) {
    this.lastOutputAt = Date.now();
    this.sawOutput = true;
    this.warnedStalled = false;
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
    // Someone is at the keyboard: whatever the agent says next is an answer to
    // them, and a limit in it is news.
    this.limitServed = false;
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
    this._checkpoint(text);
    const body = this.cfg.bracketedPaste ? `\x1b[200~${text}\x1b[201~` : text;
    // The Enter belongs to *this* PTY. `this.pty` is a different process after
    // a restart, and the old timer would then press Enter inside a freshly
    // booted agent that never received the text — submitting whatever the user
    // happens to have typed there.
    const pty = this.pty;
    this.pty.write(body);
    this._cancelPendingSubmit();
    this._submitTimer = setTimeout(() => {
      this._submitTimer = null;
      if (this.pty === pty) pty.write('\r');
    }, this.cfg.submitDelayMs);

    this.injections += 1;
    this.lastInjectAt = Date.now();
    this.limitServed = false;
    this.history.push(text);
    if (this.history.length > MAX_HISTORY) this.history.shift();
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

  /**
   * Stop the run now, mid-turn.
   *
   * Switching autopilot off only cancels the *next* injection; the agent keeps
   * working on the turn it is already in, and that can be many minutes of
   * edits you have decided you do not want. Stopping has to reach the agent
   * itself, so this sends the key its own footer advertises ("esc to
   * interrupt") and takes autopilot down with it.
   *
   * Nothing is killed and nothing is rolled back: the agent stays alive at its
   * composer, so the terminal is still there to read, correct, or continue by
   * hand.
   */
  stop() {
    this.autopilot = false;
    // A composer round can be seconds from returning with an instruction, and
    // a queued re-entry note would be sent the moment the agent goes idle.
    // Both have to be abandoned, or "stop" would be followed by one more
    // injection.
    this.stopSeq += 1;
    this.pendingInstruction = null;

    // An injection is text, then Enter a moment later. Stopping inside that
    // gap has to take the Enter with it, or the instruction the user is trying
    // to call back gets submitted anyway. The text itself is already in the
    // agent's input box; the interrupt key clears it.
    this._cancelPendingSubmit();

    const key = this.profile.interrupt;
    if (this.pty && key) this.pty.write(key);

    this.armed = false;
    this.emit('state', this.snapshot());
    return true;
  }

  /** Drop an Enter that has not been written yet. */
  _cancelPendingSubmit() {
    if (this._submitTimer) {
      clearTimeout(this._submitTimer);
      this._submitTimer = null;
    }
  }

  /**
   * Has the round that started at `seq` been overtaken?
   *
   * Anything awaited inside a round — the repository scan, the project's own
   * checks, the one-shot composer — can outlive a stop by a long way.
   */
  _abandoned(seq) {
    return seq !== this.stopSeq || !this.autopilot || this.exited || !this.pty;
  }

  nextPrompt() {
    if (!this.prompts.length) return '';
    const p = this.prompts[this.promptIndex % this.prompts.length];
    this.promptIndex += 1;
    return p;
  }

  /**
   * Change what the run is aiming at, mid-flight.
   *
   * The goal is not only a field: `.autodev/GOAL.md` holds the copy the agent
   * is told to read and obey after every context reset. An edit that moved
   * only the in-memory value left the agent following the old goal — and the
   * old verification command — for the rest of the run. Clearing the flag
   * makes the next round rewrite the file.
   */
  setGoal({ goal, verifyCommand }) {
    let changed = false;
    if (goal !== undefined && goal !== this.goal) {
      this.goal = goal;
      changed = true;
    }
    if (verifyCommand !== undefined && verifyCommand !== this.verifyCommand) {
      this.verifyCommand = verifyCommand;
      changed = true;
    }
    if (changed) this.goalWritten = false;
    return changed;
  }

  /** The prompt `nextPrompt()` would return, without consuming it. */
  peekPrompt() {
    if (!this.prompts.length) return '';
    return this.prompts[this.promptIndex % this.prompts.length];
  }

  pause(reason) {
    this.paused = true;
    this.pausedReason = reason;
    this.emit('state', this.snapshot());
  }

  resume() {
    // The words that parked this session are still on screen and will not
    // scroll away on their own. Having served the wait, the run is owed one
    // attempt — if it is genuinely still limited, the agent says so again and
    // the next park is parsed from that fresh answer.
    if (this.pausedReason === 'usage limit') this.limitServed = true;
    this.paused = false;
    this.pausedReason = '';
    this.resumeAt = 0;
    this.armed = true;
    this.composeFailures = 0;
    this.emit('state', this.snapshot());
  }

  /**
   * One scheduler tick. Called from a single global ticker so N sessions cost
   * one timer, not N.
   */
  tick(now) {
    if (!this.pty || this.exited) return;

    const silentMs = now - this.lastOutputAt;
    const screen = this.screenText();
    const { state, reason } = classify({
      screen,
      silentMs,
      quietMs: this.cfg.quietMs,
      profile: this.profile,
      sawOutput: this.sawOutput,
      // A wait that has been served must not be served again by the same
      // sentence still sitting in the transcript.
      ignoreLimit: this.limitServed,
    });

    const prev = this.state;
    const prevReason = this.reason;
    this.state = state;
    this.reason = reason;

    if (state !== STATE.IDLE) this.armed = true;
    else {
      this.everIdle = true;
      // Kept as the agent left it. Once the next instruction is typed in, the
      // screen is no longer a record of the turn that just ended.
      this.idleScreen = screen;
    }

    if (state === STATE.LIMITED && !this.paused) {
      const at = parseResumeAt(screen, now);
      this.resumeAt = at || now + 15 * 60000;
      this.pause('usage limit');
      this.emit('notice', { id: this.id, kind: 'limit', resumeAt: this.resumeAt });
    }

    if (this.paused && this.resumeAt && now >= this.resumeAt) this.resume();

    if (state === STATE.QUESTION && this._acceptedStartupGate(screen, now)) {
      // Handled: the folder-trust gate is answered, nothing else applies yet.
    } else if (state === STATE.QUESTION) {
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

    // A session that never reaches idle never trips the post-injection stuck
    // check, so a stall would otherwise be silent forever. This is the case a
    // contaminated `busy` pattern produces: the agent finished long ago, but
    // its own transcript keeps a busy marker on screen.
    if (!this.paused && !this.warnedStalled && state !== STATE.IDLE
        && silentMs > this.cfg.stallMs) {
      this.warnedStalled = true;
      this.emit('notice', { id: this.id, kind: 'stalled', silentMs });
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
      // A goal-mode round that ended without sending anything never moves
      // `lastInjectAt`, so the cooldown has to see it too — otherwise a
      // composer that keeps failing is re-run on every single tick.
      now - Math.max(this.lastInjectAt, this.lastComposeAt) >= this.effectiveInterval;

    if (canInject) {
      // Goal mode derives the next instruction from what the repository just
      // did, which takes seconds; `_composeAndInject` injects when it returns.
      if (this.mode === 'goal') this._composeAndInject();
      else {
        const text = this.nextPrompt();
        if (text) this.inject(text);
      }
    } else if (state !== prev || reason !== prevReason) {
      // The reason has to travel too, not just the state. A session that goes
      // busy for one reason and then stays busy for a different one would
      // otherwise leave the window showing the first reason forever — and the
      // reason is the only answer the window has to "why is it not injecting?".
      this.emit('state', this.snapshot());
    }
  }

  /**
   * Look at the repository, then ask a one-shot agent what to say next.
   *
   * Runs off the tick loop: collecting signals and composing takes seconds,
   * and `composing` keeps the next tick from starting a second one. Every
   * failure path falls through to the plain prompt, so a broken or missing
   * composer degrades to the fixed behaviour instead of stopping the run.
   */
  async _composeAndInject() {
    if (this.composing) return;
    const seq = this.stopSeq;

    // Out of money before anything else happens, including a context reset:
    // every path below this line can call a paid model.
    if (this._overBudget()) {
      this.autopilot = false;
      this.pause('지시 작성 예산 소진');
      this.emit('notice', {
        id: this.id, kind: 'budget',
        spentUsd: this.composerCostUsd, budgetUsd: this.cfg.composerBudgetUsd,
      });
      return;
    }

    // A due reset *replaces* this round; it must never follow an injection.
    // Restarting in the same breath as `inject()` killed the PTY before the
    // deferred Enter landed, so the instruction was written into a process
    // that was already dead. Measured with a reset every 2 cycles: 9 of 19
    // instructions vanished and the agent only ever saw the re-entry note.
    if (this._resetDue()) {
      this._resetContext();
      return;
    }

    this.composing = true;
    this.reason = 'composing next instruction';
    this.emit('state', this.snapshot());

    try {
      const signals = await collect({
        cwd: this.cwd,
        baseRef: this.baseRef,
        verifyCommand: this.verifyCommand,
        verifyTimeoutMs: this.cfg.verifyTimeoutMs,
        // Lets the collector skip a verification run that cannot have changed.
        previous: this.lastSignals,
      });

      // The goal and its constraints live in the repository, not in the
      // agent's context, because compaction drops the opening instructions
      // first. Re-stating them from disk every round is what keeps them.
      if (!this.goalWritten) {
        try {
          ledger.writeGoal(this.cwd, { goal: this.goal, verifyCommand: this.verifyCommand, sub: this.ledgerSub });
          this.goalWritten = true;
        } catch (e) {
          this.lastComposeError = `GOAL.md 기록 실패: ${e.message}`;
        }
      }

      // Break the goal into checkable steps, once. Everything after this reads
      // progress off the file the agent maintains, so a context reset loses
      // none of it.
      if (this.cfg.usePlan && !plan.hasPlan(this.cwd, this.ledgerPath)) {
        await this._writePlan(signals);
      }

      // Record what the *previous* instruction actually did. Pairing the
      // instruction with the state observed after it is the only honest way to
      // score a round — the agent's own summary is not evidence.
      if (this.history.length) {
        this.lastOutcome = ledger.classifyOutcome(this.lastSignals, signals);
        try {
          ledger.appendCycle(this.cwd, {
            n: this.cycles,
            at: new Date().toISOString().replace('T', ' ').slice(0, 19),
            instruction: this.history[this.history.length - 1],
            outcome: this.lastOutcome,
            signals,
          }, this.ledgerSub);
        } catch {
          // A read-only or missing folder must not stop the run.
        }
      }

      this._alertOnTrouble(signals);

      // Nothing measurable changed since last time? Say so, so the composer
      // can change tactic instead of asking for the same thing again.
      const fp = fingerprint(signals);
      this.stalledRounds = fp && fp === this.lastFingerprint ? this.stalledRounds + 1 : 0;
      this.lastFingerprint = fp;

      // The repository changing every round hides the other way a run gets
      // stuck: the agent keeps editing, and verification keeps failing with the
      // very same error. Counted separately so the composer can be told.
      const vk = verifyKey(signals);
      this.verifyRepeats = vk && vk === this.lastVerifyKey ? this.verifyRepeats + 1 : 0;
      this.lastVerifyKey = vk;

      // After a context reset the first thing said must be the re-entry
      // note, not a fresh idea: the agent has no memory of the run yet.
      if (this.pendingInstruction) {
        const forced = this.pendingInstruction;
        this.pendingInstruction = null;
        this.lastSignals = signals;
        if (!this._abandoned(seq)) this.inject(forced);
        return;
      }

      const steps = plan.readPlan(this.cwd, this.ledgerPath);
      const r = await compose({
        goal: this.goal,
        signals,
        history: this.history,
        stalledRounds: this.stalledRounds,
        verifyRepeats: this.verifyRepeats,
        journal: ledger.readJournalTail(this.cwd, 5, this.ledgerSub),
        // Half of what the agent leaves behind is on screen, not in the tree.
        // A turn that ends "I can't continue without X" is indistinguishable
        // from a turn that did nothing, until someone reads it.
        report: agentMessage(this.idleScreen, {
          profile: this.profile,
          instruction: this.history[this.history.length - 1] || '',
        }),
        plan: plan.describePlan(steps),
        // Every box ticked while the goal is still open is its own situation:
        // aiming at "the next unchecked step" when there is not one leaves the
        // composer holding two contradictory instructions.
        planExhausted: steps.total > 0 && !steps.current,
        outcome: this.lastOutcome,
        agent: this.cfg.composerAgent,
        command: this.cfg.composerCommand,
        timeoutMs: this.cfg.composerTimeoutMs,
        language: this.cfg.composerLanguage,
        // Peeked, not consumed: the fixed list is the safety net, and a round
        // the composer wins must not silently advance it.
        fallback: this.peekPrompt(),
      });

      this.lastComposeError = r.error || '';
      this.lastSignals = signals;
      this.composerCalls += 1;
      if (typeof r.costUsd === 'number') this.composerCostUsd += r.costUsd;
      if (signals.verify && signals.verify.ran) {
        if (signals.verify.cached) this.verifySkipped += 1;
        else this.verifyRuns += 1;
      }

      if (r.done) {
        this.autopilot = false;
        this.pause('목표 달성');
        this.emit('notice', { id: this.id, kind: 'goalReached' });
        return;
      }
      if (this._abandoned(seq)) return;
      if (r.text) {
        if (r.source === 'fallback') this.promptIndex += 1;
        this.composeFailures = 0;
        this.inject(r.text);
      } else {
        this._composeFailed(r.error || 'composer returned nothing');
      }
    } catch (e) {
      // Never let a composer fault take the session down with it.
      this.lastComposeError = e.message;
      if (this._abandoned(seq)) return;
      const text = this.nextPrompt();
      if (text) this.inject(text);
      else this._composeFailed(e.message);
    } finally {
      this.composing = false;
      this.lastComposeAt = Date.now();
      this.cycles += 1;
    }
  }

  /**
   * Answer the first-run "do you trust this folder?" gate, once.
   *
   * This is not a permission request about a piece of work — it is an
   * onboarding screen that opens a folder at all, and `--dangerously-skip-
   * permissions` does not skip it. Left alone it stops an unattended run
   * before it starts: the session parks on the very first screen, and the
   * user comes back hours later to nothing having happened. Measured against
   * real Claude Code and real Codex; both do it.
   *
   * Narrow on purpose. It only fires when every one of these holds:
   *   - the agent has never once been ready for input,
   *   - nothing has ever been injected,
   *   - it is still the opening seconds of the session,
   *   - the screen matches this agent's trust-gate wording,
   *   - and it has not already been answered.
   * A permission dialog raised during work fails all of the first three, so
   * this can never approve an edit or a command. It presses Enter, taking
   * whatever the agent already had selected.
   */
  _acceptedStartupGate(screen, now) {
    if (!this.cfg.autoAcceptStartupGate) return false;
    if (this.startupGateAnswered || this.everIdle || this.injections > 0) return false;
    if (now - this.startedAt > this.cfg.startupGateWindowMs) return false;

    const patterns = compile(this.profile.startupGate || []);
    if (!patterns.length || !anyMatch(patterns, screen)) return false;

    this.startupGateAnswered = true;
    this.pty.write('\r');
    this.emit('notice', { id: this.id, kind: 'startupGate' });
    return true;
  }

  /**
   * Record a restore point for the instruction about to be sent.
   *
   * Fire-and-forget: the instruction must not wait on git, and a repository
   * that cannot produce a checkpoint simply does not get one.
   */
  _checkpoint(instruction) {
    if (!this.cfg.keepCheckpoints) return;
    const cycle = this.cycles;
    checkpoint.capture(this.cwd).then((sha) => {
      if (!sha) return;
      this.checkpoints.push({ cycle, sha, instruction, at: Date.now() });
      if (this.checkpoints.length > 20) this.checkpoints.shift();
    }).catch(() => {});
  }

  /** Put the tree back to just before instruction `sha` was sent. */
  async restoreCheckpoint(sha) {
    const r = await checkpoint.restore(this.cwd, sha);
    if (r.ok) {
      // The cached verification belongs to a tree that no longer exists.
      this.lastSignals = null;
      this.lastFingerprint = null;
      this.emit('state', this.snapshot());
    }
    return r;
  }

  /**
   * Ask the composer to turn the goal into a short checklist, once.
   *
   * A failure here is not fatal: without a plan the loop behaves exactly as it
   * did before, so this never blocks a run from starting.
   */
  async _writePlan(signals) {
    try {
      const r = await compose({
        goal: this.goal,
        signals,
        rawPrompt: plan.decomposePrompt(this.goal, this.cfg.composerLanguage, describeSignals(signals)),
        agent: this.cfg.composerAgent,
        command: this.cfg.composerCommand,
        timeoutMs: this.cfg.composerTimeoutMs,
        language: this.cfg.composerLanguage,
        fallback: null,
        raw: true,
      });
      this.composerCalls += 1;
      if (typeof r.costUsd === 'number') this.composerCostUsd += r.costUsd;

      const steps = plan.parseSteps(r.text);
      if (steps.length >= 2) plan.writePlan(this.cwd, this.ledgerPath, this.goal, steps);
    } catch (e) {
      this.lastComposeError = `계획 작성 실패: ${e.message}`;
    }
  }

  /**
   * Restart the agent with an empty context every N rounds.
   *
   * A conversation that runs for hours degrades: the model stops early, loses
   * the thread, and compaction silently drops the constraints it started
   * with. The fix that long-horizon harnesses converge on is not a bigger
   * window — it is to stop trying to keep one. State lives in `.autodev/`, so
   * a fresh process can pick the run up from disk and lose nothing that
   * mattered.
   */
  /**
   * Wake the user for the two failures that being left alone longer cannot fix.
   *
   * Both were already being detected and both were silent — a badge on a
   * status line, which is exactly the channel that does not work at 3am. The
   * whole premise of an unattended tool is that it interrupts you when it has
   * to; a run that has gone backwards, or one that is now passing its checks
   * by deleting them, is what "has to" means.
   *
   * Neither parks the session. The next instruction is already forced to undo
   * a regression before anything else, and forced to restore weakened
   * assertions; stopping would trade a recoverable problem for a dead night.
   * What was missing here was never a brake — it was being told.
   */
  _alertOnTrouble(signals) {
    // A pass -> fail transition, so this is already edge triggered: the cycle
    // after it classifies as stalled or progressed, not as another regression.
    if (this.lastOutcome === 'regressed') {
      const instruction = this.history[this.history.length - 1] || '';
      // The restore point taken just before that instruction went out. Handed
      // over so the notification can point at something actionable instead of
      // leaving the user to match a cycle number against a list of shas.
      const cp = [...this.checkpoints].reverse().find((c) => c.instruction === instruction);
      this.emit('notice', {
        id: this.id,
        kind: 'regressed',
        instruction,
        sha: cp ? cp.sha : null,
        code: signals.verify && signals.verify.ran ? signals.verify.code : null,
      });
    }

    // Tampering is a property of the tree, not an event: an assertion deleted
    // on cycle 4 is still deleted on cycle 40. Notifying on the state would
    // notify every cycle for the rest of the night, so the signature is what
    // is compared — it fires the first time, and again each time it gets
    // worse, and never for a weakening that is simply still sitting there.
    const t = signals.tampering;
    const sig = t && t.suspicious
      ? `${t.removedAssertions}|${t.addedSkips}|${t.deletedTestFiles.join(',')}`
      : '';
    if (sig && sig !== this.tamperSig) {
      this.emit('notice', { id: this.id, kind: 'tampering', detail: describeTampering(t) });
    }
    this.tamperSig = sig;
  }

  /**
   * Has this run spent everything it was allowed to spend on its own prompts?
   *
   * The window already shows the running total, because a loop that calls a
   * model on every cycle is spending money while its user is asleep. A number
   * you can only read when you are awake to read it is half the answer: the
   * other half is a line the run will not cross on its own.
   *
   * Two honest limits, both stated in the settings text:
   *
   *   - It can overshoot by one call. A call's price is only known once it has
   *     been made, so the ceiling stops the round *after* the total is
   *     reached, not the one that crosses it. Overshoot is bounded by the
   *     price of a single composer call (measured at roughly nine cents).
   *   - It can only count what the composer reports. `claude -p` prints its
   *     own billing with `--output-format json`; a custom command or a
   *     composer that says nothing leaves the total at zero, and a ceiling
   *     over a total that never moves never fires.
   *
   * This is AutoDev's own spend. What the coding agent in the terminal costs
   * is between the user and their provider — AutoDev cannot see it.
   */
  _overBudget() {
    const cap = Number(this.cfg.composerBudgetUsd) || 0;
    return cap > 0 && this.composerCostUsd >= cap;
  }

  _resetDue() {
    const every = this.cfg.contextResetCycles;
    if (this.mode !== 'goal' || !every || this.cycles === 0) return false;
    // A re-entry note already queued means the reset has happened and the
    // fresh agent is still waiting to be told where it is.
    if (this.pendingInstruction) return false;
    return this.cycles % every === 0;
  }

  _resetContext() {
    this.contextResets += 1;
    this.pendingInstruction = ledger.reentryInstruction(this.cwd, { cycle: this.cycles, sub: this.ledgerSub });
    this.command = this.freshStartCommand();
    this.reason = 'restarting with a fresh context';
    this.emit('notice', { id: this.id, kind: 'contextReset', cycles: this.cycles });
    this.restart();
    // Counts as this round's activity, so the cooldown applies before the
    // re-entry note goes into the newly booted agent.
    this.lastComposeAt = Date.now();
  }

  /**
   * The command to relaunch with, minus anything that would resume the old
   * conversation — resuming would defeat the point of the reset. A permission
   * choice the user made is kept.
   */
  freshStartCommand() {
    return stripResume(this.profileId, this.command);
  }


  /**
   * A round that produced no instruction at all.
   *
   * Left alone this is the worst failure the loop has: nothing is injected, so
   * `lastInjectAt` never moves, so the very next tick starts another round —
   * measured at ~3.6 one-shot agent processes per second, forever, with
   * nothing on screen to say why. `lastComposeAt` paces the retry and the
   * counter parks the session instead of billing it in a circle.
   */
  _composeFailed(error) {
    this.lastComposeError = error || '';
    this.composeFailures += 1;
    if (this.composeFailures >= MAX_COMPOSE_FAILURES) {
      this.pause('다음 지시를 만들지 못했습니다');
      this.emit('notice', { id: this.id, kind: 'composeFailed', error: this.lastComposeError });
    } else {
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
      mode: this.mode,
      goal: this.goal,
      verifyCommand: this.verifyCommand,
      composing: this.composing,
      stalledRounds: this.stalledRounds,
      cycles: this.cycles,
      contextResets: this.contextResets,
      plan: (() => {
        const p = plan.readPlan(this.cwd, this.ledgerPath);
        return p.total ? { done: p.done, total: p.total, current: p.current && p.current.text } : null;
      })(),
      checkpoints: this.checkpoints.slice(-8).map((c) => ({
        cycle: c.cycle, sha: c.sha, instruction: c.instruction, at: c.at,
      })),
      intervalMs: this.intervalMs,
      effectiveInterval: this.effectiveInterval,
      nextInjectAt: this.nextInjectAt,
      composerCalls: this.composerCalls,
      composerCostUsd: this.composerCostUsd,
      composerBudgetUsd: Number(this.cfg.composerBudgetUsd) || 0,
      verifyRuns: this.verifyRuns,
      verifySkipped: this.verifySkipped,
      startupGateAnswered: this.startupGateAnswered,
      lastOutcome: this.lastOutcome,
      tampering: this.lastSignals && this.lastSignals.tampering
        && this.lastSignals.tampering.suspicious ? this.lastSignals.tampering : null,
      verifyRepeats: this.verifyRepeats,
      composeFailures: this.composeFailures,
      lastComposeError: this.lastComposeError,
      history: this.history.slice(-6),
      verify: this.lastSignals && this.lastSignals.verify && this.lastSignals.verify.ran
        ? {
            ok: this.lastSignals.verify.ok,
            code: this.lastSignals.verify.code,
            cached: !!this.lastSignals.verify.cached,
          }
        : null,
      paused: this.paused,
      pausedReason: this.pausedReason,
      resumeAt: this.resumeAt,
      exited: this.exited,
      exitCode: this.exitCode,
    };
  }

  dispose() {
    this._cancelPendingSubmit();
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
