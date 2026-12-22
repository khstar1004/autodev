'use strict';

const { EventEmitter } = require('events');
const { Session } = require('./session');

const TICK_MS = 250;

/**
 * Owns every session and drives them from a single timer.
 *
 * Re-emits per-session events with the session id attached so the IPC layer
 * has one place to subscribe instead of wiring up each session.
 */
class SessionManager extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.sessions = new Map();
    this._ticker = setInterval(() => this._tick(), TICK_MS);
  }

  _tick() {
    const now = Date.now();
    for (const s of this.sessions.values()) {
      try {
        s.tick(now);
      } catch (e) {
        // One misbehaving session must not stop the ticker for the others.
        console.error(`[manager] tick failed for ${s.id}:`, e.message);
      }
    }
  }

  create(opts) {
    const s = new Session({ ...opts, name: this.uniqueName(opts) }, this.store.data);
    s.on('data', (d) => this.emit('data', s.id, d));
    s.on('state', (snap) => this.emit('state', snap));
    s.on('inject', (info) => this.emit('inject', info));
    s.on('notice', (n) => this.emit('notice', { ...n, name: s.name }));
    this.sessions.set(s.id, s);
    s.start();
    this.persist();
    this.emit('list', this.list());
    return s;
  }

  /**
   * Two sessions in one folder would otherwise share a name, and the sidebar
   * and notifications become unreadable. Suffix duplicates like Finder does.
   */
  uniqueName(opts) {
    const base = opts.name || require('path').basename(opts.cwd || process.cwd());
    const taken = new Set([...this.sessions.values()].map((s) => s.name));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) {
      if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
    }
  }

  get(id) {
    return this.sessions.get(id);
  }

  list() {
    return [...this.sessions.values()].map((s) => s.snapshot());
  }

  update(id, patch) {
    const s = this.sessions.get(id);
    if (!s) return null;
    if (patch.name !== undefined) s.name = patch.name;
    if (patch.prompts !== undefined) {
      s.prompts = patch.prompts.filter((p) => p.trim().length);
      s.promptIndex = 0;
    }
    if (patch.autopilot !== undefined) {
      s.autopilot = !!patch.autopilot;
      if (s.autopilot) s.armed = true;
    }
    if (patch.profileId !== undefined) s.profileId = patch.profileId;
    if (patch.mode !== undefined) s.mode = patch.mode === 'goal' ? 'goal' : 'fixed';
    // Through the session, not by assignment: the goal also lives on disk in
    // `.autodev/GOAL.md`, and that copy has to be rewritten to match.
    s.setGoal({ goal: patch.goal, verifyCommand: patch.verifyCommand });
    if (patch.remaining !== undefined) {
      s.remaining = patch.remaining === null ? Infinity : Number(patch.remaining);
    }
    // null means "follow the global default"; 0 is a real choice.
    if (patch.intervalMs !== undefined) {
      s.intervalMs = patch.intervalMs == null ? null : Number(patch.intervalMs);
    }
    if (patch.paused === true) s.pause('paused by user');
    if (patch.paused === false) s.resume();
    this.persist();
    this.emit('state', s.snapshot());
    return s.snapshot();
  }

  restoreCheckpoint(id, sha) {
    const s = this.sessions.get(id);
    if (!s) return { ok: false, error: 'no session' };
    return s.restoreCheckpoint(sha);
  }

  /** Interrupt whatever the agent is doing and stop feeding it. */
  stop(id) {
    const s = this.sessions.get(id);
    if (!s) return null;
    s.stop();
    return s.snapshot();
  }

  restart(id) {
    const s = this.sessions.get(id);
    if (!s) return null;
    s.restart();
    this.emit('reset', id);
    this.emit('state', s.snapshot());
    return s.snapshot();
  }

  remove(id) {
    const s = this.sessions.get(id);
    if (!s) return false;
    s.dispose();
    this.sessions.delete(id);
    this.persist();
    this.emit('list', this.list());
    return true;
  }

  /**
   * Fold the live sessions into the folder history.
   *
   * Merging rather than replacing matters: the history is what the quick
   * launcher offers, and killing every session must not erase the list of
   * folders you have worked in.
   */
  persist() {
    const byCwd = new Map((this.store.get('history') || []).map((r) => [r.cwd, r]));
    for (const s of this.sessions.values()) {
      byCwd.set(s.cwd, {
        name: s.name,
        cwd: s.cwd,
        command: s.command,
        profileId: s.profileId,
        prompts: s.prompts,
        mode: s.mode,
        goal: s.goal,
        verifyCommand: s.verifyCommand,
        intervalMs: s.intervalMs,
        usedAt: Date.now(),
      });
    }
    const merged = [...byCwd.values()]
      .sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0))
      .slice(0, 20);
    this.store.set({ history: merged });
  }

  disposeAll() {
    clearInterval(this._ticker);
    for (const s of this.sessions.values()) s.dispose();
    this.sessions.clear();
  }
}

module.exports = { SessionManager };
