'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { commandDirs, findExecutable, withCommandPath } = require('../src/main/command-paths');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autodev-command-paths-'));
}

test('findExecutable resolves Windows executables from PATH', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'claude.exe'), 'stub');
  try {
    assert.equal(findExecutable('claude', {
      platform: 'win32',
      env: { PATH: dir, PATHEXT: '.EXE;.CMD' },
      extraDirs: [],
    }), path.join(dir, 'claude.exe'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('known Windows user-local locations cover Claude and npm CLIs', () => {
  const home = 'C:\\Users\\tester';
  const dirs = commandDirs({
    platform: 'win32',
    home,
    env: { APPDATA: 'C:\\Users\\tester\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' },
  });
  assert.ok(dirs.includes(path.join(home, '.local', 'bin')));
  assert.ok(dirs.includes(path.join(home, 'AppData', 'Roaming', 'npm')));
});

test('withCommandPath appends only existing known locations', () => {
  const dir = tempDir();
  const env = {
    PATH: dir,
    APPDATA: path.join(dir, 'roaming'),
    LOCALAPPDATA: path.join(dir, 'local'),
  };
  fs.mkdirSync(path.join(dir, 'roaming', 'npm'), { recursive: true });
  try {
    const result = withCommandPath(env);
    assert.ok(result.PATH.split(path.delimiter).includes(path.join(dir, 'roaming', 'npm')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
