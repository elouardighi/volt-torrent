'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, Notification, Tray,
  Menu, nativeImage, clipboard, powerSaveBlocker
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');

const { Aria2Engine } = require('./engine/aria2');
const { SettingsStore } = require('./services/settings');
const { WatchFolder } = require('./services/watch');
const { currentLimits } = require('./services/scheduler');
const rss = require('./services/rss');

// Give the dev build its own profile so it can run next to an installed copy
// without fighting over the single-instance lock, session or settings.
app.setName(app.isPackaged ? 'Volt' : 'Volt Dev');

const POLL_MS = 800;
const MAGNET_RE = /^magnet:\?/i;

let win = null;
let tray = null;
let engine = null;
let settings = null;
let watchFolder = null;
let powerBlocker = null;
let quitting = false;
let lastClipboard = '';
let pollTimer = null;
let rssTimer = null;
let schedTimer = null;

const notified = new Set();
const logLines = [];

function log(scope, message) {
  if (!message) return;
  const line = `${new Date().toISOString()} [${scope}] ${message}`;
  logLines.push(line);
  if (logLines.length > 400) logLines.shift();
  if (process.env.VOLT_DEBUG) console.log(line);
}

// ---------------------------------------------------------------------------
// paths
// ---------------------------------------------------------------------------
const userData = () => app.getPath('userData');
const downloads = () => app.getPath('downloads');
const rpcFile = () => path.join(userData(), 'rpc.json');
const engineBin = () => {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'bin', 'aria2c.exe'), path.join(process.resourcesPath, 'bin', 'aria2c')]
    : [path.join(__dirname, '..', 'bin', 'aria2c.exe'), path.join(__dirname, '..', 'bin', 'aria2c')];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
};

// ---------------------------------------------------------------------------
// engine lifecycle
// ---------------------------------------------------------------------------
/**
 * Publish the live RPC endpoint so external controllers (the MCP server in
 * ./mcp) can attach to this instance. Local file, localhost-only RPC.
 */
function publishRpcEndpoint() {
  try {
    // Atomic write: the MCP server may read this file at any moment.
    const target = rpcFile();
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      port: engine.port,
      secret: engine.secret,
      pid: process.pid,
      version: engine.version,
      updatedAt: new Date().toISOString()
    }, null, 2));
    fs.renameSync(tmp, target);
    log('engine', `rpc endpoint published: ${target}`);
  } catch (err) {
    log('engine', `rpc file failed: ${err.message}`);
  }
}

function withdrawRpcEndpoint() {
  try { fs.rmSync(rpcFile(), { force: true }); } catch { /* ignore */ }
}

async function startEngine() {
  const secret = crypto.randomBytes(24).toString('hex');
  engine = new Aria2Engine({
    bin: engineBin(),
    secret,
    sessionFile: path.join(userData(), 'session.txt'),
    logFile: path.join(userData(), 'engine.log'),
    onLog: log
  });
  try {
    await engine.start(settings.get());
    await applyLiveLimits();
    publishRpcEndpoint();
    log('engine', 'ready');
  } catch (err) {
    log('engine', `failed: ${err.message}`);
    throw err;
  }
}

async function restartEngine() {
  try { await engine?.stop(); } catch { /* ignore */ }
  await startEngine();
  send('engine', { ready: true, version: engine.version });
}

async function applyLiveLimits() {
  if (!engine || !engine.ready) return;
  const s = settings.get();
  const sched = currentLimits(s);
  const down = sched ? sched.down : s.limits.down || 0;
  const up = sched ? sched.up : s.limits.up || 0;
  const opts = {
    'max-overall-download-limit': String(down || 0),
    'max-overall-upload-limit': String(up || 0),
    'max-concurrent-downloads': String(s.engine.maxConcurrent || 5)
  };
  try {
    await engine.call('aria2.changeGlobalOption', [opts]);
  } catch (err) {
    log('engine', `global option failed: ${err.message}`);
  }
  send('limits', { down, up, source: sched ? sched.label : 'manual' });
}

// ---------------------------------------------------------------------------
// normalisation
// ---------------------------------------------------------------------------
function pickName(t) {
  const bt = t.bittorrent;
  if (bt && bt.info && bt.info.name) return bt.info.name;
  const files = t.files || [];
  if (files.length === 1) return path.basename(files[0].path || '');
  if (t.dir) {
    const first = files[0]?.path;
    if (first) {
      const rel = path.relative(t.dir, first);
      const top = rel.split(/[\\/]/)[0];
      if (top) return top;
    }
  }
  return t.gid;
}

