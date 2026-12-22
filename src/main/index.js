'use strict';

const path = require('path');
const {
  app, BrowserWindow, ipcMain, Tray, Menu, globalShortcut, dialog,
  nativeImage, screen, shell, nativeTheme, Notification,
} = require('electron');

const { Store } = require('./store');
const { SessionManager } = require('./manager');
const { PROFILES, buildCommand } = require('./profiles');
const { startControlServer } = require('./control-server');
const { isInstalled } = require('./command-paths');

const RENDERER = path.join(__dirname, '..', '..', 'dist', 'index.html');

let store;
let manager;
let mainWindow = null;
let overlayWindow = null;
let launcherWindow = null;
let tray = null;
let quitting = false;

function broadcast(channel, ...args) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, ...args);
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 760,
    minHeight: 480,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#f5f5f7',
    backgroundMaterial: 'acrylic',
    title: 'AutoDev',
    // Fully frameless: the toolbar draws macOS traffic lights instead of the
    // Windows caption buttons, so the chrome matches the rest of the design.
    frame: false,
    icon: appIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  mainWindow.loadFile(RENDERER, { hash: 'main' });
  mainWindow.on('focus', () => mainWindow.webContents.send('win:focus', true));
  mainWindow.on('blur', () => mainWindow.webContents.send('win:focus', false));
  mainWindow.on('maximize', () => mainWindow.webContents.send('win:maximized', true));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('win:maximized', false));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) =>
    console.error('[main-window] load failed', code, desc, url));
  mainWindow.on('close', (e) => {
    // Closing the window keeps autopilot running in the tray; only an explicit
    // Quit tears the sessions down.
    if (!quitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function createOverlayWindow() {
  const display = screen.getPrimaryDisplay().workArea;
  const width = 360;
  const height = 420;
  overlayWindow = new BrowserWindow({
    width,
    height,
    x: display.x + display.width - width - 24,
    y: display.y + display.height - height - 24,
    show: false,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    icon: appIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  overlayWindow.setAlwaysOnTop(true, 'floating');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.loadFile(RENDERER, { hash: 'overlay' });
  overlayWindow.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      overlayWindow.hide();
    }
  });
}

/**
 * Spotlight-style launcher.
 *
 * The fastest way to start a run is to think of the folder and hit return —
 * no window to find, no form to fill. Transparent and always-on-top so it
 * feels like a system panel rather than a document window.
 */
function createLauncherWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const width = 620;
  const height = 420;
  launcherWindow = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + area.height * 0.22),
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  launcherWindow.setAlwaysOnTop(true, 'pop-up-menu');
  launcherWindow.loadFile(RENDERER, { hash: 'launcher' });
  // Dismiss on focus loss, the way every system palette behaves.
  launcherWindow.on('blur', () => launcherWindow.hide());
  launcherWindow.on('close', (e) => {
    if (!quitting) { e.preventDefault(); launcherWindow.hide(); }
  });
}

function toggleLauncher(force, seed) {
  if (!launcherWindow) return;
  const show = force === undefined ? !launcherWindow.isVisible() : force;
  if (!show) return launcherWindow.hide();
  launcherWindow.webContents.send('launcher:open', seed || null);
  launcherWindow.show();
  launcherWindow.focus();
  return true;
}

function toggleOverlay(force) {
  if (!overlayWindow) return;
  const show = force === undefined ? !overlayWindow.isVisible() : force;
  if (show) overlayWindow.showInactive();
  else overlayWindow.hide();
}

function showMain() {
  if (!mainWindow) createMainWindow();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * The tray/app icon is generated rather than shipped as a binary so the repo
 * stays text-only and the icon can be restyled by editing a few numbers.
 */
function appIcon() {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = x - size / 2 + 0.5;
      const dy = y - size / 2 + 0.5;
      const d = Math.sqrt(dx * dx + dy * dy);
      const inRing = d > size * 0.26 && d < size * 0.44;
      // Leave a gap in the ring so it reads as a loop arrow, not a donut.
      const gap = dx > 0 && Math.abs(dy) < size * 0.1;
      const on = inRing && !gap;
      buf[i] = on ? 0x6e : 0;
      buf[i + 1] = on ? 0xe0 : 0;
      buf[i + 2] = on ? 0xa8 : 0;
      buf[i + 3] = on ? 0xff : 0;
    }
  }
  return nativeImage.createFromBuffer(buf, { width: size, height: size });
}

function buildTray() {
  tray = new Tray(appIcon());
  refreshTray();
  tray.setToolTip('AutoDev');
  tray.on('click', () => toggleOverlay());
  tray.on('double-click', showMain);
}

