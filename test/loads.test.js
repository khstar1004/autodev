'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');
const MAIN = path.join(SRC, 'main');

/** Every .js under `dir`, non-recursive. */
const jsIn = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f));

/**
 * Every source file has to compile.
 *
 * Cheap, and it catches the failure that costs the most: a file that does not
 * parse takes the whole app with it, and nothing else in the suite notices —
 * the detector tests never touch `session.js`, so a broken session module let
 * a fully green suite sit on top of an app that could not start.
 *
 * Compiled rather than required: `index.js` pulls in Electron, which does not
 * exist in a plain node process. Compiling proves the syntax without running
 * a line of it.
 */
test('every source file compiles', () => {
  const files = [...jsIn(MAIN), ...jsIn(path.join(SRC, 'renderer')), ...jsIn(path.join(SRC, 'cli'))];
  assert.ok(files.length >= 10, `expected the source tree, found ${files.length} files`);
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    // The renderer is an ES module; the main process is CommonJS.
    const wrapped = /^\s*import\s|^\s*export\s/m.test(src) ? `(async () => {\n${src.replace(/^\s*(import|export)\s[^\n]*$/gm, '')}\n})` : src;
    assert.doesNotThrow(() => new vm.Script(wrapped, { filename: f }), `${path.basename(f)} does not parse`);
  }
});

/** The main modules must also load, not just parse. */
test('main-process modules load', () => {
  for (const f of jsIn(MAIN)) {
    const name = path.basename(f);
    if (name === 'index.js' || name === 'preload.js') continue;   // need Electron
    assert.doesNotThrow(() => require(f), `${name} failed to load`);
  }
});

/**
 * A raw control byte inside a string literal is always a mistake — the escape
 * was meant. Checked as bytes because the damage is invisible in an editor:
 * `write('<CR>')` reads as `write('\r')` on screen, but JavaScript treats the
 * bare carriage return as a line terminator and the string never closes.
 */
test('no source file carries a raw control byte in a string literal', () => {
  const dirs = [MAIN, path.join(SRC, 'renderer'), path.join(SRC, 'cli'), __dirname];
  const offenders = [];
  for (const dir of dirs) {
    for (const f of jsIn(dir)) {
      const buf = fs.readFileSync(f);
      for (const quote of [0x27, 0x22]) {          // ' and "
        for (const ctrl of [0x0d, 0x0a]) {         // CR, LF
          if (buf.includes(Buffer.from([quote, ctrl, quote]))) {
            offenders.push(`${path.basename(f)}:${ctrl === 0x0d ? 'CR' : 'LF'}`);
          }
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `raw control bytes in string literals: ${offenders.join(', ')}`);
});
