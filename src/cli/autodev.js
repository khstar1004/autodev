#!/usr/bin/env node
'use strict';

/**
 * `autodev` — talk to the running desktop app from any terminal.
 *
 * The app owns the PTYs, so the CLI is a thin client: it opens the local
 * control socket, sends one newline-delimited JSON request, prints the reply.
 * If the app is not running it is launched first and the request retried.
 */

const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { socketPath } = require('../main/control-server');

const APP_ROOT = path.resolve(__dirname, '..', '..');

function send(msg, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath());
    let buf = '';
    const done = (fn, arg) => { sock.destroy(); fn(arg); };
    const timer = setTimeout(() => done(reject, new Error('timed out talking to AutoDev')), timeoutMs);
    sock.on('connect', () => sock.write(JSON.stringify(msg) + '\n'));
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      clearTimeout(timer);
      let res;
      try {
        res = JSON.parse(buf.slice(0, nl));
      } catch (e) {
        return done(reject, e);
      }
      done(res.ok ? resolve : reject, res.ok ? res.result : new Error(res.error));
    });
    sock.on('error', (e) => { clearTimeout(timer); done(reject, e); });
  });
}

/**
 * Where an installed AutoDev lives on each platform.
 *
 * Checked before the development checkout so the command keeps working after
 * the repo is moved or deleted — which is otherwise exactly what breaks a
 * `npm link`ed CLI.
 */
function installedApp() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const candidates = process.platform === 'win32'
    ? [
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'AutoDev', 'AutoDev.exe'),
        path.join(process.env.PROGRAMFILES || '', 'AutoDev', 'AutoDev.exe'),
      ]
    : process.platform === 'darwin'
      ? [
          '/Applications/AutoDev.app/Contents/MacOS/AutoDev',
          path.join(home, 'Applications', 'AutoDev.app', 'Contents', 'MacOS', 'AutoDev'),
        ]
      : [path.join(home, '.local', 'bin', 'AutoDev')];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Start the app so a bare `autodev` works from a cold machine.
 *
 * AUTODEV_APP wins, then an installed build, then the development checkout.
 */
function launchApp() {
  const explicit = process.env.AUTODEV_APP;
  const installed = explicit || installedApp();
  if (installed) {
    spawn(installed, [], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const electron = require(path.join(APP_ROOT, 'node_modules', 'electron'));
  spawn(electron, [APP_ROOT], { detached: true, stdio: 'ignore' }).unref();
}

async function sendOrLaunch(msg) {
  try {
    return await send(msg);
  } catch (e) {
    if (!/ENOENT|ECONNREFUSED|timed out/.test(e.message)) throw e;
    process.stderr.write('AutoDev not running — starting it…\n');
    launchApp();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        return await send(msg, { timeoutMs: 1500 });
      } catch {
        // Still booting; keep polling until the deadline.
      }
    }
    throw new Error('AutoDev did not come up in 20s');
  }
}

function parseFlags(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[a.slice(2)] = argv[++i];
      else flags[a.slice(2)] = true;
    } else {
      rest.push(a);
    }
  }
  return { flags, rest };
}

function fmtSessions(list) {
  if (!list.length) return '(세션 없음)';
  const w = Math.max(...list.map((s) => s.name.length), 4);
  return list.map((s) => {
    const flag = s.paused ? 'paused' : s.autopilot ? 'auto' : 'manual';
    const left = s.remaining == null ? '∞' : s.remaining;
    return `${s.id.padEnd(18)} ${s.name.padEnd(w)}  ${s.state.padEnd(8)} ${flag.padEnd(6)} `
      + `주입 ${String(s.injections).padStart(3)}  남음 ${left}`;
  }).join('\n');
}

const USAGE = `autodev — AI 에이전트 자동주입 컨트롤러

  autodev                       현재 폴더를 지난번 설정 그대로 다시 시작
  autodev --new                 같은 폴더에 세션을 하나 더 추가
                                (처음 보는 폴더면 앱에서 옵션 시트를 엽니다)
  autodev "프롬프트"             현재 폴더에서 그 프롬프트로 시작
  autodev open                  퀵 런처 열기 (Ctrl+Alt+Space와 동일)

  autodev run [프롬프트]        현재 폴더에 세션 생성 후 자동주입 시작
      --cwd <path>              작업 폴더 (기본: 현재 폴더)
      --agent <cmd>             실행 명령 (기본: claude)
      --profile <id>            감지 프로파일 (기본: 명령에서 추론)
      --times <n>               반복 횟수 (기본: 무한)
      --name <label>            세션 이름

  autodev ls                    세션 목록
  autodev on|off [id|all]       자동주입 켜기/끄기
  autodev stop [id|all]         진행 중인 작업을 중단 (에이전트에 인터럽트 + 자동주입 off)
  autodev prompt <id> <text>    프롬프트 교체
  autodev send <id> <text>      지금 한 번 주입
  autodev kill <id|all>         세션 종료
  autodev show                  창 열기
  autodev overlay [on|off]      오버레이 토글
`;