function refreshTray() {
  if (!tray) return;
  const master = store.get('master');
  const running = manager.list().filter((s) => s.autopilot && !s.paused).length;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `AutoDev — ${running} session(s) on autopilot`, enabled: false },
    { type: 'separator' },
    { label: 'Open window', click: showMain },
    { label: `Quick start…	${store.get('launcherHotkey') || ''}`, click: () => toggleLauncher(true) },
    { label: 'Toggle overlay', click: () => toggleOverlay() },
    { type: 'separator' },
    {
      label: 'Start again in',
      submenu: (store.get('history') || []).slice(0, 8).map((r) => ({
        label: r.cwd,
        click: () => command({ cmd: 'quickStart', cwd: r.cwd }),
      })),
      enabled: (store.get('history') || []).length > 0,
    },
    { type: 'separator' },
    {
      label: master ? 'Pause all autopilots' : 'Resume all autopilots',
      click: () => {
        store.set({ master: !master });
        broadcast('config', store.get());
        refreshTray();
      },
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.setToolTip(master ? `AutoDev — ${running} on autopilot` : 'AutoDev — paused');
}

/** Mirror of macOS System Settings ▸ Appearance. */
function applyAppearance() {
  nativeTheme.themeSource = store.get('appearance') || 'system';
  for (const w of [mainWindow, overlayWindow, launcherWindow]) {
    if (w && !w.isDestroyed()) {
      w.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#f5f5f7');
    }
  }
}

function registerHotkey() {
  globalShortcut.unregisterAll();
  const bindings = [
    [store.get('launcherHotkey'), () => toggleLauncher()],
    [store.get('overlayHotkey'), () => toggleOverlay()],
  ];
  let ok = true;
  for (const [key, fn] of bindings) {
    if (!key) continue;
    try {
      if (!globalShortcut.register(key, fn)) ok = false;
    } catch {
      ok = false;
    }
  }
  return ok;
}

/**
 * What a session needs a human for, in the words the human will read on their
 * lock screen. Autopilot only earns its keep if it can interrupt you when it
 * genuinely cannot continue — a colour change in a hidden window cannot.
 */
const NOTICES = {
  question: { title: '확인이 필요합니다', body: (n) => `${n.name} — 에이전트가 승인을 기다리는 중` },
  limit:    { title: '사용량 한도', body: (n) => `${n.name} — ${n.resumeAt ? `${new Date(n.resumeAt).toLocaleTimeString()}에 자동 재개` : '한도가 풀리면 재개'}` },
  stuck:    { title: '주입이 먹히지 않습니다', body: (n) => `${n.name} — 화면이 반응하지 않아 멈췄습니다` },
  stalled:  { title: '오래 멈춰 있습니다', body: (n) => `${n.name} — ${Math.round(n.silentMs / 60000)}분째 화면 변화가 없습니다` },
  exited:   { title: '에이전트가 종료됨', body: (n) => `${n.name} — 종료 코드 ${n.exitCode}` },
  finished: { title: '반복을 마쳤습니다', body: (n) => `${n.name} — 지정한 횟수를 모두 실행했습니다` },
  startupGate: { title: '폴더 신뢰를 확인했습니다', body: (n) => `${n.name} — 첫 실행 게이트를 통과했습니다` },
  contextReset: { title: '컨텍스트를 새로 시작했습니다', body: (n) => `${n.name} — ${n.cycles}사이클 후 초기화, 기록은 .autodev/에 남아 있습니다` },
  goalReached: { title: '목표를 달성했습니다', body: (n) => `${n.name} — 검증을 통과해 자동주입을 멈췄습니다` },
  composeFailed: { title: '다음 지시를 만들지 못했습니다', body: (n) => `${n.name} — ${n.error || '작성기가 응답하지 않습니다'}` },
  budget: { title: '지시 작성 예산을 다 썼습니다', body: (n) => `${n.name} — $${(n.spentUsd || 0).toFixed(2)} / $${n.budgetUsd} 를 쓰고 멈췄습니다` },
  // The run went backwards. Left to the status line this is discovered hours
  // later with three more cycles stacked on top of it.
  regressed: {
    title: '멀쩡하던 검증이 깨졌습니다',
    body: (n) => `${n.name} — 방금 지시가 검증을 깨뜨렸습니다${n.sha ? ' · ⋯ → 사이클 되돌리기로 복원할 수 있습니다' : ''}`,
  },
  tampering: {
    title: '테스트를 약화시키고 있습니다',
    body: (n) => `${n.name} — ${n.detail || '단언이 지워졌습니다'}. 이렇게 통과한 검증은 통과가 아닙니다`,
  },
};

