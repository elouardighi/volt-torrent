#!/usr/bin/env node
'use strict';

/**
 * Volt MCP server.
 *
 * Speaks MCP over stdio and drives the running Volt torrent client through its
 * aria2 JSON-RPC endpoint. No dependencies.
 *
 *   node mcp/server.js              # MCP stdio server
 *   node mcp/server.js --list       # print tool names
 *   node mcp/server.js --call get_status
 *   node mcp/server.js --call set_speed_limit '{"downKbps":5000}'
 */

const fs = require('node:fs');
const path = require('node:path');
const { call, multicall, discover, lastTarget } = require('./rpc');
const SERVER = { name: 'volt', version: '1.0.0' };
const FALLBACK_PROTOCOL = '2024-11-05';

const STATUS_KEYS = [
  'gid', 'status', 'totalLength', 'completedLength', 'uploadLength',
  'downloadSpeed', 'uploadSpeed', 'connections', 'numSeeders', 'seeder',
  'dir', 'errorCode', 'errorMessage', 'bittorrent', 'files', 'numPieces'
];

// ---------------------------------------------------------------- helpers
const fmt = (n) => {
  n = Number(n) || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
};
const rate = (n) => `${fmt(n)}/s`;
const kbps = (bps) => Math.round((Number(bps) || 0) / 1024);

function name(t) {
  const bt = t.bittorrent;
  if (bt && bt.info && bt.info.name) return bt.info.name;
  const files = t.files || [];
  if (files.length === 1) return path.basename(files[0].path || '');
  return t.gid;
}

function trackers(t) {
  const list = t.bittorrent && t.bittorrent.announceList;
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const tier of list) for (const url of tier) if (!seen.has(url)) { seen.add(url); out.push(url); }
  return out;
}

function compact(t) {
  const total = Number(t.totalLength) || 0;
  const done = Number(t.completedLength) || 0;
  const dl = Number(t.downloadSpeed) || 0;
  return {
    gid: t.gid,
    name: name(t),
    status: t.status,
    progress: total ? Number((done / total * 100).toFixed(1)) : 0,
    size: total,
    downloaded: done,
    uploaded: Number(t.uploadLength) || 0,
    downloadBps: dl,
    uploadBps: Number(t.uploadSpeed) || 0,
    peers: Number(t.connections) || 0,
    seeds: Number(t.numSeeders) || 0,
    etaSeconds: dl > 0 && total > done ? Math.round((total - done) / dl) : null,
    error: t.errorCode && t.errorCode !== '0' ? t.errorMessage : null,
    dir: t.dir
  };
}

function json(value) {
  return { text: JSON.stringify(value, null, 2) };
}

function isTransient(t) {
  // A .torrent URL is first fetched over HTTP, then followed into the real
  // BitTorrent download. Neither that parent nor leftover .torrent rows are
  // useful to the user.
  if (Array.isArray(t.followedBy) && t.followedBy.length > 0) return true;
  return !t.bittorrent && /\.torrent$/i.test(name(t));
}

/** Map a parent (metadata fetch) gid onto the real BitTorrent gid. */
async function resolveGid(gid) {
  try {
    const t = await call('aria2.tellStatus', [gid, ['followedBy']]);
    const f = t.followedBy;
    if (Array.isArray(f) && f.length) return f[f.length - 1];
  } catch { /* ignore */ }
  return gid;
}

async function allTorrents() {
  const [active, waiting, stopped] = await multicall([
    { method: 'aria2.tellActive', params: [STATUS_KEYS] },
    { method: 'aria2.tellWaiting', params: [0, 500, STATUS_KEYS] },
    { method: 'aria2.tellStopped', params: [0, 500, STATUS_KEYS] }
  ]);
  const clean = (v) => (Array.isArray(v) ? v.filter((t) => !isTransient(t)) : []);
  return {
    active: clean(active),
    waiting: clean(waiting),
    stopped: clean(stopped)
  };
}

async function findGid(gid) {
  const all = await allTorrents();
  const hit = [...all.active, ...all.waiting, ...all.stopped].find((t) => t.gid === gid);
  if (!hit) throw new Error(`No torrent with gid ${gid}`);
  return hit;
}

function safeDelete(files, root) {
  const base = path.resolve(root) + path.sep;
  let removed = 0;
  for (const f of files) {
    const p = path.resolve(f.path);
    if (!p.startsWith(base)) continue;
    try { fs.rmSync(p, { force: true }); removed++; } catch { /* ignore */ }
  }
  return removed;
}

