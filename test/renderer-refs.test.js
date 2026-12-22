'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

/**
 * Everything `boot()` reaches has to exist.
 *
 * The renderer is one bundled script with no module boundaries, so deleting a
 * function while editing its neighbour is a live possibility — and it fails
 * silently. A missing `bindKeys` made `boot()` throw partway through: the
 * window still painted, but nothing was wired to the session events, so the
 * list never updated and no shortcut worked. The file still parsed, so the
 * suite stayed green. The launcher had been gutted the same way, unnoticed.
 *
 * Scoped to `boot()` and the functions it calls rather than the whole file:
 * that is the path that decides whether the window works at all, and checking
 * it needs no guesswork about which names are parameters.
 */
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');

/** Top-level `function name(...)` declarations. */
function topLevelFunctions(src) {
  const names = new Set();
  for (const m of src.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm)) {
    names.add(m[1]);
  }
  return names;
}

/** Top-level `const name = ...` bindings. */
function topLevelConsts(src) {
  const names = new Set();
  for (const m of src.matchAll(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm)) names.add(m[1]);
  return names;
}

/** The source text of one top-level function, braces balanced. */
function bodyOf(src, name) {
  const start = src.search(new RegExp(`^(?:async\\s+)?function\\s+${name}\\s*\\(`, 'm'));
  if (start < 0) return null;
  let i = src.indexOf('{', start);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(i, j + 1);
    }
  }
  return null;
}

/** Browser globals whose names happen to match the app's naming shapes. */
const BROWSER = new Set(['setTimeout', 'setInterval', 'setAttribute', 'showModal']);

const FUNCTIONS = topLevelFunctions(SRC);
const CONSTS = topLevelConsts(SRC);

test('boot and everything it calls are defined', () => {
  assert.ok(FUNCTIONS.has('boot'), 'boot() itself is missing');

  // Walk out from boot, following calls to other top-level functions.
  const seen = new Set();
  const missing = new Set();
  const queue = ['boot'];

  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);

    const body = bodyOf(SRC, name);
    if (!body) continue;

    for (const m of body.matchAll(/(^|[^.\w$])([a-z_$][\w$]*)\s*\(/g)) {
      const called = m[2];
      if (FUNCTIONS.has(called)) { queue.push(called); continue; }
      // A name that reads like one of this file's own helpers but is declared
      // nowhere — the deletion this test exists to catch.
      if (BROWSER.has(called)) continue;
      if (!CONSTS.has(called) && /^(build|render|open|fit|refresh|run|bind|sync|filter|inject|select|set|show)[A-Z]/.test(called)) {
        missing.add(`${called}() — called from ${name}()`);
      }
    }
  }

  assert.deepEqual([...missing], [], `renderer functions called but never defined:\n  ${[...missing].join('\n  ')}`);
});

test('every window view has its entry point', () => {
  // One per `#hash` the main process loads.
  for (const fn of ['buildMain', 'buildOverlay', 'buildLauncher', 'bindKeys', 'refreshLauncher']) {
    assert.ok(FUNCTIONS.has(fn), `${fn}() is missing — that view is dead`);
  }
});

/**
 * Every notice a session can raise has to have somewhere to land.
 *
 * `notify()` looks the kind up in `NOTICES` and returns quietly when it is not
 * there. So a new alert added to the session — the exact work of teaching this
 * thing to interrupt you — reaches the window and then evaporates, with
 * nothing anywhere to say it happened. Silence is the failure mode of the
 * feature whose entire job is not being silent.
 */
const MAIN = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'session.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.js'), 'utf8');

test('every notice a session emits can be delivered', () => {
  const raised = new Set();
  for (const m of MAIN.matchAll(/kind:\s*'([a-zA-Z]+)'/g)) raised.add(m[1]);
  assert.ok(raised.size >= 8, `expected the session's notices, found ${raised.size}`);

  const table = /const NOTICES = \{([\s\S]*?)\n\};/.exec(INDEX);
  assert.ok(table, 'the NOTICES table has moved or been renamed');
  const handled = new Set([...table[1].matchAll(/^\s{2}([a-zA-Z]+):/gm)].map((m) => m[1]));

  const orphans = [...raised].filter((k) => !handled.has(k));
  assert.deepEqual(orphans, [], `notices with no entry in NOTICES — they would be dropped: ${orphans.join(', ')}`);
});
