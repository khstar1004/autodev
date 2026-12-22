'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/** Return the PATH key without assuming Windows preserved its casing. */
function pathKey(env) {
  return Object.keys(env || {}).find((key) => key.toLowerCase() === 'path') || 'PATH';
}

function pathValue(env) {
  const key = pathKey(env || {});
  return (env && env[key]) || '';
}

/**
 * User-local CLI locations that are commonly absent when a desktop app was
 * launched before a shell updated PATH. Claude Code installs on Windows in
 * ~/.local/bin, while npm CLIs normally live in %APPDATA%/npm.
 */
function commandDirs({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return unique([
      path.join(home, '.local', 'bin'),
      path.join(home, 'bin'),
      path.join(appData, 'npm'),
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      path.join(localAppData, 'Programs'),
    ]);
  }

  return unique([
    path.join(home, '.local', 'bin'),
    path.join(home, 'bin'),
    path.join(home, '.npm-global', 'bin'),
    '/usr/local/bin',
  ]);
}

function unique(items) {
  return [...new Set(items.filter(Boolean))];
}

function extensions(env, platform) {
  if (platform !== 'win32') return [''];
  return unique((env.PATHEXT || '.EXE;.CMD;.BAT').split(';').map((ext) => ext.toLowerCase()));
}

/**
 * Resolve a command without executing it. `extraDirs` is intentionally
 * public so tests can exercise resolution without depending on the host.
 */
function findExecutable(name, {
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  extraDirs = commandDirs({ platform, home, env }),
} = {}) {
  if (!name) return null;
  const value = String(name);
  const dirs = unique([...pathValue(env).split(path.delimiter), ...extraDirs]);
  const exts = extensions(env, platform);

  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, value + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Keep searching other PATH entries and known user-local locations.
      }
    }
  }
  return null;
}

function isInstalled(name, options) {
  return !!findExecutable(name, options);
}

/** Add known CLI locations to child processes launched by the desktop app. */
function withCommandPath(env = process.env) {
  const out = { ...env };
  const key = pathKey(out);
  const dirs = commandDirs({ env: out }).filter((dir) => fs.existsSync(dir));
  out[key] = unique([...pathValue(out).split(path.delimiter), ...dirs]).join(path.delimiter);
  return out;
}

module.exports = { commandDirs, findExecutable, isInstalled, withCommandPath };
