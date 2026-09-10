'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  master: true,            // global kill switch for every autopilot
  quietMs: 1500,           // silence required before a screen counts as idle
  cooldownMs: 3000,        // floor between two injections on one session
  submitDelayMs: 150,      // gap between pasting text and pressing Enter
  stuckMs: 25000,          // no reaction after an injection -> flag as stuck
  bracketedPaste: true,    // wrap injected text in paste markers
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
