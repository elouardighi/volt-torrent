/* Volt — renderer. Classic script, no bundler. */
(() => {
  const api = window.volt;
  const { bytes, speed, eta, pct, esc, icon, debounce } = window.U;

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const state = {
    settings: null,
    paths: null,
    torrents: [],
    global: { downloadSpeed: 0, uploadSpeed: 0, numActive: 0, numWaiting: 0, numStopped: 0 },
    engine: { ready: false, version: null },
    limits: { down: 0, up: 0, source: 'manual' },
    view: 'torrents',
    filter: 'all',
    query: '',
    selected: null,
    detailTab: 'files',
    files: [],
    peers: [],
    lastPeers: 0,
    history: { down: [], up: [] },
    lib: { query: '', collection: 'films', page: 1, total: 0, items: [] },
    pendingMagnet: null
  };

  let chart = null;
  const rows = new Map();

  // ---------------------------------------------------------------- boot
  async function boot() {
    hydrateIcons(document);
    try {
      const info = await api.init();
      state.settings = info.settings;
      state.paths = info.paths;
      state.engine = info.engine;
      state.limits = {
        down: info.settings?.limits?.down || 0,
        up: info.settings?.limits?.up || 0,
        source: 'manual'
      };
      applyTheme();
      bindEvents();
      updateEnginePill();
      setView('torrents', 'all');
      if (!info.paths.enginePresent) {
        toast('err', 'Engine binary not found. Run `npm run engine` or reinstall.');
      }
    } catch (err) {
      document.body.innerHTML = `<div style="padding:40px;font-family:system-ui">
        <h2>Failed to start</h2><pre style="white-space:pre-wrap;color:#f87171">${esc(err.message)}</pre></div>`;
    }
  }

  function hydrateIcons(root) {
    $$('[data-ico]', root).forEach((el) => {
      el.innerHTML = icon(el.dataset.ico, el.dataset.size ? Number(el.dataset.size) : 17);
    });
  }

  function applyTheme() {
    document.documentElement.dataset.theme = state.settings?.theme === 'light' ? 'light' : 'dark';
  }

  // ---------------------------------------------------------------- toast
  function toast(kind, message, ms = 4200) {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    const ico = kind === 'err' ? 'alert' : kind === 'ok' ? 'check' : 'bolt';
    el.innerHTML = `${icon(ico, 16)}<div>${esc(message)}</div>`;
    $('#toasts').appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 200);
    }, ms);
  }

  // ---------------------------------------------------------------- chrome
  function updateEnginePill() {
    const pill = $('#enginePill');
    const ready = state.engine?.ready;
    pill.classList.toggle('ok', !!ready);
    pill.classList.toggle('err', !ready && !!state.engine?.error);
    $('#engineState').textContent = ready ? 'Engine ready' : (state.engine?.error ? 'Engine error' : 'Starting…');
    $('#engineVersion').textContent = ready
      ? `aria2 ${state.engine.version || ''}`.trim()
      : 'not running';
  }

  function counts() {
    const t = state.torrents;
    return {
      all: t.length,
      downloading: t.filter((x) => x.status === 'active' && !x.done).length,
      seeding: t.filter((x) => x.status === 'active' && x.done).length,
      completed: t.filter((x) => x.status === 'complete' || x.done).length,
      errors: t.filter((x) => x.status === 'error').length
    };
  }

  function updateChrome() {
    const c = counts();
    $$('.count').forEach((el) => {
      const n = c[el.dataset.count] ?? 0;
      el.textContent = n;
      el.classList.toggle('zero', n === 0);
    });
    $('#chipDown').textContent = speed(state.global.downloadSpeed);
    $('#chipUp').textContent = speed(state.global.uploadSpeed);

    const titles = {
      all: 'All downloads', downloading: 'Downloading', seeding: 'Seeding',
      completed: 'Completed', errors: 'Errors'
    };
    let title = 'All downloads';
    let sub = '';
    if (state.view === 'torrents') {
      title = titles[state.filter] || 'Downloads';
      sub = `${c[state.filter] ?? c.all} torrent${(c[state.filter] ?? 0) === 1 ? '' : 's'} · ↓ ${speed(state.global.downloadSpeed)}`;
    } else if (state.view === 'discovery') {
      title = 'Discovery'; sub = 'Official, lawful torrent sources';
    } else if (state.view === 'rss') {
      title = 'RSS feeds'; sub = 'Auto-download new items';
    } else if (state.view === 'settings') {
      title = 'Settings'; sub = 'Engine, speed and behaviour';
    }
    $('#viewTitle').textContent = title;
    $('#viewSub').textContent = sub;
    $('#searchWrap').style.display = state.view === 'torrents' ? '' : 'none';
    updateEnginePill();
  }

  // ---------------------------------------------------------------- view switch
  function setView(view, filter = '') {
    state.view = view;
    if (filter) state.filter = filter;
    $$('.nav-item').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === view && (view !== 'torrents' || b.dataset.filter === state.filter));
    });
    const content = $('#content');
    content.innerHTML = '';
    rows.clear();
    chart = null;
    if (view !== 'torrents') {
      state.selected = null;
      const detail = $('#detail');
      detail.hidden = true;
      detail.innerHTML = '';
      document.body.classList.remove('has-detail');
    }
    if (view === 'torrents') renderTorrentsShell();
    else if (view === 'discovery') renderDiscovery();
    else if (view === 'rss') renderRss();
    else if (view === 'settings') renderSettings();
    updateChrome();
    if (view === 'torrents') { renderList(); renderDetail(); }
  }

  // ---------------------------------------------------------------- torrents view
  function renderTorrentsShell() {
    $('#content').innerHTML = `
      <div class="view" id="torrentsView">
        <div class="stats-card">
          <div>
            <div class="chart-legend">
              <span class="l-down"><i></i>Download</span>
              <span class="l-up"><i></i>Upload</span>
              <span class="faint" style="margin-left:auto">last 72s</span>
            </div>
            <div class="chart-wrap"><canvas id="chart"></canvas></div>
          </div>
          <div class="stat-grid">
            <div class="stat"><span>Downloading</span><b id="stDown">0</b><small id="stDownSub">torrents</small></div>
            <div class="stat"><span>Seeding</span><b id="stSeed">0</b><small>torrents</small></div>
            <div class="stat"><span>Speed limit</span><b id="stLimit">∞</b><small id="stLimitSub">unlimited</small></div>
            <div class="stat"><span>Turbo</span><b id="stTurbo">—</b><small id="stTurboSub">engine preset</small></div>
          </div>
        </div>

        <div class="toolbar">
          <div class="seg" id="seg">
            ${['all', 'downloading', 'seeding', 'completed', 'errors'].map((f) =>
              `<button data-filter="${f}" class="${state.filter === f ? 'active' : ''}">${f[0].toUpperCase() + f.slice(1)}</button>`
            ).join('')}
          </div>
          <div class="spacer"></div>
          <button class="btn ghost small" data-act="pauseAll">Pause all</button>
          <button class="btn ghost small" data-act="resumeAll">Resume all</button>
        </div>

        <div class="list" id="list"></div>
      </div>`;

    chart = new window.SpeedChart($('#chart'));
    // replay chart history so switching views doesn't wipe it
    for (let i = 0; i < state.history.down.length; i++) chart.push(state.history.down[i], state.history.up[i]);

    $('#seg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-filter]');
      if (!b) return;
      state.filter = b.dataset.filter;
      $$('#seg button').forEach((x) => x.classList.toggle('active', x === b));
      renderList();
      updateChrome();
    });

    $('[data-act="pauseAll"]').addEventListener('click', () => api.pauseAll().then(() => toast('info', 'All paused')));
    $('[data-act="resumeAll"]').addEventListener('click', () => api.resumeAll().then(() => toast('info', 'Resumed all')));
    $('#list').addEventListener('click', onListClick);
  }

  function updateStatsCard() {
    if (!$('#stDown')) return;
    const c = counts();
    $('#stDown').textContent = c.downloading;
    $('#stDownSub').textContent = `${speed(state.global.downloadSpeed)} down`;
    $('#stSeed').textContent = c.seeding;
    const lim = state.limits;
    const limited = lim.down > 0;
    $('#stLimit').textContent = limited ? speed(lim.down) : '∞';
    $('#stLimitSub').textContent = limited ? (lim.source || 'manual') : 'unlimited';
    const turbo = state.settings?.engine?.turbo;
    $('#stTurbo').textContent = turbo ? 'ON' : 'OFF';
    $('#stTurboSub').textContent = turbo ? 'max peers / no throttle' : 'conservative';
  }

  function filtered() {
    let list = state.torrents;
    switch (state.filter) {
      case 'downloading': list = list.filter((t) => t.status === 'active' && !t.done); break;
      case 'seeding': list = list.filter((t) => t.status === 'active' && t.done); break;
      case 'completed': list = list.filter((t) => t.status === 'complete' || t.done); break;
      case 'errors': list = list.filter((t) => t.status === 'error'); break;
      default: break;
    }
    if (state.query) {
      const q = state.query.toLowerCase();
      list = list.filter((t) => t.name.toLowerCase().includes(q));
    }
    return list;
  }

  function pillFor(t) {
    if (t.status === 'error') return ['error', 'Error'];
    if (t.status === 'paused') return ['paused', 'Paused'];
    if (t.status === 'waiting') return ['waiting', 'Queued'];
    if (t.status === 'complete' || (t.done && t.status !== 'active')) return ['complete', 'Done'];
    if (t.done) return ['seeding', 'Seeding'];
    if (t.totalLength === 0) return ['active', 'Metadata'];
    return ['active', 'Downloading'];
  }

  function createRow(t) {
    const el = document.createElement('div');
    el.className = 'row';
    el.dataset.gid = t.gid;
    el.innerHTML = `
      <div class="row-badge"></div>
      <div class="row-body">
        <div class="row-title"><span class="name"></span><span class="pill"></span></div>
        <div class="bar"><i></i></div>
        <div class="row-meta">
          <b class="size"></b><span>·</span><span class="peers"></span><span>·</span><span class="ratio"></span>
        </div>
      </div>
      <div class="row-speeds"><span class="dl">—</span><span class="ul">—</span></div>
      <div class="row-pct"><b>0%</b><small>—</small></div>
      <div class="row-act">
        <button class="btn icon" data-act="toggle" title="Pause / resume"></button>
        <button class="btn icon" data-act="remove" title="Remove"></button>
      </div>`;
    el._q = {
      badge: $('.row-badge', el), name: $('.name', el), pill: $('.pill', el), bar: $('.bar > i', el),
      size: $('.size', el), peers: $('.peers', el), ratio: $('.ratio', el),
      dl: $('.dl', el), ul: $('.ul', el), pct: $('.row-pct b', el), pctSub: $('.row-pct small', el),
      toggle: $('[data-act="toggle"]', el), remove: $('[data-act="remove"]', el)
    };
    return el;
  }

  function updateRow(el, t) {
    const q = el._q;
    el.className = `row status-${t.status}${state.selected === t.gid ? ' selected' : ''}`;
    q.name.textContent = t.name || t.gid;
    q.name.title = t.name || '';

    const [cls, label] = pillFor(t);
    q.pill.className = `pill ${cls}`;
    q.pill.textContent = label;

    q.badge.innerHTML = icon(
      t.status === 'error' ? 'alert' : t.status === 'complete' || (t.done && t.status !== 'active') ? 'check' : t.done ? 'seed' : 'download',
      18
    );

    q.bar.style.width = `${Math.max(0.4, t.progress * 100)}%`;
    q.bar.parentElement.classList.toggle('done', t.done);

    q.size.textContent = t.totalLength ? `${bytes(t.completedLength)} / ${bytes(t.totalLength)}` : bytes(t.completedLength);
    q.peers.textContent = `${t.connections} conn · ${t.seeders} seeds`;
    q.ratio.textContent = `ratio ${t.ratio.toFixed(2)}`;

    q.dl.textContent = t.downloadSpeed > 0 ? `↓ ${speed(t.downloadSpeed)}` : '↓ —';
    q.ul.textContent = t.uploadSpeed > 0 ? `↑ ${speed(t.uploadSpeed)}` : '↑ —';
    q.dl.classList.toggle('idle', t.downloadSpeed <= 0);
    q.ul.classList.toggle('idle', t.uploadSpeed <= 0);

    q.pct.textContent = t.totalLength ? pct(t.progress) : '—';
    q.pctSub.textContent = t.status === 'error'
      ? 'error'
      : t.done && t.status !== 'active'
        ? 'complete'
        : t.downloadSpeed > 0 ? eta(t.eta) : (t.status === 'paused' ? 'paused' : 'waiting');

    q.toggle.innerHTML = icon(t.status === 'active' ? 'pause' : 'play', 15);
    q.toggle.title = t.status === 'active' ? 'Pause' : 'Resume';
    q.remove.innerHTML = icon('trash', 15);
  }

  function renderList() {
    const listEl = $('#list');
    if (!listEl) return;
    const items = filtered();

    if (!items.length) {
      for (const [, row] of rows) row.remove();
      rows.clear();
      listEl.innerHTML = emptyState();
      listEl.querySelector('[data-act="add"]')?.addEventListener('click', () => openAddModal());
      return;
    }
    if ($('.empty', listEl)) listEl.innerHTML = '';

    const seen = new Set();
    for (const t of items) {
      let row = rows.get(t.gid);
      if (!row) { row = createRow(t); rows.set(t.gid, row); }
      updateRow(row, t);
      seen.add(t.gid);
      listEl.appendChild(row);
    }
    for (const [gid, row] of rows) {
      if (!seen.has(gid)) { row.remove(); rows.delete(gid); }
    }
  }

  function emptyState() {
    if (state.query) {
      return `<div class="empty"><div class="empty-ico">${icon('search', 24)}</div>
        <h3>No matches</h3><p>Nothing matches “${esc(state.query)}”.</p></div>`;
    }
    if (state.filter !== 'all') {
      return `<div class="empty"><div class="empty-ico">${icon('check', 24)}</div>
        <h3>Nothing here</h3><p>No torrents in this category right now.</p></div>`;
    }
    return `<div class="empty">
      <div class="empty-ico">${icon('bolt', 26)}</div>
      <h3>Drop a .torrent, or paste a magnet link</h3>
      <p>Volt is a BitTorrent client. Drag a .torrent file anywhere on this window, paste a magnet link,
         or add an HTTP mirror next to a torrent for multi-source downloads.</p>
      <button class="btn primary" data-act="add">${icon('plus', 16)} Add torrent</button>
    </div>`;
  }

  function onListClick(e) {
    const row = e.target.closest('.row');
    if (!row) return;
    const gid = row.dataset.gid;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'toggle') return toggleTorrent(gid);
    if (act === 'remove') return confirmRemove(gid);
    selectTorrent(gid);
  }

  async function toggleTorrent(gid) {
    const t = state.torrents.find((x) => x.gid === gid);
    if (!t) return;
    try {
      if (t.status === 'active') await api.pause(gid);
      else await api.resume(gid);
    } catch (err) { toast('err', err.message); }
  }

  async function confirmRemove(gid) {
    const t = state.torrents.find((x) => x.gid === gid);
    if (!t) return;
    const deleteData = window.confirm(`Remove “${t.name}”?\n\nOK = also delete downloaded files\nCancel = keep files`);
    try {
      await api.remove(gid, deleteData);
      if (state.selected === gid) { state.selected = null; renderDetail(); }
      toast('ok', deleteData ? 'Removed with files' : 'Removed from list');
    } catch (err) { toast('err', err.message); }
  }

  // ---------------------------------------------------------------- detail
  async function selectTorrent(gid) {
    state.selected = gid;
    state.detailTab = 'files';
    state.files = [];
    state.peers = [];
    renderList();
    await loadFiles(gid);
    renderDetail(true);
  }

  async function loadFiles(gid) {
    try {
      const files = await api.files(gid);
      state.files = (files || []).map((f) => ({
        index: Number(f.index),
        path: f.path,
        length: Number(f.length) || 0,
        selected: f.selected !== 'false'
      }));
    } catch { state.files = []; }
  }

  async function loadPeers(gid) {
    try { state.peers = await api.peers(gid) || []; } catch { state.peers = []; }
    state.lastPeers = Date.now();
  }

  function renderDetail(force = false) {
    const el = $('#detail');
    const t = state.torrents.find((x) => x.gid === state.selected);
    if (!t) { el.hidden = true; el.innerHTML = ''; el._sig = null; document.body.classList.remove('has-detail'); return; }
    el.hidden = false;
    document.body.classList.add('has-detail');

    const sig = [
      t.gid, t.status, Math.round(t.progress * 1000), Math.round(t.downloadSpeed / 4096),
      Math.round(t.uploadSpeed / 4096), t.connections, state.detailTab,
      state.files.length, state.peers.length, t.errorMessage || ''
    ].join('|');
    if (!force && el._sig === sig) return;
    el._sig = sig;

    const scrollTop = $('.detail-scroll', el)?.scrollTop || 0;
    const C = 2 * Math.PI * 40;
    const [cls, label] = pillFor(t);

    const kv = [
      ['Size', t.totalLength ? bytes(t.totalLength) : '—'],
      ['Downloaded', bytes(t.completedLength)],
      ['Uploaded', bytes(t.uploadLength)],
      ['Ratio', t.ratio.toFixed(2)],
      ['Peers', `${t.connections} / ${t.seeders} seeds`],
      ['Pieces', t.numPieces ? `${t.numPieces}` : '—']
    ];

    el.innerHTML = `
      <div class="detail-head">
        <div class="t">
          <h2 title="${esc(t.name)}">${esc(t.name)}</h2>
          <div style="display:flex;gap:8px;align-items:center">
            <span class="pill ${cls}">${label}</span>
            <span class="faint" style="font-size:11px">${t.status === 'error' ? esc(t.errorMessage || 'failed') : ''}</span>
          </div>
        </div>
        <button class="btn icon" data-close title="Close">${icon('x', 16)}</button>
      </div>
      <div class="detail-scroll">
        <div class="ring">
          <svg width="92" height="92" viewBox="0 0 92 92">
            <circle cx="46" cy="46" r="40" fill="none" stroke="var(--line)" stroke-width="7"/>
            <circle cx="46" cy="46" r="40" fill="none" stroke="url(#ringGrad)" stroke-width="7"
              stroke-linecap="round" stroke-dasharray="${C.toFixed(1)}"
              stroke-dashoffset="${(C * (1 - t.progress)).toFixed(1)}"/>
            <defs><linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#22d3ee"/>
            </linearGradient></defs>
          </svg>
          <div class="ring-txt">
            <b>${t.totalLength ? pct(t.progress) : '—'}</b>
            <span>${bytes(t.completedLength)} of ${t.totalLength ? bytes(t.totalLength) : '?'}</span>
            <span>${t.downloadSpeed > 0 ? `↓ ${speed(t.downloadSpeed)} · ${eta(t.eta)}` : (t.done ? 'complete' : 'idle')}</span>
          </div>
        </div>

        <div class="kv">
          ${kv.map(([k, v]) => `<div class="item"><span>${k}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="tabs">
          ${[['files', `Files (${state.files.length})`], ['peers', `Peers (${state.peers.length})`], ['trackers', `Trackers (${t.trackers.length})`]]
            .map(([id, lbl]) => `<button data-tab="${id}" class="${state.detailTab === id ? 'active' : ''}">${lbl}</button>`).join('')}
        </div>
        <div class="tab-body" id="tabBody"></div>
      </div>
      <div class="detail-foot">
        <button class="btn" data-act="toggle">${icon(t.status === 'active' ? 'pause' : 'play', 15)} ${t.status === 'active' ? 'Pause' : 'Resume'}</button>
        <button class="btn" data-act="limits" style="flex:0 0 44px" title="Per-torrent limits">${icon('sliders', 15)}</button>
        <button class="btn" data-act="folder">${icon('folder', 15)} Open</button>
        <button class="btn danger" data-act="remove" style="flex:0 0 44px">${icon('trash', 15)}</button>
      </div>`;

    renderTabBody(t);

    $('.detail-scroll', el).scrollTop = scrollTop;
    $('[data-close]', el).addEventListener('click', () => { state.selected = null; renderList(); renderDetail(); });
    $$('.tabs button', el).forEach((b) => b.addEventListener('click', async () => {
      state.detailTab = b.dataset.tab;
      $$('.tabs button', el).forEach((x) => x.classList.toggle('active', x === b));
      if (state.detailTab === 'peers') await loadPeers(t.gid);
      if (state.detailTab === 'files' && !state.files.length) await loadFiles(t.gid);
      el._sig = null;
      renderDetail(true);
    }));
    $('[data-act="toggle"]', el).addEventListener('click', () => toggleTorrent(t.gid));
    $('[data-act="folder"]', el).addEventListener('click', () => api.openPath(t.dir));
    $('[data-act="limits"]', el).addEventListener('click', () => openTorrentLimits(t.gid));
    $('[data-act="remove"]', el).addEventListener('click', () => confirmRemove(t.gid));
  }

  function renderTabBody(t) {
    const body = $('#tabBody');
    if (!body) return;

    if (state.detailTab === 'files') {
      if (!state.files.length) { body.innerHTML = `<p class="faint" style="font-size:12px">No file list yet.</p>`; return; }
      body.innerHTML = `<div class="files">${state.files.map((f) => {
        const rel = f.path.replace(/\\/g, '/').split('/').slice(-2).join('/');
        return `<label class="file-row ${f.selected ? '' : 'off'}">
          <input type="checkbox" data-index="${f.index}" ${f.selected ? 'checked' : ''}>
          <span class="fname" title="${esc(f.path)}">${esc(rel)}</span>
          <span class="fsize">${bytes(f.length)}</span>
        </label>`;
      }).join('')}</div>`;
      $$('input[type="checkbox"]', body).forEach((cb) => cb.addEventListener('change', async () => {
        const indices = $$('input[type="checkbox"]', body).filter((x) => x.checked).map((x) => Number(x.dataset.index));
        try {
          await api.selectFiles(t.gid, indices);
          state.files.forEach((f) => { f.selected = indices.includes(f.index); });
          toast('ok', 'File selection updated');
          renderDetail(true);
        } catch (err) { toast('err', err.message); }
      }));
      return;
    }

    if (state.detailTab === 'peers') {
      if (!state.peers.length) {
        body.innerHTML = `<p class="faint" style="font-size:12px">No peers connected yet.</p>`;
        return;
      }
      body.innerHTML = `<table class="peers">
        <thead><tr><th>Peer</th><th>↓</th><th>↑</th><th>Seed</th></tr></thead>
        <tbody>${state.peers.slice(0, 60).map((p) => `
          <tr>
            <td class="ip">${esc(p.ip)}:${esc(p.port)}</td>
            <td>${Number(p.downloadSpeed) > 0 ? speed(p.downloadSpeed) : '—'}</td>
            <td>${Number(p.uploadSpeed) > 0 ? speed(p.uploadSpeed) : '—'}</td>
            <td class="${p.seeder === 'true' ? 'ok' : 'no'}">${p.seeder === 'true' ? '●' : '—'}</td>
          </tr>`).join('')}</tbody></table>`;
      return;
    }

    if (state.detailTab === 'trackers') {
      if (!t.trackers.length) { body.innerHTML = `<p class="faint" style="font-size:12px">No trackers. This torrent is using DHT / PEX only.</p>`; return; }
      body.innerHTML = `<div class="trackers">${t.trackers.map((tr) => {
        const proto = (tr.split(':')[0] || '').toUpperCase();
        return `<div class="tracker"><span class="proto">${esc(proto)}</span><span>${esc(tr.replace(/^[a-z]+:\/\//, ''))}</span></div>`;
      }).join('')}</div>`;
    }
  }

  // ---------------------------------------------------------------- discovery
  const SOURCES = [
    { name: 'Ubuntu', tag: 'Linux distro', page: 'https://ubuntu.com/download/alternative-downloads', desc: 'Official Ubuntu ISOs with torrent download links for every release and flavour.' },
    { name: 'Debian', tag: 'Linux distro', page: 'https://www.debian.org/CD/torrent-cd/', desc: 'All Debian CD and DVD images, seeded by the project itself.' },
    { name: 'Fedora', tag: 'Linux distro', page: 'https://torrents.fedoraproject.org/', desc: 'Fedora Workstation, Server and spins via the official torrent tracker.' },
    { name: 'Arch Linux', tag: 'Linux distro', page: 'https://archlinux.org/download/', desc: 'Rolling release ISO with magnet links on every mirror page.' },
    { name: 'Linux Mint', tag: 'Linux distro', page: 'https://linuxmint.com/download.php', desc: 'Mint ISOs distributed by torrent alongside direct mirrors.' },
    { name: 'openSUSE', tag: 'Linux distro', page: 'https://get.opensuse.org/', desc: 'Leap and Tumbleweed images, torrents available on the download pages.' },
    { name: 'Blender Open Movies', tag: 'Creative commons', page: 'https://www.blender.org/download/demo-files/', desc: 'Open movies and asset packs released under Creative Commons.' },
    { name: 'Internet Archive', tag: 'Public domain', page: 'https://archive.org/details/feature_films', desc: 'Public-domain films and audio; every item page offers a .torrent.' },
    { name: 'Wikimedia Commons', tag: 'Free media', page: 'https://commons.wikimedia.org/', desc: 'Freely licensed media used to build offline mirrors.' },
    { name: 'OpenStreetMap Planet', tag: 'Open data', page: 'https://planet.openstreetmap.org/', desc: 'The full OSM planet dump, distributed as a torrent for mirrors.' }
  ];

  const LIB_CHIPS = [
    ['films', 'Feature films'],
    ['silent', 'Silent films'],
    ['tv', 'Classic TV'],
    ['audio', 'Live music'],
    ['audiobooks', 'Audiobooks'],
    ['books', 'Books'],
    ['software', 'Software'],
    ['nasa', 'NASA'],
    ['all', 'Everything']
  ];

  function renderLibraryResults() {
    const results = $('#libResults');
    const meta = $('#libMeta');
    const pager = $('#libPager');
    if (!results) return;

    const { items, total, page } = state.lib;
    const pages = Math.max(1, Math.ceil(total / 12));

    if (!items.length) {
      results.innerHTML = `<p class="faint" style="font-size:12px">No results.</p>`;
    } else {
      results.innerHTML = items.map((it) => `
        <div class="disc-card">
          <div class="top">
            <div class="logo">${icon(it.mediatype === 'audio' || it.mediatype === 'etree' ? 'rss' : it.mediatype === 'software' ? 'sliders' : 'file', 17)}</div>
            <div style="min-width:0">
              <h4 class="lib-title" title="${esc(it.title)}">${esc(it.title)}</h4>
              <div class="tag">${esc(it.year || '—')} · ${esc(it.mediatype || 'item')}</div>
            </div>
          </div>
          <p>${esc(it.creator || 'Internet Archive')} · ${Number(it.downloads).toLocaleString()} downloads</p>
          <div class="actions">
            <button class="btn small" data-add="${esc(it.torrentUrl)}">${icon('plus', 13)} Add torrent</button>
            <button class="btn small ghost" data-open="${esc(it.detailsUrl)}">${icon('external', 13)} Page</button>
          </div>
        </div>`).join('');

      $$('[data-add]', results).forEach((b) => b.addEventListener('click', async () => {
        const btn = b;
        btn.disabled = true;
        btn.innerHTML = `<span class="spinner"></span>`;
        try {
          await api.add({ kind: 'link', value: btn.dataset.add });
          toast('ok', 'Added to downloads');
          btn.innerHTML = `${icon('check', 13)} Added`;
        } catch (err) {
          toast('err', err.message);
          btn.disabled = false;
          btn.innerHTML = `${icon('plus', 13)} Add torrent`;
        }
      }));
      $$('[data-open]', results).forEach((b) => b.addEventListener('click', () => api.openExternal(b.dataset.open)));
    }

    meta.textContent = `${total.toLocaleString()} items · page ${page} of ${pages.toLocaleString()}`;
    pager.style.display = total > 12 ? '' : 'none';
    $('#libPageInfo').textContent = `Showing ${((page - 1) * 12 + 1).toLocaleString()}–${Math.min(page * 12, total).toLocaleString()}`;
    $('#libPrev').disabled = page <= 1;
    $('#libNext').disabled = page >= pages;
  }

  async function searchLibrary(page = 1) {
    const input = $('#libQ');
    if (input) state.lib.query = input.value.trim();
    state.lib.page = page;
    const meta = $('#libMeta');
    if (meta) meta.innerHTML = `<span class="spinner"></span> Searching archive.org…`;
    try {
      const res = await api.archiveSearch({
        query: state.lib.query,
        collection: state.lib.collection,
        page,
        rows: 12
      });
      state.lib.total = res.total;
      state.lib.items = res.items;
      state.lib.page = page;
      renderLibraryResults();
    } catch (err) {
      if (meta) meta.textContent = `Search failed: ${err.message}`;
    }
  }

  function renderDiscovery() {
    $('#content').innerHTML = `
      <div class="view">
        <div class="disc-hero">
          <h2>${icon('bolt', 20)} Start from a legitimate source</h2>
          <p>Paste a magnet link or a <b>.torrent</b> URL below. To go faster than the swarm allows,
             add HTTP mirrors of the same file on the next lines — Volt verifies every block against the
             torrent's hashes, so mixed torrent + HTTP downloads are safe.</p>
          <div class="disc-add">
            <input id="discInput" type="text" placeholder="magnet:?xt=… or https://…/file.iso.torrent" spellcheck="false" />
            <button class="btn primary" id="discAdd">${icon('plus', 15)} Add</button>
          </div>
        </div>

        <div class="card" style="margin-bottom:16px">
          <h3>${icon('search', 16)} Library <span class="badge-soft">Internet Archive</span></h3>
          <p>Millions of public-domain and Creative-Commons items — films, live music, audiobooks, books,
             software, NASA footage — each with its own .torrent. The Archive hosts the files itself.</p>
          <div class="disc-add" style="max-width:none">
            <input id="libQ" type="text" placeholder="Search titles, e.g. chaplin, jazz, NASA, apollo…" spellcheck="false" value="${esc(state.lib.query)}" />
            <button class="btn primary" id="libSearch">${icon('search', 15)} Search</button>
          </div>
          <div class="seg" id="libChips" style="margin-top:12px;flex-wrap:wrap">
            ${LIB_CHIPS.map(([id, label]) => `<button data-col="${id}" class="${state.lib.collection === id ? 'active' : ''}">${label}</button>`).join('')}
          </div>
          <div id="libMeta" class="faint" style="font-size:11.5px;margin-top:10px"></div>
          <div class="cards" id="libResults" style="margin-top:12px"></div>
          <div class="toolbar" id="libPager" style="margin-top:12px;display:none">
            <span class="faint" id="libPageInfo" style="font-size:11.5px"></span>
            <div class="spacer"></div>
            <button class="btn small" id="libPrev">← Prev</button>
            <button class="btn small" id="libNext">Next →</button>
          </div>
        </div>

        <div class="cards">
          ${SOURCES.map((s, i) => `
            <div class="disc-card">
              <div class="top">
                <div class="logo">${icon(i % 2 ? 'file' : 'shield', 17)}</div>
                <div><h4>${esc(s.name)}</h4><div class="tag">${esc(s.tag)}</div></div>
              </div>
              <p>${esc(s.desc)}</p>
              <div class="actions">
                <button class="btn small" data-page="${esc(s.page)}">${icon('external', 13)} Official page</button>
              </div>
            </div>`).join('')}
        </div>

        <div class="legal-note">
          ${icon('alert', 16)}
          <div>Volt ships no indexer and no content. It only speaks BitTorrent. Use it for material you have
          the right to download — Linux images, public-domain media, open datasets, your own builds.</div>
        </div>
      </div>`;

    const add = async () => {
      const value = $('#discInput').value.trim();
      if (!value) return;
      try {
        await api.add({ kind: 'link', value });
        $('#discInput').value = '';
        toast('ok', 'Added to downloads');
        setView('torrents', 'all');
      } catch (err) { toast('err', err.message); }
    };
    $('#discAdd').addEventListener('click', add);
    $('#discInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    $$('[data-page]').forEach((b) => b.addEventListener('click', () => api.openExternal(b.dataset.page)));

    // ---- Internet Archive library ----
    $('#libSearch').addEventListener('click', () => searchLibrary(1));
    $('#libQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchLibrary(1); });
    $('#libChips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-col]');
      if (!b) return;
      state.lib.collection = b.dataset.col;
      $$('#libChips button').forEach((x) => x.classList.toggle('active', x === b));
      searchLibrary(1);
    });
    $('#libPrev').addEventListener('click', () => searchLibrary(Math.max(1, state.lib.page - 1)));
    $('#libNext').addEventListener('click', () => searchLibrary(state.lib.page + 1));

    if (state.lib.items.length) renderLibraryResults();
    else searchLibrary(1);
  }

  // ---------------------------------------------------------------- rss
  function renderRss() {
    const s = state.settings.rss;
    $('#content').innerHTML = `
      <div class="view">
        <div class="card" style="margin-bottom:14px">
          <h3>${icon('rss', 16)} Add a feed</h3>
          <p>Point at any RSS/Atom feed. Items whose links are magnets or .torrent files get added automatically
             when they match your filters.</p>
          <div class="grid3">
            <div class="field" style="grid-column:span 2;margin:0">
              <label>Feed URL</label>
              <input id="rssUrl" type="text" placeholder="https://example.org/feed.xml" spellcheck="false" />
            </div>
            <div class="field" style="margin:0">
              <label>Auto-download</label>
              <label class="switch"><input id="rssAuto" type="checkbox" checked><span class="track"></span><span class="sw-label">Enabled</span></label>
            </div>
            <div class="field" style="margin:0"><label>Include regex</label><input id="rssInc" type="text" placeholder="amd64|iso" spellcheck="false" /></div>
            <div class="field" style="margin:0"><label>Exclude regex</label><input id="rssExc" type="text" placeholder="beta|rc" spellcheck="false" /></div>
            <div class="field" style="margin:0;align-self:end"><button class="btn primary" id="rssAdd" style="width:100%">${icon('plus', 15)} Add feed</button></div>
          </div>
        </div>

        <div class="card">
          <h3 style="display:flex">
            ${icon('clock', 16)} Feeds
            <span style="margin-left:auto;display:flex;gap:8px">
              <label class="switch"><input id="rssEnabled" type="checkbox" ${s.enabled ? 'checked' : ''}><span class="track"></span><span class="sw-label">Auto-check every ${s.intervalMin}m</span></label>
              <button class="btn small" id="rssCheck">Check now</button>
            </span>
          </h3>
          <div id="feedList"></div>
        </div>
      </div>`;

    renderFeedList();

    $('#rssAdd').addEventListener('click', async () => {
      const url = $('#rssUrl').value.trim();
      if (!url) return toast('err', 'Feed URL required');
      const feeds = [...state.settings.rss.feeds, {
        url,
        auto: $('#rssAuto').checked,
        include: $('#rssInc').value.trim(),
        exclude: $('#rssExc').value.trim(),
        seen: [],
        enabled: true
      }];
      await saveSettings({ rss: { ...state.settings.rss, feeds } });
      toast('ok', 'Feed added');
      renderRss();
    });

    $('#rssEnabled').addEventListener('change', async (e) => {
      await saveSettings({ rss: { ...state.settings.rss, enabled: e.target.checked } });
      toast('info', e.target.checked ? 'RSS auto-check on' : 'RSS auto-check off');
    });

    $('#rssCheck').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.innerHTML = `<span class="spinner"></span> Checking`;
      try {
        const res = await api.checkRss();
        toast('ok', `Checked ${res.checked ?? 0} feed(s), added ${res.added ?? 0}`);
        renderRss();
      } catch (err) { toast('err', err.message); }
    });
  }

  function renderFeedList() {
    const feeds = state.settings.rss.feeds || [];
    const host = $('#feedList');
    if (!feeds.length) {
      host.innerHTML = `<p class="faint" style="font-size:12px;margin:8px 0 0">No feeds yet.</p>`;
      return;
    }
    host.innerHTML = feeds.map((f, i) => `
      <div class="feed" style="grid-template-columns:1fr auto auto auto">
        <div>
          <div class="url">${esc(f.url)}</div>
          <div class="meta">
            ${f.include ? `include: <code>${esc(f.include)}</code> ` : ''}
            ${f.exclude ? `exclude: <code>${esc(f.exclude)}</code> ` : ''}
            ${f.lastCheck ? `· checked ${new Date(f.lastCheck).toLocaleTimeString()}` : '· not checked yet'}
            ${f.lastError ? `<span class="err">· ${esc(f.lastError)}</span>` : ''}
          </div>
        </div>
        <label class="switch"><input type="checkbox" data-auto="${i}" ${f.auto !== false ? 'checked' : ''}><span class="track"></span><span class="sw-label">auto</span></label>
        <button class="btn small ghost" data-check="${i}">Check</button>
        <button class="btn icon" data-del="${i}" title="Delete">${icon('trash', 15)}</button>
      </div>`).join('');

    $$('[data-auto]').forEach((el) => el.addEventListener('change', async () => {
      const feeds = state.settings.rss.feeds;
      feeds[Number(el.dataset.auto)].auto = el.checked;
      await saveSettings({ rss: { ...state.settings.rss, feeds } });
    }));
    $$('[data-check]').forEach((el) => el.addEventListener('click', async () => {
      const feed = state.settings.rss.feeds[Number(el.dataset.check)];
      try {
        const res = await api.checkRss(feed.url);
        toast('ok', `${res.items.length} items in feed`);
      } catch (err) { toast('err', err.message); }
    }));
    $$('[data-del]').forEach((el) => el.addEventListener('click', async () => {
      const feeds = state.settings.rss.feeds.filter((_, i) => i !== Number(el.dataset.del));
      await saveSettings({ rss: { ...state.settings.rss, feeds } });
      renderRss();
    }));
  }

  // ---------------------------------------------------------------- settings
  const kbVal = (bps) => Math.round((Number(bps) || 0) / 1024);

  function renderSettings() {
    const s = state.settings;
    const e = s.engine;
    $('#content').innerHTML = `
      <div class="view">
        <div class="settings-bar">
          <span class="faint" style="font-size:12px">${icon('shield', 14)} Changes to engine settings restart the download engine briefly.</span>
          <div class="spacer"></div>
          <button class="btn" id="btnTheme">${icon('star', 15)} Theme: ${s.theme === 'light' ? 'Light' : 'Dark'}</button>
          <button class="btn primary" id="btnSave">${icon('check', 15)} Save</button>
        </div>

        <div class="settings-grid">
          <div class="card">
            <h3>${icon('bolt', 16)} Performance ${s.engine.turbo ? '<span class="pill turbo">TURBO</span>' : ''}</h3>
            <p>Turbo raises peer counts, splits and pipelining for fast links. It never caps your upload — capping upload caps your download.</p>
            <label class="switch" style="margin-bottom:12px">
              <input id="s-turbo" type="checkbox" ${e.turbo ? 'checked' : ''}><span class="track"></span>
              <span><span class="sw-label">Turbo preset</span><br><span class="sw-sub">200 peers/torrent, 16 splits, 16 connections/server</span></span>
            </label>
            <div class="grid3">
              <div class="field"><label>Max peers / torrent</label><input id="s-peers" type="number" min="20" max="2000" value="${e.btMaxPeers}" /></div>
              <div class="field"><label>Splits per file</label><input id="s-split" type="number" min="1" max="64" value="${e.split}" /></div>
              <div class="field"><label>Connections / server</label><input id="s-conn" type="number" min="1" max="32" value="${e.maxConnPerServer}" /></div>
              <div class="field"><label>Active downloads</label><input id="s-active" type="number" min="1" max="50" value="${e.maxConcurrent}" /></div>
              <div class="field"><label>Listen port</label><input id="s-port" type="text" value="${esc(e.listenPort)}" /></div>
              <div class="field"><label>File allocation</label>
                <select id="s-alloc">
                  ${['none', 'prealloc', 'trunc', 'falloc'].map((v) => `<option value="${v}" ${e.fileAllocation === v ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
              </div>
            </div>
          </div>

          <div class="card">
            <h3>${icon('gauge', 16)} Speed</h3>
            <p>0 means unlimited. Leave upload unlimited unless your line really needs it.</p>
            <div class="grid2">
              <div class="field"><label>Global download limit</label>
                <div class="unit-input"><input id="s-down" type="number" min="0" value="${kbVal(s.limits.down)}" /><span class="unit">KB/s</span></div>
              </div>
              <div class="field"><label>Global upload limit</label>
                <div class="unit-input"><input id="s-up" type="number" min="0" value="${kbVal(s.limits.up)}" /><span class="unit">KB/s</span></div>
              </div>
            </div>
            <div class="divider"></div>
            <label class="switch" style="margin-bottom:12px">
              <input id="s-sched" type="checkbox" ${s.scheduler.enabled ? 'checked' : ''}><span class="track"></span>
              <span><span class="sw-label">Speed scheduler</span><br><span class="sw-sub">Different limits for day and night</span></span>
            </label>
            <div class="grid2">
              <div class="field"><label>Day window</label>
                <div class="row2">
                  <input id="s-dayStart" type="text" value="${esc(s.scheduler.day.start)}" placeholder="08:00" />
                  <input id="s-dayEnd" type="text" value="${esc(s.scheduler.day.end)}" placeholder="23:00" />
                </div>
                <span class="hint">Down / up KB/s</span>
                <div class="row2">
                  <input id="s-dayDown" type="number" min="0" value="${kbVal(s.scheduler.day.down)}" />
                  <input id="s-dayUp" type="number" min="0" value="${kbVal(s.scheduler.day.up)}" />
                </div>
              </div>
              <div class="field"><label>Night window</label>
                <div class="row2">
                  <input id="s-nightStart" type="text" value="${esc(s.scheduler.night.start)}" placeholder="23:00" />
                  <input id="s-nightEnd" type="text" value="${esc(s.scheduler.night.end)}" placeholder="08:00" />
                </div>
                <span class="hint">Down / up KB/s</span>
                <div class="row2">
                  <input id="s-nightDown" type="number" min="0" value="${kbVal(s.scheduler.night.down)}" />
                  <input id="s-nightUp" type="number" min="0" value="${kbVal(s.scheduler.night.up)}" />
                </div>
              </div>
            </div>
          </div>

          <div class="card">
            <h3>${icon('folder', 16)} Downloads</h3>
            <div class="field"><label>Save to</label>
              <div class="row2">
                <input id="s-dir" type="text" value="${esc(s.downloadDir)}" />
                <button class="btn" id="btnBrowse">Browse</button>
              </div>
            </div>
            <div class="grid2">
              <div class="field"><label>Seed ratio</label><input id="s-ratio" type="number" min="0" step="0.1" value="${e.seedRatio}" /><span class="hint">Stop seeding at this ratio (0 = never stop)</span></div>
              <div class="field"><label>Seed time (minutes)</label><input id="s-seedtime" type="number" min="0" value="${e.seedTime}" /><span class="hint">Stop after this long (0 = no limit)</span></div>
            </div>
            <div class="divider"></div>
            <label class="switch" style="margin-bottom:10px"><input id="s-trackers" type="checkbox" ${s.addTrackers ? 'checked' : ''}><span class="track"></span><span class="sw-label">Append public trackers to new torrents</span></label>
            <label class="switch" style="margin-bottom:10px"><input id="s-notify" type="checkbox" ${s.notifyOnComplete ? 'checked' : ''}><span class="track"></span><span class="sw-label">Notify when a download completes</span></label>
            <label class="switch" style="margin-bottom:10px"><input id="s-clip" type="checkbox" ${s.clipboardWatch ? 'checked' : ''}><span class="track"></span><span class="sw-label">Offer to add magnets copied to clipboard</span></label>
            <label class="switch" style="margin-bottom:10px"><input id="s-sleep" type="checkbox" ${s.preventSleep ? 'checked' : ''}><span class="track"></span><span class="sw-label">Prevent sleep while transferring</span></label>
            <label class="switch"><input id="s-tray" type="checkbox" ${s.minToTray ? 'checked' : ''}><span class="track"></span><span class="sw-label">Close to tray instead of quitting</span></label>
          </div>

          <div class="card">
            <h3>${icon('refresh', 16)} Watch folder</h3>
            <p>Any .torrent dropped into this folder is added automatically, then the file is cleaned up.</p>
            <label class="switch" style="margin-bottom:12px"><input id="s-watch" type="checkbox" ${s.watch.enabled ? 'checked' : ''}><span class="track"></span><span class="sw-label">Enable watch folder</span></label>
            <div class="row2">
              <input id="s-watchDir" type="text" value="${esc(s.watch.folder || '')}" placeholder="C:\\Users\\you\\Torrents\\watch" />
              <button class="btn" id="btnWatchBrowse">Browse</button>
            </div>
          </div>

          <div class="card">
            <h3>${icon('shield', 16)} Network</h3>
            <div class="grid2">
              <div class="field"><label>DHT</label><label class="switch"><input id="s-dht" type="checkbox" ${e.dht ? 'checked' : ''}><span class="track"></span><span class="sw-label">Enabled</span></label></div>
              <div class="field"><label>IPv6 DHT</label><label class="switch"><input id="s-dht6" type="checkbox" ${e.dht6 ? 'checked' : ''}><span class="track"></span><span class="sw-label">Enabled</span></label></div>
              <div class="field"><label>Local peer discovery</label><label class="switch"><input id="s-lpd" type="checkbox" ${e.lpd ? 'checked' : ''}><span class="track"></span><span class="sw-label">Enabled</span></label></div>
              <div class="field"><label>HTTP proxy</label><input id="s-proxy" type="text" value="${esc(e.proxy || '')}" placeholder="http://127.0.0.1:8080" /></div>
            </div>
            <p style="margin-top:10px">For a VPN, use a system-wide tunnel (WireGuard/OpenVPN); the engine then follows it automatically.
              Volt's proxy field is for HTTP CONNECT proxies.</p>
          </div>

          <div class="card">
            <h3>${icon('wifi', 16)} Diagnostics</h3>
            <div class="grid2">
              <div class="stat"><span>Engine</span><b>${state.engine.ready ? 'Running' : 'Stopped'}</b><small>aria2 ${esc(state.engine.version || '?')}</small></div>
              <div class="stat"><span>RPC port</span><b>${state.engine.port || '—'}</b><small>localhost only</small></div>
            </div>
            <div class="row2" style="margin-top:12px">
              <button class="btn" id="btnRestart">Restart engine</button>
              <button class="btn" id="btnLogs">Open log folder</button>
            </div>
          </div>
        </div>
      </div>`;

    $('#btnTheme').addEventListener('click', async () => {
      const theme = state.settings.theme === 'light' ? 'dark' : 'light';
      state.settings.theme = theme;
      applyTheme();
      await api.saveSettings({ theme });
      renderSettings();
    });

    $('#btnBrowse').addEventListener('click', async () => {
      const dir = await api.pickFolder();
      if (dir) $('#s-dir').value = dir;
    });
    $('#btnWatchBrowse').addEventListener('click', async () => {
      const dir = await api.pickFolder();
      if (dir) $('#s-watchDir').value = dir;
    });
    $('#btnRestart').addEventListener('click', async () => {
      try { await api.restartEngine(); toast('ok', 'Engine restarted'); } catch (err) { toast('err', err.message); }
    });
    $('#btnLogs').addEventListener('click', () => api.openPath(state.paths.userData));

    $('#s-turbo').addEventListener('change', (ev) => {
      if (ev.target.checked) {
        $('#s-peers').value = 200; $('#s-split').value = 16; $('#s-conn').value = 16; $('#s-active').value = 5;
      } else {
        $('#s-peers').value = 60; $('#s-split').value = 4; $('#s-conn').value = 4; $('#s-active').value = 3;
      }
    });

    $('#btnSave').addEventListener('click', saveSettingsFromForm);
  }

  function readNum(id, fallback = 0) {
    const v = Number($(id).value);
    return Number.isFinite(v) ? v : fallback;
  }

  async function saveSettingsFromForm() {
    const patch = {
      downloadDir: $('#s-dir').value.trim() || state.paths.downloads,
      theme: state.settings.theme,
      engine: {
        turbo: $('#s-turbo').checked,
        btMaxPeers: readNum('#s-peers', 200),
        split: readNum('#s-split', 16),
        maxConnPerServer: readNum('#s-conn', 16),
        maxConcurrent: readNum('#s-active', 5),
        listenPort: $('#s-port').value.trim() || '6881-6999',
        fileAllocation: $('#s-alloc').value,
        seedRatio: readNum('#s-ratio', 1),
        seedTime: readNum('#s-seedtime', 0),
        dht: $('#s-dht').checked,
        dht6: $('#s-dht6').checked,
        lpd: $('#s-lpd').checked,
        proxy: $('#s-proxy').value.trim()
      },
      limits: { down: readNum('#s-down') * 1024, up: readNum('#s-up') * 1024 },
      scheduler: {
        enabled: $('#s-sched').checked,
        day: { start: $('#s-dayStart').value.trim(), end: $('#s-dayEnd').value.trim(), down: readNum('#s-dayDown') * 1024, up: readNum('#s-dayUp') * 1024 },
        night: { start: $('#s-nightStart').value.trim(), end: $('#s-nightEnd').value.trim(), down: readNum('#s-nightDown') * 1024, up: readNum('#s-nightUp') * 1024 }
      },
      addTrackers: $('#s-trackers').checked,
      notifyOnComplete: $('#s-notify').checked,
      clipboardWatch: $('#s-clip').checked,
      preventSleep: $('#s-sleep').checked,
      minToTray: $('#s-tray').checked,
      watch: { enabled: $('#s-watch').checked, folder: $('#s-watchDir').value.trim() }
    };
    try {
      await saveSettings(patch);
      toast('ok', 'Settings saved');
    } catch (err) { toast('err', err.message); }
  }

  async function saveSettings(patch) {
    const saved = await api.saveSettings(patch);
    state.settings = saved;
    applyTheme();
    updateChrome();
    return saved;
  }

  // ---------------------------------------------------------------- add modal
  function openAddModal(prefill = '') {
    const overlay = $('#overlay');
    const sheet = $('#sheet');
    sheet.className = 'sheet';
    sheet.innerHTML = `
      <div class="sheet-head">
        <div>
          <h2>Add torrent</h2>
          <div class="sub">Magnet, .torrent URL or local file</div>
        </div>
        <button class="btn icon" id="mClose">${icon('x', 16)}</button>
      </div>
      <div class="sheet-body">
        <div class="tabs-line" id="mTabs">
          <button data-mode="link" class="active">${icon('link', 14)} Link / magnet</button>
          <button data-mode="file">${icon('file', 14)} .torrent file</button>
        </div>

        <div id="modeLink">
          <div class="field">
            <label>Torrent</label>
            <textarea id="mValue" placeholder="magnet:?xt=urn:btih:…&#10;https://releases.ubuntu.com/…/image.iso.torrent" spellcheck="false">${esc(prefill)}</textarea>
            <span class="hint">First line: the torrent. Following lines: optional HTTP mirrors of the same file (multi-source mode).</span>
          </div>
        </div>

        <div id="modeFile" class="hidden">
          <div class="dropzone" id="mDrop">
            <div class="dz-ico">${icon('file', 26)}</div>
            <b>Drop a .torrent here</b>
            <p>or click to choose a file</p>
          </div>
          <div class="field" style="margin-top:12px">
            <label>Mirrors (optional, one per line)</label>
            <textarea id="mMirrors" placeholder="https://mirror.example/file.iso" spellcheck="false"></textarea>
            <span class="hint">Volt downloads from the swarm and the mirrors at once, verifying every block.</span>
          </div>
        </div>

        <div class="divider"></div>
        <div class="grid2">
          <div class="field" style="margin:0">
            <label>Save to</label>
            <div class="row2">
              <input id="mDir" type="text" value="${esc(state.settings.downloadDir)}" />
              <button class="btn" id="mBrowse">${icon('folder', 15)}</button>
            </div>
          </div>
          <div class="field" style="margin:0">
            <label>Options</label>
            <label class="switch" style="height:38px"><input id="mPaused" type="checkbox"><span class="track"></span><span class="sw-label">Add paused</span></label>
          </div>
        </div>

        <div class="legal-note" style="margin-top:14px">
          ${icon('bolt', 15)}
          <div>Tip: for anything with an official HTTP mirror (Linux images, open datasets), put the mirror
          URLs on the lines after the torrent — that is where the “lightning” comes from.</div>
        </div>
      </div>
      <div class="sheet-foot">
        <span class="faint" id="mStatus" style="font-size:11.5px"></span>
        <div class="spacer"></div>
        <button class="btn ghost" id="mCancel">Cancel</button>
        <button class="btn primary" id="mAdd">${icon('bolt', 15)} Add torrent</button>
      </div>`;

    let mode = 'link';
    let pickedFile = null;

    const close = () => { overlay.hidden = true; sheet.innerHTML = ''; };
    $('#mClose').addEventListener('click', close);
    $('#mCancel').addEventListener('click', close);
    overlay.onclick = (e) => { if (e.target === overlay) close(); };

    $$('#mTabs button').forEach((b) => b.addEventListener('click', () => {
      mode = b.dataset.mode;
      $$('#mTabs button').forEach((x) => x.classList.toggle('active', x === b));
      $('#modeLink').classList.toggle('hidden', mode !== 'link');
      $('#modeFile').classList.toggle('hidden', mode !== 'file');
    }));

    const drop = $('#mDrop');
    const chooseFile = async () => {
      const files = await api.pickTorrent();
      if (files.length) {
        pickedFile = files[0];
        drop.innerHTML = `<div class="dz-ico">${icon('check', 26)}</div><b>${esc(pickedFile.split(/[\\/]/).pop())}</b><p>${esc(pickedFile)}</p>`;
      }
    };
    drop.addEventListener('click', chooseFile);
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('drag');
      const f = e.dataTransfer.files[0];
      if (!f) return;
      pickedFile = f.path || '';
      drop.innerHTML = `<div class="dz-ico">${icon('check', 26)}</div><b>${esc(f.name)}</b><p>${esc(pickedFile)}</p>`;
    });

    $('#mBrowse').addEventListener('click', async () => {
      const dir = await api.pickFolder();
      if (dir) $('#mDir').value = dir;
    });

    $('#mAdd').addEventListener('click', async () => {
      const btn = $('#mAdd');
      const status = $('#mStatus');
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner"></span> Adding…`;
      try {
        const dir = $('#mDir').value.trim();
        const paused = $('#mPaused').checked;
        let payload;
        if (mode === 'file') {
          if (!pickedFile) throw new Error('Choose a .torrent file first');
          const mirrors = $('#mMirrors').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
          payload = { kind: 'file', value: pickedFile, mirrors, paused, dir };
        } else {
          const lines = $('#mValue').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
          if (!lines.length) throw new Error('Paste a magnet or .torrent URL');
          payload = { kind: 'link', value: lines[0], mirrors: lines.slice(1), paused, dir };
        }
        await api.add(payload);
        close();
        toast('ok', 'Torrent added');
        if (state.view !== 'torrents') setView('torrents', 'all');
      } catch (err) {
        status.textContent = err.message;
        status.style.color = 'var(--bad)';
        btn.disabled = false;
        btn.innerHTML = `${icon('bolt', 15)} Add torrent`;
      }
    });

    overlay.hidden = false;
    setTimeout(() => $('#mValue')?.focus(), 60);
  }

  async function openTorrentLimits(gid) {
    const t = state.torrents.find((x) => x.gid === gid);
    if (!t) return;
    let opts = {};
    try { opts = await api.getOptions(gid); } catch { /* ignore */ }
    const toKb = (v) => Math.round((Number(v) || 0) / 1024);

    const overlay = $('#overlay');
    const sheet = $('#sheet');
    sheet.className = 'sheet';
    sheet.innerHTML = `
      <div class="sheet-head">
        <div><h2>Speed limits</h2><div class="sub">${esc(t.name)}</div></div>
        <button class="btn icon" id="lClose">${icon('x', 16)}</button>
      </div>
      <div class="sheet-body">
        <div class="grid2">
          <div class="field"><label>Download limit</label>
            <div class="unit-input"><input id="tlDown" type="number" min="0" value="${toKb(opts['max-download-limit'])}"><span class="unit">KB/s</span></div>
          </div>
          <div class="field"><label>Upload limit</label>
            <div class="unit-input"><input id="tlUp" type="number" min="0" value="${toKb(opts['max-upload-limit'])}"><span class="unit">KB/s</span></div>
          </div>
        </div>
        <p class="faint" style="font-size:11.5px;margin:0">0 means unlimited. A per-torrent limit overrides the global speed limit for this download only.</p>
      </div>
      <div class="sheet-foot">
        <div class="spacer"></div>
        <button class="btn ghost" id="lCancel">Cancel</button>
        <button class="btn primary" id="lSave">${icon('check', 15)} Save</button>
      </div>`;

    const close = () => { overlay.hidden = true; sheet.innerHTML = ''; };
    $('#lClose').onclick = close;
    $('#lCancel').onclick = close;
    overlay.onclick = (e) => { if (e.target === overlay) close(); };
    $('#lSave').onclick = async () => {
      const down = Math.max(0, Math.round(Number($('#tlDown').value) || 0) * 1024);
      const up = Math.max(0, Math.round(Number($('#tlUp').value) || 0) * 1024);
      try {
        await api.setTorrentOption(gid, {
          'max-download-limit': String(down),
          'max-upload-limit': String(up)
        });
        close();
        toast('ok', down || up ? 'Per-torrent limit applied' : 'Per-torrent limits cleared');
      } catch (err) { toast('err', err.message); }
    };
    overlay.hidden = false;
  }

  function openClipboardModal(magnet) {
    const overlay = $('#overlay');
    const sheet = $('#sheet');
    sheet.className = 'sheet';
    sheet.innerHTML = `
      <div class="sheet-head">
        <div><h2>Magnet in clipboard</h2><div class="sub">Add this torrent?</div></div>
        <button class="btn icon" id="cClose">${icon('x', 16)}</button>
      </div>
      <div class="sheet-body">
        <div class="tracker" style="max-height:140px;overflow:auto">${esc(magnet)}</div>
      </div>
      <div class="sheet-foot">
        <div class="spacer"></div>
        <button class="btn ghost" id="cNo">Not now</button>
        <button class="btn primary" id="cYes">${icon('plus', 15)} Add</button>
      </div>`;
    const close = () => { overlay.hidden = true; };
    $('#cClose').onclick = close;
    $('#cNo').onclick = close;
    $('#cYes').onclick = async () => {
      close();
      try { await api.add({ kind: 'link', value: magnet }); toast('ok', 'Torrent added'); }
      catch (err) { toast('err', err.message); }
    };
    overlay.hidden = false;
  }

  // ---------------------------------------------------------------- events
  function bindEvents() {
    $('#nav').addEventListener('click', (e) => {
      const b = e.target.closest('.nav-item');
      if (!b) return;
      setView(b.dataset.view, b.dataset.filter);
    });

    $('#btnAdd').addEventListener('click', () => openAddModal());

    const onSearch = debounce((v) => { state.query = v; renderList(); }, 120);
    $('#search').addEventListener('input', (e) => onSearch(e.target.value.trim()));

    api.onState((payload) => {
      state.torrents = payload.torrents || [];
      state.global = payload.global || state.global;
      state.engine = { ...state.engine, ...(payload.engine || {}) };
      updateChrome();
      if (state.view === 'torrents') {
        updateStatsCard();
        state.history.down.push(payload.global.downloadSpeed);
        state.history.up.push(payload.global.uploadSpeed);
        if (state.history.down.length > 120) { state.history.down.shift(); state.history.up.shift(); }
        chart?.push(payload.global.downloadSpeed, payload.global.uploadSpeed);
        renderList();
        if (state.selected) {
          const t = state.torrents.find((x) => x.gid === state.selected);
          if (!t) { state.selected = null; renderDetail(); return; }
          renderDetail();
          if (state.detailTab === 'peers' && Date.now() - state.lastPeers > 2500) {
            loadPeers(state.selected).then(() => { const el = $('#detail'); if (el) el._sig = null; renderDetail(true); });
          }
        }
      }
    });

    api.onEngine((e) => { state.engine = { ...state.engine, ...e }; updateEnginePill(); toast(e.ready ? 'ok' : 'err', e.ready ? 'Engine online' : `Engine error: ${e.error || 'unknown'}`); });
    api.onSettings((s) => { state.settings = s; applyTheme(); if (state.view === 'settings') renderSettings(); });
    api.onLimits((l) => { state.limits = l; updateStatsCard(); });
    api.onToast((t) => toast(t.kind || 'info', t.message));
    api.onOpenMagnet((m) => openAddModal(m));
    api.onClipboardMagnet((m) => {
      if (!state.settings?.clipboardWatch) return;
      if (document.getElementById('overlay') && !$('#overlay').hidden) return;
      openClipboardModal(m);
    });
    api.onRss((r) => { if (state.view === 'rss') renderRss(); });

    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      const f = e.dataTransfer.files?.[0];
      if (f && (f.name.endsWith('.torrent') || f.type === 'application/x-bittorrent')) {
        const p = f.path;
        if (!p) return toast('err', 'Could not read dropped file path');
        try { await api.add({ kind: 'file', value: p }); toast('ok', `Added ${f.name}`); }
        catch (err) { toast('err', err.message); }
        return;
      }
      const text = e.dataTransfer.getData('text');
      if (text && /^magnet:\?/i.test(text.trim())) openAddModal(text.trim());
    });

    document.addEventListener('keydown', (e) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
      if (e.key === 'Escape') { $('#overlay').hidden = true; $('#sheet').innerHTML = ''; return; }
      if (typing) return;
      if (e.key === 'Delete' && state.selected) confirmRemove(state.selected);
      if (e.key === ' ' && state.selected) { e.preventDefault(); toggleTorrent(state.selected); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); openAddModal(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#search').focus(); }
    });
  }

  boot();
})();
