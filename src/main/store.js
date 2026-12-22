'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  master: true,            // global kill switch for every autopilot
  quietMs: 1500,           // silence required before a screen counts as idle
  cooldownMs: 3000,        // floor between two injections on one session
  submitDelayMs: 150,      // gap between pasting text and pressing Enter
  stuckMs: 25000,          // no reaction after an injection -> flag as stuck
  keepCheckpoints: true,     // a restore point before every instruction
  usePlan: true,             // break the goal into a checklist the agent ticks off
  contextResetCycles: 12,    // goal mode: restart the agent fresh every N rounds
  composerAgent: 'claude',   // headless CLI used to write the next instruction
  composerCommand: '',       // '' -> use the built-in for composerAgent
  composerTimeoutMs: 90000,
  composerLanguage: 'Korean',
  composerBudgetUsd: 0,      // ceiling on what one run spends writing instructions; 0 = none
  verifyTimeoutMs: 180000,
  stallMs: 600000,         // no PTY output at all while not idle -> something is wrong
  bracketedPaste: true,    // wrap injected text in paste markers
  autoAcceptStartupGate: true,   // answer the first-run folder-trust gate only
  startupGateWindowMs: 60000,    // ...and only in the opening minute
  onQuestion: 'pause',     // pause | auto-yes | ignore
  appearance: 'system',    // system | light | dark, mirrors macOS System Settings
  launcherHotkey: 'Control+Alt+Space',   // Spotlight-style quick start
  overlayHotkey: 'Control+Alt+O',        // always-on-top status panel
  shell: '',               // '' -> platform default
  overrides: {},           // profileId -> partial pattern lists
  history: [],             // folders run before, newest first (survives killing sessions)
};

class Store {
  constructor(file) {
    this.file = file;
    this.data = { ...DEFAULTS };
    this._timer = null;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      this.data = { ...DEFAULTS, ...JSON.parse(raw) };
    } catch {
      // Missing or corrupt config is not an error: fall back to defaults and
      // let the next save rewrite the file.
    }
    return this.data;
  }

  get(key) {
    return key === undefined ? this.data : this.data[key];
  }

  set(patch) {
    Object.assign(this.data, patch);
    this.save();
    return this.data;
  }

  /** Debounced so rapid UI edits do not hammer the disk. */
  save() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
      } catch (e) {
        console.error('[store] save failed:', e.message);
      }
    }, 200);
  }
}

module.exports = { Store, DEFAULTS };
