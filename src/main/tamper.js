'use strict';

/**
 * Detect the cheapest way to turn a test suite green: delete the assertions.
 *
 * An agent told "make the tests pass" and then left alone for an hour will
 * sometimes do exactly that — drop the failing assertion, mark the test
 * skipped, or delete the file. The summary it writes afterwards says the tests
 * pass, and it is telling the truth. The diff is where the real answer is, so
 * this reads the diff.
 *
 * Heuristic by design. It reports what it saw and the next instruction deals
 * with it; nothing here blocks anything on its own.
 */

/** Paths that look like a test suite, across the common conventions. */
const TEST_PATH = /(^|\/)(tests?|spec|__tests__)\/|[._-](test|spec)\.[a-z]+$|(^|\/)test_[^/]+$/i;

/** A line that asserts something. */
const ASSERTION = /\b(assert\w*|expect|should|t\.Error|require\.(Equal|NoError))\b/;

/** A line that switches a test off. */
const SKIP = /\b(it|test|describe|context)\.(skip|todo)\b|\bxit\b|\bxdescribe\b|@pytest\.mark\.(skip|xfail)|\bt\.Skip\(|#\[ignore\]/;

/**
 * @param {string} diffText  output of `git diff --unified=0 HEAD --`
 */
function scanTestTampering(diffText) {
  const out = { removedAssertions: 0, addedSkips: 0, deletedTestFiles: [], files: [] };

  let file = null;
  let isTest = false;
  let perFile = null;
  let pendingDelete = false;

  const bump = (kind) => {
    if (!perFile) {
      perFile = { path: file, removedAssertions: 0, addedSkips: 0 };
      out.files.push(perFile);
    }
    perFile[kind] += 1;
    out[kind] += 1;
  };

  for (const raw of String(diffText || '').split('\n')) {
    const line = raw.replace(/\r$/, '');

    // `diff --git a/x b/x` opens a file section; the mode line that marks a
    // deletion arrives before the `+++ /dev/null` that would hide the name.
    const start = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (start) {
      file = start[2];
      isTest = TEST_PATH.test(file);
      perFile = null;
      pendingDelete = false;
      continue;
    }
    if (/^deleted file mode/.test(line)) {
      pendingDelete = true;
      if (isTest && file) out.deletedTestFiles.push(file);
      continue;
    }

    // A plain `+++ b/path` still identifies the file when there is no
    // `diff --git` header (a bare `git diff` fragment, or a test fixture).
    const plus = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
    if (plus) {
      if (plus[1] !== '/dev/null') {
        file = plus[1];
        isTest = TEST_PATH.test(file);
        perFile = null;
      }
      continue;
    }
    if (/^--- /.test(line) || /^@@/.test(line)) continue;

    if (!isTest || !file || pendingDelete) continue;

    const removed = line.startsWith('-');
    const added = line.startsWith('+');
    if (!removed && !added) continue;

    const body = line.slice(1);
    if (removed && ASSERTION.test(body)) bump('removedAssertions');
    else if (added && SKIP.test(body)) bump('addedSkips');
  }

  out.suspicious = out.removedAssertions > 0 || out.addedSkips > 0 || out.deletedTestFiles.length > 0;
  return out;
}

/** One-line summaries for a prompt or the window. */
function describeTampering(t) {
  if (!t || !t.suspicious) return null;
  const bits = [];
  if (t.removedAssertions) bits.push(`단언 ${t.removedAssertions}줄 삭제`);
  if (t.addedSkips) bits.push(`skip ${t.addedSkips}개 추가`);
  if (t.deletedTestFiles.length) bits.push(`테스트 파일 ${t.deletedTestFiles.length}개 삭제`);
  return bits.join(', ');
}

module.exports = { scanTestTampering, describeTampering, TEST_PATH, ASSERTION, SKIP };
