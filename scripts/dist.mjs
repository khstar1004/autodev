import { spawnSync } from 'node:child_process';
import { mkdir, readdir, copyFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * electron-builder extracts thousands of files and immediately renames the
 * staging directory. Any watcher over the project tree — an editor indexer, a
 * workspace daemon, a real-time AV scan — can still hold a handle at that
 * moment, and the rename fails with EBUSY/EPERM. Staging outside the project
 * sidesteps the whole class of failure; only the finished installer is copied
 * back in.
 */
const stage = path.join(os.tmpdir(), 'autodev-release');
const out = path.join(root, 'release');

const env = { ...process.env };
if (process.platform === 'win32') {
  // npm's shim shells out to powershell.exe. A PATH that lacks the PowerShell
  // directory makes electron-builder's dependency scan die with ENOENT.
  //
  // process.env is case-insensitive on Windows but a spread copy of it is not,
  // so the real key may be `Path`, `PATH`, or anything in between.
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const psDir = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0');
  const current = env[key] || '';
  if (existsSync(psDir) && !current.split(path.delimiter).includes(psDir)) {
    env[key] = `${psDir}${path.delimiter}${current}`;
  }
}

try {
  await rm(stage, { recursive: true, force: true });
} catch (e) {
  // Almost always a previously packaged build still running out of the
  // staging directory. Saying so beats a bare EBUSY stack trace.
  console.error(`could not clear the staging directory: ${e.code || e.message}`);
  console.error(`  ${stage}`);
  console.error('  a packaged AutoDev may still be running — quit it and try again');
  process.exit(1);
}

const target = process.platform === 'win32' ? '--win' : process.platform === 'darwin' ? '--mac' : '--linux';
const builder = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');

const res = spawnSync(builder, [target, `--config.directories.output=${stage}`], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (res.status !== 0) process.exit(res.status ?? 1);

await mkdir(out, { recursive: true });

// electron-builder touches the configured output dir during start-up, before
// the CLI override redirects staging, and leaves an empty .tmp behind. Tidying
// it is best-effort: a watcher or scanner can still hold a handle, and that
// must not fail a build whose installer is already sitting in the staging dir.
for (const f of await readdir(out)) {
  if (!f.endsWith('.tmp')) continue;
  try {
    await rm(path.join(out, f), { recursive: true, force: true });
  } catch {
    // Locked by something else; it is harmless and gitignored.
  }
}

const installers = (await readdir(stage))
  .filter((f) => /\.(exe|dmg|AppImage|deb|zip)$/.test(f));
for (const f of installers) {
  await copyFile(path.join(stage, f), path.join(out, f));
  console.log(`→ release/${f}`);
}
if (!installers.length) console.warn('no installer produced');