async function main() {
  const { flags, rest } = parseFlags(process.argv.slice(2));
  const [command, ...args] = rest;

  switch (command) {
    // Bare `autodev` in a folder is the whole point: no flags, no decisions.
    // The folder remembers what it was last run with; a folder we have never
    // seen hands off to the app's sheet rather than guessing.
    case undefined: {
      const r = await sendOrLaunch({
        cmd: 'quickStart',
        cwd: process.cwd(),
        // `--new` adds a second session in a folder that already has one.
        additional: !!flags.new,
      });
      if (r.action === 'started') console.log(`▶ ${r.name} — "${r.prompt}"  (${r.command})`);
      else if (r.action === 'focused') {
        console.log(`이미 실행 중: ${r.name}`
          + (r.siblings > 1 ? ` (이 폴더에 ${r.siblings}개)` : '')
          + '  —  하나 더 띄우려면: autodev --new');
      }
      else console.log('처음 보는 폴더입니다 — 앱에서 옵션을 골라주세요.');
      return;
    }

    case 'open':
      await sendOrLaunch({ cmd: 'launcher', show: true });
      return;

    case 'help':
    case '-h':
    case '--help':
      process.stdout.write(USAGE);
      return;

    case 'run': {
      const prompts = args.length ? [args.join(' ')] : ['계속 고도화해'];
      const s = await sendOrLaunch({
        cmd: 'new',
        cwd: path.resolve(flags.cwd || process.cwd()),
        command: flags.agent || 'claude',
        profileId: flags.profile,
        name: flags.name,
        prompts,
        times: flags.times ? Number(flags.times) : undefined,
      });
      console.log(`started ${s.id} (${s.name}) — "${prompts[0]}"`);
      return;
    }

    case 'ls':
    case 'list':
      console.log(fmtSessions(await sendOrLaunch({ cmd: 'list' })));
      return;

    case 'on':
    case 'off': {
      const want = command === 'on';
      const target = args[0] || 'all';
      const list = await sendOrLaunch({ cmd: 'list' });
      const ids = target === 'all' ? list.map((s) => s.id) : [target];
      for (const id of ids) await send({ cmd: 'update', id, patch: { autopilot: want } });
      console.log(`${ids.length} session(s) autopilot ${want ? 'ON' : 'OFF'}`);
      return;
    }

    // Stop, from wherever you happen to be. Reaching a runaway agent should
    // not require finding the window first.
    case 'stop': {
      const target = args[0] || 'all';
      const list = await sendOrLaunch({ cmd: 'list' });
      const ids = target === 'all' ? list.map((s) => s.id) : [target];
      for (const id of ids) await send({ cmd: 'stop', id });
      console.log(`${ids.length} session(s) stopped — 자동주입도 함께 꺼졌습니다`);
      return;
    }

    case 'prompt': {
      const [id, ...text] = args;
      if (!id || !text.length) throw new Error('usage: autodev prompt <id> <text>');
      await sendOrLaunch({ cmd: 'update', id, patch: { prompts: [text.join(' ')] } });
      console.log('ok');
      return;
    }

    case 'send': {
      const [id, ...text] = args;
      if (!id || !text.length) throw new Error('usage: autodev send <id> <text>');
      await sendOrLaunch({ cmd: 'inject', id, text: text.join(' ') });
      console.log('ok');
      return;
    }

    case 'kill': {
      const target = args[0];
      if (!target) throw new Error('usage: autodev kill <id|all>');
      const list = await sendOrLaunch({ cmd: 'list' });
      const ids = target === 'all' ? list.map((s) => s.id) : [target];
      for (const id of ids) await send({ cmd: 'remove', id });
      console.log(`killed ${ids.length}`);
      return;
    }

    case 'show':
      await sendOrLaunch({ cmd: 'show' });
      return;

    case 'overlay':
      await sendOrLaunch({ cmd: 'overlay', show: args[0] === 'off' ? false : args[0] === 'on' ? true : undefined });
      return;

    default: {
      // `autodev "계속 고도화해"` — anything that is not a subcommand reads as
      // the prompt for the current folder, so the common case stays one line.
      if (!command.startsWith('-')) {
        const r = await sendOrLaunch({
          cmd: 'quickStart',
          cwd: path.resolve(flags.cwd || process.cwd()),
          command: flags.agent,
          prompts: [rest.join(' ')],
        });
        if (r.action === 'sheet') console.log('처음 보는 폴더입니다 — 앱에서 에이전트를 골라주세요.');
        else console.log(`▶ ${r.name} — "${rest.join(' ')}"`);
        return;
      }
      throw new Error(`unknown command: ${command}\n\n${USAGE}`);
    }
  }
}

main().catch((e) => {
  process.stderr.write(`autodev: ${e.message}\n`);
  process.exit(1);
});