function flattenAnnounce(bt) {
  if (!bt || !Array.isArray(bt.announceList)) return [];
  const seen = new Set();
  const out = [];
  for (const tier of bt.announceList) {
    for (const url of tier) {
      if (!seen.has(url)) { seen.add(url); out.push(url); }
    }
  }
  return out;
}

function normalise(t) {
  const total = Number(t.totalLength) || 0;
  const done = Number(t.completedLength) || 0;
  const up = Number(t.uploadLength) || 0;
  const dl = Number(t.downloadSpeed) || 0;
  const status = t.status;
  const active = status === 'active';
  const remaining = Math.max(0, total - done);
  return {
    gid: t.gid,
    name: pickName(t),
    status,
    done: status === 'complete' || (total > 0 && done >= total),
    totalLength: total,
    completedLength: done,
    uploadLength: up,
    downloadSpeed: dl,
    uploadSpeed: Number(t.uploadSpeed) || 0,
    connections: Number(t.connections) || 0,
    seeders: Number(t.numSeeders) || 0,
    seeder: t.seeder === 'true',
    progress: total ? Math.min(1, done / total) : 0,
    ratio: done > 0 ? up / done : 0,
    eta: active && dl > 0 ? remaining / dl : null,
    dir: t.dir,
    errorCode: t.errorCode,
    errorMessage: t.errorMessage,
    pieceLength: Number(t.pieceLength) || 0,
    numPieces: Number(t.numPieces) || 0,
    trackers: flattenAnnounce(t.bittorrent),
    files: (t.files || []).map((f, i) => ({
      index: f.index != null ? Number(f.index) : i + 1,
      path: f.path,
      length: Number(f.length) || 0,
      completed: Number(f.completedLength) || 0,
      selected: f.selected !== 'false'
    }))
  };
}

// ---------------------------------------------------------------------------
// polling
// ---------------------------------------------------------------------------
let pollBusy = false;
let firstPoll = true;

async function poll() {
  if (!engine || !engine.ready || pollBusy) return;
  pollBusy = true;
  try {
    const snap = await engine.snapshot();
    if (!snap) return;
    const all = [...snap.active, ...snap.waiting, ...snap.stopped]
      .filter((t) => t && t.gid)
      .filter((t) => !(Array.isArray(t.followedBy) && t.followedBy.length))
      .filter((t) => t.bittorrent || !/\.torrent$/i.test(pickName(t)))
      .map(normalise);

    const g = snap.global || {};
    const payload = {
      type: 'state',
      torrents: all,
      global: {
        downloadSpeed: Number(g.downloadSpeed) || 0,
        uploadSpeed: Number(g.uploadSpeed) || 0,
        numActive: Number(g.numActive) || 0,
        numWaiting: Number(g.numWaiting) || 0,
        numStopped: Number(g.numStopped) || 0
      },
      engine: { ready: engine.ready, version: engine.version, port: engine.port },
      at: Date.now()
    };
    broadcast(payload);
    updateTray(payload);
    handleCompletions(all);
    handlePower(all);
  } catch (err) {
    log('poll', err.message);
  } finally {
    pollBusy = false;
  }
}

function handleCompletions(torrents) {
  const s = settings.get();
  // Don't fire a notification storm for torrents that were already complete
  // when the app started (resumed session).
  if (firstPoll) {
    for (const t of torrents) if (t.status === 'complete') notified.add(t.gid);
    firstPoll = false;
    return;
  }
  for (const t of torrents) {
    if (t.status === 'complete' && !notified.has(t.gid)) {
      notified.add(t.gid);
      if (s.notifyOnComplete && t.totalLength > 0) {
        try {
          const n = new Notification({
            title: 'Download complete',
            body: t.name,
            silent: false
          });
          n.on('click', () => { showWindow(); shell.showItemInFolder(path.join(t.dir, t.name)); });
          n.show();
        } catch { /* notifications may be unavailable */ }
      }
    }
    if (t.status !== 'complete') notified.delete(t.gid);
  }
}

function handlePower(torrents) {
  const s = settings.get();
  const busy = torrents.some((t) => t.status === 'active' && (t.downloadSpeed > 0 || t.uploadSpeed > 0));
  if (s.preventSleep && busy && powerBlocker === null) {
    try { powerBlocker = powerSaveBlocker.start('prevent-app-suspension'); } catch { /* ignore */ }
  } else if ((!busy || !s.preventSleep) && powerBlocker !== null) {
    try { powerSaveBlocker.stop(powerBlocker); } catch { /* ignore */ }
    powerBlocker = null;
  }
}

