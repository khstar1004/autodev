'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function on(channel, fn) {
  const wrapped = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.off(channel, wrapped);
}

contextBridge.exposeInMainWorld('autodev', {
  view: () => location.hash.replace('#', '') || 'main',
  cmd: (msg) => ipcRenderer.invoke('cmd', msg),
  // Renderers can no longer read File.path directly; webUtils is the sanctioned
  // way to turn a dropped folder into a filesystem path.
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  onData: (fn) => on('session:data', fn),
  onState: (fn) => on('session:state', fn),
  onList: (fn) => on('session:list', fn),
  onInject: (fn) => on('session:inject', fn),
  onReset: (fn) => on('session:reset', fn),
  onNotice: (fn) => on('notice', fn),
  onConfig: (fn) => on('config', fn),
  onSelect: (fn) => on('session:select', fn),
  onWinFocus: (fn) => on('win:focus', fn),
  onWinMaximized: (fn) => on('win:maximized', fn),
  onTheme: (fn) => on('theme', fn),
  onLauncherOpen: (fn) => on('launcher:open', fn),
  onSheetOpen: (fn) => on('sheet:open', fn),
});