function notify(n) {
  const spec = NOTICES[n.kind];
  if (!spec || !Notification.isSupported()) return;
  const note = new Notification({
    title: spec.title,
    body: spec.body(n),
    icon: appIcon(),
    silent: n.kind === 'finished',
  });
  // Clicking a notification should land on the session it is about.
  note.on('click', () => {
    showMain();
    broadcast('session:select', n.id);
  });
  note.show();
}

/** Shared by IPC and the CLI control socket so both speak one vocabulary. */
async function command(msg) {
  switch (msg.cmd) {
    case 'ping':
      return {
        pid: process.pid,
        version: app.getVersion(),
        windows: BrowserWindow.getAllWindows().map((w) => ({
          title: w.getTitle(), visible: w.isVisible(), destroyed: w.isDestroyed(),
          bounds: w.getBounds(), url: w.webContents.getURL(),
        })),
      };
    case 'list':
      return manager.list();
    case 'new': {
      const s = manager.create({
        name: msg.name,
        cwd: msg.cwd || process.cwd(),
        command: msg.command || 'claude',
        profileId: msg.profileId,
        prompts: msg.prompts,
        autopilot: msg.autopilot,
        remaining: msg.times,
        mode: msg.mode,
        goal: msg.goal,
        verifyCommand: msg.verifyCommand,
        intervalMs: msg.intervalMs,
      });
      showMain();
      return s.snapshot();
    }
    case 'update':
      return manager.update(msg.id, msg.patch || {});
    case 'remove':
      return manager.remove(msg.id);
    case 'restore':
      return manager.restoreCheckpoint(msg.id, msg.sha);
    case 'restart':
      return manager.restart(msg.id);
    case 'inject': {
      const s = manager.get(msg.id);
      if (!s) throw new Error(`no session ${msg.id}`);
      s.inject(msg.text);
      return s.snapshot();
    }
    case 'stop': {
      const snap = manager.stop(msg.id);
      if (!snap) throw new Error(`no session ${msg.id}`);
      return snap;
    }
    case 'stopAll':
      return manager.list().map((snap) => manager.stop(snap.id)).filter(Boolean);
    case 'write': {
      const s = manager.get(msg.id);
      if (!s) throw new Error(`no session ${msg.id}`);
      s.write(msg.data);
      return true;
    }
    case 'resize': {
      const s = manager.get(msg.id);
      if (s) s.resize(msg.cols, msg.rows);
      return true;
    }
    case 'scrollback': {
      const s = manager.get(msg.id);
      return s ? s.scrollback : '';
    }
    case 'config':
      if (msg.patch) {
        store.set(msg.patch);
        if (msg.patch.appearance !== undefined) applyAppearance();
        if (msg.patch.overlayHotkey !== undefined || msg.patch.launcherHotkey !== undefined) registerHotkey();
        broadcast('config', store.get());
        refreshTray();
      }
      return store.get();
    case 'profiles':
      return PROFILES.map((p) => ({
        id: p.id,
        label: p.label,
        command: p.command,
        launch: p.launch || {},
        installed: p.command ? isInstalled(p.command) : true,
      }));
    case 'buildCommand':
      return buildCommand(msg.profileId, msg);
    case 'show':
      showMain();
      return true;
    case 'overlay':
      toggleOverlay(msg.show);
      return true;
    case 'launcher':
      toggleLauncher(msg.show, msg.seed);
      return true;
    case 'launcherHeight': {
      // Spotlight grows and shrinks with its result list; a fixed box would
      // leave a slab of empty glass under two matches.
      if (!launcherWindow || launcherWindow.isDestroyed()) return false;
      const h = Math.max(110, Math.min(520, Math.round(msg.height)));
      const b = launcherWindow.getBounds();
      if (Math.abs(b.height - h) < 3) return true;
      launcherWindow.setBounds({ ...b, height: h });
      return true;
    }
    case 'win': {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (msg.action === 'minimize') mainWindow.minimize();
      else if (msg.action === 'close') mainWindow.hide();
      else if (msg.action === 'zoom') {
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        else mainWindow.maximize();
      }
      return true;
    }
    case 'openFolder':
      shell.openPath(msg.cwd);
      return true;
    case 'select':
      showMain();
      broadcast('session:select', msg.id);
      return true;
    case 'openSheet':
      showMain();
      broadcast('sheet:open', msg.cwd || '');
      return true;

    /**
     * Everything the launcher needs in one round trip: folders the user has
     * run before, plus what is running right now so a hit can jump to it
     * instead of starting a duplicate.
     */
    case 'quickList': {
      const running = manager.list();
      const seen = new Set(running.map((s) => s.cwd));
      const recents = (store.get('history') || [])
        .filter((r) => r.cwd && !seen.has(r.cwd) && seen.add(r.cwd))
        .map((r) => ({ kind: 'recent', ...r }));
      return [...running.map((s) => ({ kind: 'running', ...s })), ...recents];
    }

    /**
     * Start `cwd` with whatever it was last run with. A folder we have never
     * seen has nothing to remember, so it opens the launcher sheet instead of
     * guessing an agent and a prompt.
     */
    case 'quickStart': {
      const cwd = msg.cwd;
      // Several sessions can share a folder — different prompts against the
      // same repository is a normal way to work. Focusing the existing one is
      // the default because it is usually what a bare `autodev` means; asking
      // for another is explicit.
      const live = manager.list().find((s) => s.cwd === cwd);
      if (live && !msg.additional) {
        showMain();
        return { action: 'focused', id: live.id, name: live.name, siblings: manager.list().filter((x) => x.cwd === cwd).length };
      }

      const remembered = (store.get('history') || []).find((r) => r.cwd === cwd);
      if (!remembered && !msg.command) {
        toggleLauncher(false);
        showMain();
        broadcast('sheet:open', cwd);
        return { action: 'sheet', cwd };
      }
      const s = manager.create({
        cwd,
        command: msg.command || remembered.command,
        profileId: msg.profileId || remembered.profileId,
        prompts: msg.prompts || remembered.prompts,
        mode: msg.mode || (remembered && remembered.mode),
        goal: msg.goal || (remembered && remembered.goal),
        verifyCommand: msg.verifyCommand || (remembered && remembered.verifyCommand),
        intervalMs: msg.intervalMs != null ? msg.intervalMs : (remembered && remembered.intervalMs),
        autopilot: true,
      });
      toggleLauncher(false);
      showMain();
      return { action: 'started', id: s.id, name: s.name, command: s.command, prompt: s.prompts[0] };
    }
    case 'overlayHeight': {
      // The panel is a popover: it should be exactly as tall as its content,
      // and stay pinned to the bottom-right as it grows and shrinks.
      if (!overlayWindow || overlayWindow.isDestroyed()) return false;
      const h = Math.max(140, Math.min(620, Math.round(msg.height)));
      const b = overlayWindow.getBounds();
      if (Math.abs(b.height - h) < 3) return true;
      overlayWindow.setBounds({ ...b, y: b.y + (b.height - h), height: h });
      return true;
    }
    case 'pickDir': {
      const r = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory'],
        defaultPath: msg.defaultPath || undefined,
        buttonLabel: '선택',
      });
      return r.canceled ? null : r.filePaths[0];
    }
    default:
      throw new Error(`unknown command: ${msg.cmd}`);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showMain);

  app.whenReady().then(() => {
    // Without an explicit AppUserModelId, Windows silently drops every toast
    // an Electron app raises — the notifications would look implemented but
    // never actually reach the user.
    if (process.platform === 'win32') app.setAppUserModelId('dev.autodev.app');

    store = new Store(path.join(app.getPath('userData'), 'config.json'));
    manager = new SessionManager(store);

    manager.on('data', (id, d) => broadcast('session:data', id, d));
    manager.on('state', (snap) => { broadcast('session:state', snap); refreshTray(); });
    manager.on('list', (l) => { broadcast('session:list', l); refreshTray(); });
    manager.on('inject', (i) => broadcast('session:inject', i));
    manager.on('reset', (id) => broadcast('session:reset', id));
    manager.on('notice', (n) => {
      broadcast('notice', n);
      notify(n);
    });

    createMainWindow();
    createOverlayWindow();
    createLauncherWindow();
    applyAppearance();
    nativeTheme.on('updated', () => broadcast('theme', nativeTheme.shouldUseDarkColors));
    buildTray();
    registerHotkey();
    startControlServer(command);

    ipcMain.handle('cmd', (_e, msg) => command(msg));

    app.on('activate', () => { if (!mainWindow) createMainWindow(); else showMain(); });
  });

  app.on('window-all-closed', () => {
    // Deliberately empty: the tray keeps the app alive so autopilot survives
    // closing the window.
  });

  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (manager) manager.disposeAll();
  });
}