// ---------------------------------------------------------------- tools
const TOOLS = [
  {
    name: 'get_status',
    description: 'Global engine state: download/upload speed, active/waiting/stopped counts, configured limits, engine version. Start here.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'list_torrents',
    description: 'List torrents with progress, speeds, peer and seed counts. Filter by state.',
    inputSchema: {
      type: 'object',
      properties: {
        state: {
          type: 'string',
          enum: ['all', 'downloading', 'seeding', 'active', 'waiting', 'stopped', 'error'],
          description: 'Which torrents to return. Default all.'
        },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max rows. Default 50.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'add_torrent',
    description: 'Add a magnet link, a .torrent URL, or a local .torrent file path. Optionally attach HTTP mirrors of the same file to download from both the swarm and the mirrors at once.',
    inputSchema: {
      type: 'object',
      properties: {
        uri: { type: 'string', description: 'magnet:?xt=..., https://.../file.torrent, or C:\\path\\file.torrent' },
        mirrors: {
          type: 'array',
          items: { type: 'string' },
          description: 'HTTP URLs of the same payload, used as web seeds (multi-source).'
        },
        dir: { type: 'string', description: 'Override the save directory.' },
        paused: { type: 'boolean', description: 'Add paused.' }
      },
      required: ['uri'],
      additionalProperties: false
    }
  },
  {
    name: 'control_torrent',
    description: 'Pause, resume, remove, or remove-and-delete-files a single torrent.',
    inputSchema: {
      type: 'object',
      properties: {
        gid: { type: 'string' },
        action: { type: 'string', enum: ['pause', 'resume', 'remove', 'remove_and_delete'] }
      },
      required: ['gid', 'action'],
      additionalProperties: false
    }
  },
  {
    name: 'control_all',
    description: 'Pause or resume every torrent.',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['pause', 'resume'] } },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'set_speed_limit',
    description: 'Set a download/upload cap in KB/s. Omit gid for the global limit; pass gid for one torrent. Use 0 for unlimited.',
    inputSchema: {
      type: 'object',
      properties: {
        gid: { type: 'string', description: 'Torrent gid, or omit for global.' },
        downKbps: { type: 'integer', minimum: 0 },
        upKbps: { type: 'integer', minimum: 0 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'set_seed_rules',
    description: 'Stop seeding at a ratio or after N minutes. Applies to one torrent, or to every torrent when gid is omitted.',
    inputSchema: {
      type: 'object',
      properties: {
        gid: { type: 'string' },
        ratio: { type: 'number', minimum: 0, description: '0 disables the ratio stop.' },
        timeMinutes: { type: 'integer', minimum: 0, description: '0 disables the time stop.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'set_peer_limit',
    description: 'Cap simultaneous peers for one torrent or for all torrents (bt-max-peers). Higher = more throughput on big swarms, more CPU.',
    inputSchema: {
      type: 'object',
      properties: {
        gid: { type: 'string' },
        maxPeers: { type: 'integer', minimum: 1, maximum: 2000 }
      },
      required: ['maxPeers'],
      additionalProperties: false
    }
  },
  {
    name: 'set_options',
    description: 'Escape hatch: set any aria2 option on one torrent (gid given) or globally. Returns the engine error if the option is not runtime-changeable.',
    inputSchema: {
      type: 'object',
      properties: {
        gid: { type: 'string' },
        options: { type: 'object', description: 'aria2 option/value pairs, e.g. {"bt-max-peers":"300"}' }
      },
      required: ['options'],
      additionalProperties: false
    }
  },
  {
    name: 'get_peers',
    description: 'Live peer list for a torrent: IP, per-peer download/upload, choking state, seed flag.',
    inputSchema: {
      type: 'object',
      properties: { gid: { type: 'string' } },
      required: ['gid'],
      additionalProperties: false
    }
  },
  {
    name: 'get_files',
    description: 'Files inside a torrent with size, completion and selection state.',
    inputSchema: {
      type: 'object',
      properties: { gid: { type: 'string' } },
      required: ['gid'],
      additionalProperties: false
    }
  },
  {
    name: 'select_files',
    description: 'Choose which file indices to download (1-based). Deselected files are skipped.',
    inputSchema: {
      type: 'object',
      properties: {
        gid: { type: 'string' },
        indices: { type: 'array', items: { type: 'integer', minimum: 1 } }
      },
      required: ['gid', 'indices'],
      additionalProperties: false
    }
  },
  {
    name: 'diagnose',
    description: 'Explain why throughput is low: checks caps, peer/seed counts, dead swarms, and whether the swarm is the bottleneck.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  }
];

// ---------------------------------------------------------------- handlers
const HANDLERS = {
  async get_status() {
    const [stat, version, options] = await Promise.all([
      call('aria2.getGlobalStat'),
      call('aria2.getVersion'),
      call('aria2.getGlobalOption').catch(() => ({}))
    ]);
    return json({
      engine: { name: 'aria2', version: version.version, rpc: lastTarget()?.url || discover().url },
      speed: { downloadBps: Number(stat.downloadSpeed), uploadBps: Number(stat.uploadSpeed) },
      counts: {
        active: Number(stat.numActive),
        waiting: Number(stat.numWaiting),
        stopped: Number(stat.numStoppedTotal ?? stat.numStopped)
      },
      limits: {
        downloadBps: Number(options['max-overall-download-limit'] || 0),
        uploadBps: Number(options['max-overall-upload-limit'] || 0),
        maxConcurrent: Number(options['max-concurrent-downloads'] || 0)
      }
    });
  },

  async list_torrents(args = {}) {
    const state = args.state || 'all';
    const limit = Math.min(Number(args.limit) || 50, 500);
    const all = await allTorrents();
    let rows = [];
    if (state === 'all') rows = [...all.active, ...all.waiting, ...all.stopped];
    else if (state === 'active') rows = all.active;
    else if (state === 'waiting') rows = all.waiting;
    else if (state === 'stopped') rows = all.stopped;
    else if (state === 'downloading') rows = all.active.filter((t) => Number(t.completedLength) < Number(t.totalLength) || t.totalLength === '0');
    else if (state === 'seeding') rows = all.active.filter((t) => Number(t.totalLength) > 0 && Number(t.completedLength) >= Number(t.totalLength));
    else if (state === 'error') rows = all.stopped.filter((t) => t.errorCode && t.errorCode !== '0');

    return json({ count: rows.length, torrents: rows.slice(0, limit).map(compact) });
  },

  async add_torrent(args) {
    const uri = String(args.uri || '').trim();
    if (!uri) throw new Error('uri is required');
    const opts = {};
    if (args.dir) opts.dir = args.dir;
    if (args.paused) opts.pause = 'true';

    const looksLikeUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(uri) || /^magnet:/i.test(uri);
    let gid;
    if (!looksLikeUrl && fs.existsSync(uri)) {
      const buf = fs.readFileSync(uri);
      gid = await call('aria2.addTorrent', [buf.toString('base64'), args.mirrors || [], opts]);
    } else {
      gid = await call('aria2.addUri', [[uri], opts]);
    }
    return json({ added: true, gid, mirrors: (args.mirrors || []).length, paused: !!args.paused });
  },

  async control_torrent(args) {
    const { action } = args;
    const gid = await resolveGid(args.gid);
    if (action === 'pause') { await call('aria2.pause', [gid]); return { text: `Paused ${gid}` }; }
    if (action === 'resume') { await call('aria2.unpause', [gid]); return { text: `Resumed ${gid}` }; }
    if (action === 'remove') {
      await call('aria2.forceRemove', [gid]).catch(() => {});
      await call('aria2.removeDownloadResult', [gid]).catch(() => {});
      return { text: `Removed ${gid} (files kept)` };
    }
    if (action === 'remove_and_delete') {
      let files = [];
      try { files = await call('aria2.getFiles', [gid]); } catch { /* ignore */ }
      const options = await call('aria2.getGlobalOption').catch(() => ({}));
      await call('aria2.forceRemove', [gid]).catch(() => {});
      await call('aria2.removeDownloadResult', [gid]).catch(() => {});
      const removed = safeDelete(files, options.dir || '.');
      return { text: `Removed ${gid} and deleted ${removed} file(s)` };
    }
    throw new Error(`Unknown action ${action}`);
  },

  async control_all(args) {
    if (args.action === 'pause') { await call('aria2.pauseAll'); return { text: 'All torrents paused' }; }
    if (args.action === 'resume') { await call('aria2.unpauseAll'); return { text: 'All torrents resumed' }; }
    throw new Error(`Unknown action ${args.action}`);
  },

  async set_speed_limit(args) {
    const patch = {};
    if (args.downKbps !== undefined) patch['max-download-limit'] = String(Math.max(0, Math.round(args.downKbps)) * 1024);
    if (args.upKbps !== undefined) patch['max-upload-limit'] = String(Math.max(0, Math.round(args.upKbps)) * 1024);
    if (!Object.keys(patch).length) throw new Error('Provide downKbps and/or upKbps');

    if (args.gid) {
      await call('aria2.changeOption', [args.gid, patch]);
      return json({ scope: 'torrent', gid: args.gid, applied: patch });
    }
    const global = {};
    if (patch['max-download-limit'] !== undefined) global['max-overall-download-limit'] = patch['max-download-limit'];
    if (patch['max-upload-limit'] !== undefined) global['max-overall-upload-limit'] = patch['max-upload-limit'];
    await call('aria2.changeGlobalOption', [global]);
    return json({ scope: 'global', applied: global });
  },

  async set_seed_rules(args) {
    const patch = {};
    if (args.ratio !== undefined) patch['seed-ratio'] = String(args.ratio);
    if (args.timeMinutes !== undefined) patch['seed-time'] = String(args.timeMinutes);
    if (!Object.keys(patch).length) throw new Error('Provide ratio and/or timeMinutes');

    let gids;
    if (args.gid) gids = [args.gid];
    else {
      const all = await allTorrents();
      gids = [...all.active, ...all.waiting].map((t) => t.gid);
    }
    const results = [];
    for (const gid of gids) {
      try { await call('aria2.changeOption', [gid, patch]); results.push({ gid, ok: true }); }
      catch (err) { results.push({ gid, ok: false, error: err.message }); }
    }
    return json({ applied: patch, torrents: results.length, results: results.slice(0, 20) });
  },

  async set_peer_limit(args) {
    const patch = { 'bt-max-peers': String(Math.max(1, Math.round(args.maxPeers))) };
    let gids;
    if (args.gid) gids = [args.gid];
    else {
      const all = await allTorrents();
      gids = [...all.active, ...all.waiting].map((t) => t.gid);
    }
    const results = [];
    for (const gid of gids) {
      try { await call('aria2.changeOption', [gid, patch]); results.push({ gid, ok: true }); }
      catch (err) { results.push({ gid, ok: false, error: err.message }); }
    }
    return json({ applied: patch, torrents: results.length, results: results.slice(0, 20) });
  },

  async set_options(args) {
    if (!args.options || typeof args.options !== 'object') throw new Error('options object is required');
    const clean = {};
    for (const [k, v] of Object.entries(args.options)) clean[k] = String(v);
    if (args.gid) {
      await call('aria2.changeOption', [args.gid, clean]);
      return json({ scope: 'torrent', gid: args.gid, applied: clean });
    }
    await call('aria2.changeGlobalOption', [clean]);
    return json({ scope: 'global', applied: clean });
  },

  async get_peers(args) {
    const gid = await resolveGid(args.gid);
    const peers = await call('aria2.getPeers', [gid]);
    return json({
      count: peers.length,
      note: peers.length ? undefined : 'No peers with a completed handshake yet (peers may still be connecting).',
      peers: peers.map((p) => ({
        address: `${p.ip}:${p.port}`,
        downloadBps: Number(p.downloadSpeed),
        uploadBps: Number(p.uploadSpeed),
        seed: p.seeder === 'true',
        choked: p.amChoking === 'true'
      }))
    });
  },

  async get_files(args) {
    const gid = await resolveGid(args.gid);
    const files = await call('aria2.getFiles', [gid]);
    return json({
      count: files.length,
      files: files.map((f) => ({
        index: Number(f.index),
        path: f.path,
        size: Number(f.length),
        completed: Number(f.completedLength),
        selected: f.selected !== 'false'
      }))
    });
  },

  async select_files(args) {
    const indices = (args.indices || []).filter((n) => Number.isInteger(n) && n > 0);
    if (!indices.length) throw new Error('indices must contain at least one 1-based file index');
    const gid = await resolveGid(args.gid);
    await call('aria2.changeOption', [gid, { 'select-file': indices.join(',') }]);
    return { text: `Selected files ${indices.join(',')} for ${gid}` };
  },

  async diagnose() {
    const [stat, options, all] = await Promise.all([
      call('aria2.getGlobalStat'),
      call('aria2.getGlobalOption').catch(() => ({})),
      allTorrents()
    ]);
    const rows = [...all.active, ...all.waiting].map(compact);
    const findings = [];

    const capDown = Number(options['max-overall-download-limit'] || 0);
    const capUp = Number(options['max-overall-upload-limit'] || 0);
    if (capDown > 0) findings.push(`Global download cap is ${rate(capDown)}. Remove it with set_speed_limit {downKbps:0}.`);
    if (capUp > 0) findings.push(`Global upload cap is ${rate(capUp)}. Capping upload throttles download (tit-for-tat).`);

    if (!rows.length) findings.push('No active or queued torrents. Add one with add_torrent.');

    for (const t of rows) {
      if (t.status === 'paused') continue;
      if (t.peers === 0 && t.progress < 100) {
        findings.push(`"${t.name}" has 0 connected peers — dead swarm, or inbound port blocked.`);
      } else if (t.peers < 10 && t.downloadBps < 1048576) {
        findings.push(`"${t.name}" has only ${t.peers} peer(s). A healthy public swarm gives 30-100+.`);
      }
      if (t.seeds === 0 && t.progress < 100) {
        findings.push(`"${t.name}" is connected to 0 seeders — check the swarm, not the client.`);
      }
      if (t.status === 'active' && t.downloadBps === 0 && t.progress < 100) {
        findings.push(`"${t.name}" is active but transferring 0 B/s — peers may be choking you or the torrent is stalled.`);
      }
    }

    findings.push('aria2 cannot do UPnP/NAT-PMP: forward your listen port (default 6881-6999) so inbound peers can connect, or you stay limited to outbound-only peers.');

    return json({
      engine: { version: (await call('aria2.getVersion')).version },
      global: {
        downloadBps: Number(stat.downloadSpeed),
        uploadBps: Number(stat.uploadSpeed),
        active: Number(stat.numActive),
        waiting: Number(stat.numWaiting)
      },
      torrents: rows,
      findings
    });
  }
};

// ---------------------------------------------------------------- MCP transport
function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}
function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function replyError(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

async function handle(message) {
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;

  if (method === 'initialize') {
    reply(id, {
      protocolVersion: params?.protocolVersion || FALLBACK_PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER,
      instructions:
        'Volt controls a live BitTorrent client. Call get_status or diagnose first, then list_torrents. ' +
        'Speeds are reported in bytes per second; tool inputs are KB/s. Use 0 for unlimited. ' +
        'add_torrent accepts magnets, .torrent URLs and local paths, plus HTTP mirrors for multi-source downloads.'
    });
    return;
  }

  if (method === 'notifications/initialized' || method?.startsWith('notifications/')) return;
  if (method === 'ping') { reply(id, {}); return; }

  if (method === 'tools/list') {
    reply(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};
    const fn = HANDLERS[toolName];
    if (!fn) { replyError(id, -32602, `Unknown tool: ${toolName}`); return; }
    try {
      const out = await fn(args);
      reply(id, { content: [{ type: 'text', text: out.text }], isError: !!out.isError });
    } catch (err) {
      reply(id, { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true });
    }
    return;
  }

  if (method === 'resources/list') { reply(id, { resources: [] }); return; }
  if (method === 'prompts/list') { reply(id, { prompts: [] }); return; }

  if (!isNotification) replyError(id, -32601, `Method not found: ${method}`);
}

function runStdio() {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); }
      catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      handle(msg).catch((err) => {
        console.error('[volt-mcp]', err.message);
        if (msg && msg.id !== undefined) replyError(msg.id, -32603, err.message);
      });
    }
  });
  process.stdin.on('end', () => { process.exitCode = 0; });
  process.stderr.write('[volt-mcp] ready\n');
}

// ---------------------------------------------------------------- CLI
async function runCli(argv) {
  const list = argv.includes('--list');
  if (list) {
    TOOLS.forEach((t) => console.log(`${t.name} — ${t.description}`));
    return;
  }
  const idx = argv.indexOf('--call');
  if (idx >= 0) {
    const toolName = argv[idx + 1];
    const raw = argv[idx + 2];
    const args = raw ? JSON.parse(raw) : {};
    const fn = HANDLERS[toolName];
    if (!fn) { console.error(`Unknown tool: ${toolName}`); process.exit(2); }
    const out = await fn(args);
    console.log(out.text);
    process.exitCode = out.isError ? 1 : 0;
    return;
  }
  if (argv.includes('--diagnose')) {
    console.log((await HANDLERS.diagnose({})).text);
    return;
  }
  console.log('Volt MCP server\n  --list\n  --call <tool> [json]\n  --diagnose\nRun without arguments to speak MCP over stdio.');
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.length) {
    runCli(argv).catch((err) => { console.error(err.message); process.exitCode = 1; });
  } else {
    runStdio();
  }
}

module.exports = { TOOLS, HANDLERS, handle };