function broadcast(payload) {
  if (win && !win.isDestroyed()) win.webContents.send('state', payload);
}

/** Send a named event to the renderer (settings, engine, toast, limits, …). */
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------------------------------------------------------------------------
// Internet Archive catalog (lawful, self-hosted torrents)
// ---------------------------------------------------------------------------
const ARCHIVE_COLLECTIONS = {
  films: 'collection:(feature_films) AND mediatype:(movies)',
  silent: 'collection:(silent_films)',
  tv: 'collection:(classic_tv)',
  audio: 'collection:(etree) AND mediatype:(etree)',
  audiobooks: 'collection:(librivoxaudio)',
  books: 'collection:(gutenberg)',
  software: 'mediatype:(software)',
  nasa: 'collection:(nasa)',
  all: 'mediatype:(movies OR audio OR texts OR software OR etree OR image)'
};

/** Strip Lucene syntax characters so free text can't break the query. */
function luceneSanitize(input) {
  return String(input || '')
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

async function archiveSearch({ query = '', collection = 'films', page = 1, rows = 24 } = {}) {
  const scope = ARCHIVE_COLLECTIONS[collection] || ARCHIVE_COLLECTIONS.films;
  const text = luceneSanitize(query);
  const q = text ? `(${scope}) AND (${text})` : `(${scope})`;

  const params = new URLSearchParams();
  params.set('q', q);
  for (const field of ['identifier', 'title', 'year', 'creator', 'downloads', 'mediatype']) {
    params.append('fl[]', field);
  }
  params.append('sort[]', 'downloads desc');
  params.set('rows', String(Math.min(Math.max(Number(rows) || 24, 1), 100)));
  params.set('page', String(Math.max(1, Number(page) || 1)));
  params.set('output', 'json');

  const res = await fetch(`https://archive.org/advancedsearch.php?${params}`, {
    headers: { 'user-agent': 'Volt/1.0 (+torrent client)' },
    signal: AbortSignal.timeout(25000)
  });
  if (!res.ok) throw new Error(`archive.org returned HTTP ${res.status}`);
  const data = await res.json();
  const docs = data?.response?.docs || [];
  const first = (v) => (Array.isArray(v) ? v[0] : v);

  return {
    total: Number(data?.response?.numFound) || 0,
    page: Math.max(1, Number(page) || 1),
    items: docs.map((d) => {
      const id = String(d.identifier || '');
      return {
        identifier: id,
        title: first(d.title) || id,
        year: first(d.year) || null,
        creator: first(d.creator) || null,
        downloads: Number(d.downloads) || 0,
        mediatype: first(d.mediatype) || null,
        torrentUrl: `https://archive.org/download/${encodeURIComponent(id)}/${encodeURIComponent(id)}_archive.torrent`,
        detailsUrl: `https://archive.org/details/${encodeURIComponent(id)}`
      };
    })
  };
}

// ---------------------------------------------------------------------------
// adding downloads
// ---------------------------------------------------------------------------
function baseOptions(extra = {}) {
  const s = settings.get();
  const opts = { dir: s.downloadDir, ...extra };
  if (s.addTrackers && Array.isArray(s.trackers) && s.trackers.length) {
    const existing = new Set(String(opts['bt-tracker'] || '').split(',').filter(Boolean));
    for (const tr of s.trackers) existing.add(tr);
    opts['bt-tracker'] = [...existing].join(',');
  }
  return opts;
}

async function addMagnetOrUrl(uri, extra = {}) {
  if (!engine?.ready) throw new Error('Engine is not ready');
  const opts = baseOptions(extra);
  const gid = await engine.call('aria2.addUri', [[uri], opts]);
  log('add', `${uri.slice(0, 80)} -> ${gid}`);
  return gid;
}

async function addTorrentBuffer(buf, mirrors = [], extra = {}) {
  if (!engine?.ready) throw new Error('Engine is not ready');
  const opts = baseOptions(extra);
  const gid = await engine.call('aria2.addTorrent', [buf.toString('base64'), mirrors, opts]);
  log('add', `torrent ${buf.length}B + ${mirrors.length} mirror(s) -> ${gid}`);
  return gid;
}

async function addFromUrl(url, mirrors = [], extra = {}) {
  const clean = String(url).trim();
  if (!clean) throw new Error('Empty URL');
  if (MAGNET_RE.test(clean)) {
    if (mirrors.length) log('add', 'mirrors are ignored for magnets (applied after metadata only)');
    return addMagnetOrUrl(clean, extra);
  }
  if (/\.torrent(\?|$)/i.test(clean) || /\/torrent\//i.test(clean)) {
    const res = await fetch(clean, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`Could not fetch .torrent (HTTP ${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    return addTorrentBuffer(buf, mirrors, extra);
  }
  return addMagnetOrUrl(clean, extra);
}

async function addTorrentFile(filePath, mirrors = [], extra = {}) {
  const buf = await fsp.readFile(filePath);
  return addTorrentBuffer(buf, mirrors, extra);
}

function safeRemove(files) {
  const root = path.resolve(settings.get().downloadDir) + path.sep;
  let removed = 0;
  for (const f of files) {
    const p = path.resolve(f.path);
    if (!p.startsWith(root)) continue;
    try { fs.rmSync(p, { force: true }); removed++; } catch { /* ignore */ }
  }
  return removed;
}

// ---------------------------------------------------------------------------
// window
// ---------------------------------------------------------------------------
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: settings?.get().theme === 'light' ? '#ffffff' : '#0b0d12',
      symbolColor: settings?.get().theme === 'light' ? '#171a22' : '#e7eaf3',
      height: 38
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
    .catch((err) => log('window', `load failed: ${err.message}`));

  const reveal = () => {
    if (!win || win.isDestroyed()) return;
    if (!win.isVisible()) win.show();
    if (process.env.VOLT_DEVTOOLS && !win._devtoolsOpened) {
      win._devtoolsOpened = true;
      win.webContents.openDevTools({ mode: 'detach' });
    }
  };
  win.once('ready-to-show', reveal);
  setTimeout(reveal, 2500);

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    log('window', `did-fail-load ${code} ${desc} ${url}`);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    log('window', `renderer gone: ${details.reason}`);
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (process.env.VOLT_DEBUG) log('renderer', String(message).slice(0, 300));
  });

  win.on('close', (e) => {
    if (!quitting && settings.get().minToTray && tray) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => { win = null; });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Keep the native window-control strip in sync with the app theme. */
function applyOverlayTheme() {
  if (!win || win.isDestroyed() || !win.setTitleBarOverlay) return;
  const light = settings?.get().theme === 'light';
  try {
    win.setTitleBarOverlay({
      color: light ? '#ffffff' : '#0b0d12',
      symbolColor: light ? '#171a22' : '#e7eaf3',
      height: 38
    });
  } catch { /* platform without overlay support */ }
}

function createTray() {
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
  if (!fs.existsSync(iconPath)) return;
  try {
    const img = nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 });
    tray = new Tray(img);
    tray.setToolTip('Volt');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Volt', click: showWindow },
      { type: 'separator' },
      {
        label: 'Pause all', click: async () => {
          try { await engine.call('aria2.pauseAll'); } catch { /* ignore */ }
        }
      },
      {
        label: 'Resume all', click: async () => {
          try { await engine.call('aria2.unpauseAll'); } catch { /* ignore */ }
        }
      },
      { type: 'separator' },
      { label: 'Quit', click: () => { quitting = true; app.quit(); } }
    ]));
    tray.on('double-click', showWindow);
  } catch (err) {
    log('tray', err.message);
  }
}

function updateTray(payload) {
  if (!tray) return;
  try {
    const fmt = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB/s` : `${(b / 1024).toFixed(0)} KB/s`);
    tray.setToolTip(`Volt — ↓ ${fmt(payload.global.downloadSpeed)}  ↑ ${fmt(payload.global.uploadSpeed)}`);
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// background services
// ---------------------------------------------------------------------------
function startScheduler() {
  clearInterval(schedTimer);
  schedTimer = setInterval(() => { applyLiveLimits().catch(() => {}); }, 30000);
}

async function checkRssFeeds(force = false) {
  const s = settings.get();
  if (!s.rss.enabled && !force) return { checked: 0, added: 0 };
  let added = 0;
  let checked = 0;
  const feeds = s.rss.feeds || [];
  for (const feed of feeds) {
    if (!feed.url || feed.enabled === false) continue;
    checked++;
    try {
      const items = await rss.fetchFeed(feed.url);
      const seen = new Set(feed.seen || []);
      const fresh = [];
      for (const item of items) {
        if (!item.guid || seen.has(item.guid)) continue;
        seen.add(item.guid);
        if (feed.auto !== false && rss.matches(item, feed) && item.uri) fresh.push(item);
      }
      feed.seen = [...seen].slice(-500);
      for (const item of fresh) {
        try {
          await addFromUrl(item.uri, [], {});
          added++;
        } catch (err) {
          log('rss', `add failed: ${err.message}`);
        }
      }
      feed.lastCheck = new Date().toISOString();
      feed.lastError = null;
      send('rss', { feed: feed.url, items: items.length, added: fresh.length });
    } catch (err) {
      feed.lastError = err.message;
      feed.lastCheck = new Date().toISOString();
      log('rss', `${feed.url}: ${err.message}`);
    }
  }
  settings.save({ rss: { feeds } });
  return { checked, added };
}

function startRss() {
  clearInterval(rssTimer);
  const s = settings.get();
  if (!s.rss.enabled) return;
  const interval = Math.max(5, Number(s.rss.intervalMin) || 20) * 60000;
  rssTimer = setInterval(() => { checkRssFeeds().catch(() => {}); }, interval);
  setTimeout(() => { checkRssFeeds().catch(() => {}); }, 5000);
}

function configureWatch() {
  if (!watchFolder) watchFolder = new WatchFolder(async (file) => {
    try {
      const gid = await addTorrentFile(file);
      send('toast', { kind: 'ok', message: `Added from watch folder: ${path.basename(file)}`, gid });
      setTimeout(() => { try { fs.rmSync(file, { force: true }); } catch { /* ignore */ } }, 4000);
    } catch (err) {
      log('watch', err.message);
    }
  }, log);
  const s = settings.get();
  if (s.watch.enabled && s.watch.folder) watchFolder.start(s.watch.folder);
  else watchFolder.stop();
}

function startClipboardWatch() {
  lastClipboard = '';
  setInterval(() => {
    const s = settings.get();
    if (!s.clipboardWatch) return;
    try {
      const text = clipboard.readText().trim();
      if (!text || text === lastClipboard) return;
      lastClipboard = text;
      if (MAGNET_RE.test(text)) {
      send('clipboard-magnet', text);
      }
    } catch { /* ignore */ }
  }, 1500);
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
function registerIpc() {
  ipcMain.handle('app:init', () => ({
    settings: settings.get(),
    engine: { ready: !!engine?.ready, version: engine?.version, port: engine?.port },
    paths: {
      downloads: downloads(),
      userData: userData(),
      downloadDir: settings.get().downloadDir,
      engineBin: engineBin(),
      enginePresent: fs.existsSync(engineBin())
    },
    platform: process.platform,
    logs: logLines.slice(-120),
    version: app.getVersion()
  }));

  ipcMain.handle('settings:save', async (_e, patch) => {
    const before = JSON.stringify({ engine: settings.get().engine, dir: settings.get().downloadDir });
    settings.save(patch);
    applyOverlayTheme();
    const after = JSON.stringify({ engine: settings.get().engine, dir: settings.get().downloadDir });
    if (before !== after) {
      try { await restartEngine(); } catch (err) { log('engine', `restart failed: ${err.message}`); }
    } else {
      await applyLiveLimits();
    }
    configureWatch();
    startRss();
    send('settings', settings.get());
    return settings.get();
  });

  ipcMain.handle('torrents:add', async (_e, payload) => {
    const { kind, value, mirrors = [], paused = false, dir } = payload || {};
    const extra = {};
    if (paused) extra['pause'] = 'true';
    if (dir) extra.dir = dir;
    let gid;
    if (kind === 'file') gid = await addTorrentFile(value, mirrors, extra);
    else gid = await addFromUrl(value, mirrors, extra);
    await poll();
    return { gid };
  });

  ipcMain.handle('torrents:pause', async (_e, gid) => { await engine.call('aria2.pause', [gid]); });
  ipcMain.handle('torrents:resume', async (_e, gid) => { await engine.call('aria2.unpause', [gid]); });
  ipcMain.handle('torrents:pauseAll', async () => { await engine.call('aria2.pauseAll'); });
  ipcMain.handle('torrents:resumeAll', async () => { await engine.call('aria2.unpauseAll'); });

  ipcMain.handle('torrents:remove', async (_e, { gid, deleteData = false }) => {
    let files = [];
    if (deleteData) {
      try { files = await engine.call('aria2.getFiles', [gid]); } catch { /* ignore */ }
    }
    try { await engine.call('aria2.forceRemove', [gid]); } catch { /* may be stopped */ }
    try { await engine.call('aria2.removeDownloadResult', [gid]); } catch { /* ignore */ }
    if (deleteData) {
      safeRemove(files);
      notified.delete(gid);
    }
    await poll();
  });

  ipcMain.handle('torrents:files', async (_e, gid) => engine.call('aria2.getFiles', [gid]));
  ipcMain.handle('torrents:peers', async (_e, gid) => {
    try { return await engine.call('aria2.getPeers', [gid]); } catch { return []; }
  });
  ipcMain.handle('torrents:select', async (_e, { gid, indices }) => {
    const list = indices.length ? indices.join(',') : '1';
    await engine.call('aria2.changeOption', [gid, { 'select-file': list }]);
    return true;
  });
  ipcMain.handle('torrents:option', async (_e, { gid, options }) => {
    await engine.call('aria2.changeOption', [gid, options]);
    await poll();
  });
  ipcMain.handle('torrents:global', async (_e, options) => {
    await engine.call('aria2.changeGlobalOption', [options]);
  });
  ipcMain.handle('torrents:getOption', async (_e, gid) => {
    try { return await engine.call('aria2.getOption', [gid]); } catch { return {}; }
  });

  ipcMain.handle('dialog:folder', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return res.canceled ? null : res.filePaths[0];
  });
  ipcMain.handle('dialog:torrent', async () => {
    const res = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Torrent files', extensions: ['torrent'] }]
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('shell:open', async (_e, target) => {
    if (!target) return;
    await shell.openPath(target);
  });
  ipcMain.handle('shell:reveal', async (_e, target) => { shell.showItemInFolder(target); });
  ipcMain.handle('shell:external', async (_e, url) => {
    if (/^https?:/i.test(url)) await shell.openExternal(url);
  });

  ipcMain.handle('clipboard:read', () => clipboard.readText());
  ipcMain.handle('logs:get', () => logLines.slice(-300));

  ipcMain.handle('archive:search', async (_e, params) => archiveSearch(params || {}));

  ipcMain.handle('rss:check', async (_e, url) => {
    if (url) {
      const items = await rss.fetchFeed(url);
      return { items };
    }
    return checkRssFeeds(true);
  });

  ipcMain.handle('engine:restart', async () => {
    await restartEngine();
    return { ready: engine.ready, version: engine.version };
  });

  ipcMain.handle('engine:install', async () => {
    return { installed: fs.existsSync(engineBin()), path: engineBin() };
  });
}

// ---------------------------------------------------------------------------
// protocol + single instance
// ---------------------------------------------------------------------------
function registerProtocol() {
  try {
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient('magnet', process.execPath, [path.resolve(process.argv[1])]);
      }
    } else {
      app.setAsDefaultProtocolClient('magnet');
    }
  } catch (err) {
    log('protocol', err.message);
  }
}

function magnetFromArgv(argv) {
  return argv.find((a) => MAGNET_RE.test(a)) || null;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    showWindow();
    const magnet = magnetFromArgv(argv);
    if (magnet) send('open-magnet', magnet);
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (MAGNET_RE.test(url)) send('open-magnet', url);
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('com.volt.client');
    Menu.setApplicationMenu(null);

    settings = new SettingsStore(userData(), path.join(downloads(), 'Volt'));
    fs.mkdirSync(settings.get().downloadDir, { recursive: true });

    registerIpc();
    createWindow();
    createTray();
    registerProtocol();

    try {
      await startEngine();
    } catch (err) {
      log('engine', err.message);
      send('engine', { ready: false, error: err.message });
    }

    configureWatch();
    startScheduler();
    startRss();
    startClipboardWatch();

    pollTimer = setInterval(() => { poll().catch(() => {}); }, POLL_MS);

    const initialMagnet = magnetFromArgv(process.argv);
    if (initialMagnet) {
      win.webContents.once('did-finish-load', () => {
        setTimeout(() => send('open-magnet', initialMagnet), 800);
      });
    }

    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !settings?.get().minToTray) app.quit();
});

app.on('before-quit', async (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  clearInterval(pollTimer);
  clearInterval(rssTimer);
  clearInterval(schedTimer);
  watchFolder?.stop();
  withdrawRpcEndpoint();
  try { await engine?.stop(); } catch { /* ignore */ }
  app.quit();
});
