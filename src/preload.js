'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel, cb) => {
  const handler = (_event, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('volt', {
  // lifecycle
  init: () => invoke('app:init'),

  // torrents
  add: (payload) => invoke('torrents:add', payload),
  pause: (gid) => invoke('torrents:pause', gid),
  resume: (gid) => invoke('torrents:resume', gid),
  pauseAll: () => invoke('torrents:pauseAll'),
  resumeAll: () => invoke('torrents:resumeAll'),
  remove: (gid, deleteData) => invoke('torrents:remove', { gid, deleteData }),
  files: (gid) => invoke('torrents:files', gid),
  peers: (gid) => invoke('torrents:peers', gid),
  selectFiles: (gid, indices) => invoke('torrents:select', { gid, indices }),
  setTorrentOption: (gid, options) => invoke('torrents:option', { gid, options }),
  getOptions: (gid) => invoke('torrents:getOption', gid),
  setGlobalOption: (options) => invoke('torrents:global', options),

  // settings + services
  saveSettings: (patch) => invoke('settings:save', patch),
  checkRss: (url) => invoke('rss:check', url),
  restartEngine: () => invoke('engine:restart'),
  engineInstall: () => invoke('engine:install'),

  // os
  pickFolder: () => invoke('dialog:folder'),
  pickTorrent: () => invoke('dialog:torrent'),
  openPath: (p) => invoke('shell:open', p),
  reveal: (p) => invoke('shell:reveal', p),
  openExternal: (url) => invoke('shell:external', url),
  readClipboard: () => invoke('clipboard:read'),
  logs: () => invoke('logs:get'),
  archiveSearch: (params) => invoke('archive:search', params),

  // events
  onState: (cb) => on('state', cb),
  onToast: (cb) => on('toast', cb),
  onSettings: (cb) => on('settings', cb),
  onEngine: (cb) => on('engine', cb),
  onLimits: (cb) => on('limits', cb),
  onOpenMagnet: (cb) => on('open-magnet', cb),
  onClipboardMagnet: (cb) => on('clipboard-magnet', cb),
  onRss: (cb) => on('rss', cb)
});
