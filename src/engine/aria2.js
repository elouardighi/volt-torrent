'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

/** Fields requested for every torrent on each poll. */
const STATUS_KEYS = [
  'gid', 'status', 'totalLength', 'completedLength', 'uploadLength',
  'downloadSpeed', 'uploadSpeed', 'connections', 'numSeeders', 'seeder',
  'numPieces', 'pieceLength', 'dir', 'errorCode', 'errorMessage',
  'bittorrent', 'files', 'verifiedLength', 'verifyIntegrityPending',
  'following', 'followedBy', 'belongsTo'
];

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

class Aria2Engine {
  constructor(opts) {
    this.bin = opts.bin;
    this.sessionFile = opts.sessionFile;
    this.logFile = opts.logFile;
    this.onLog = opts.onLog || (() => {});
    this.proc = null;
    this.port = null;
    this.secret = opts.secret;
    this.ready = false;
    this.version = null;
    this.starting = null;
    this._stderr = '';
  }

  buildArgs(settings) {
    const e = settings.engine || {};
    const args = [
      '--enable-rpc=true',
      '--rpc-listen-all=false',
      `--rpc-listen-port=${this.port}`,
      `--rpc-secret=${this.secret}`,
      '--rpc-max-request-size=16M',
      `--dir=${settings.downloadDir}`,
      '--continue=true',
      `--input-file=${this.sessionFile}`,
      `--save-session=${this.sessionFile}`,
      '--save-session-interval=30',
      '--auto-save-interval=30',
      `--file-allocation=${e.fileAllocation || 'none'}`,
      `--max-concurrent-downloads=${e.maxConcurrent || 5}`,
      `--max-connection-per-server=${e.maxConnPerServer || 16}`,
      `--split=${e.split || 16}`,
      `--min-split-size=${e.minSplitSize || '4M'}`,
      `--bt-max-peers=${e.btMaxPeers || 200}`,
      `--bt-enable-lpd=${e.lpd !== false}`,
      `--enable-dht=${e.dht !== false}`,
      `--enable-dht6=${e.dht6 !== false}`,
      `--dht-listen-port=${e.listenPort || '6881-6999'}`,
      `--listen-port=${e.listenPort || '6881-6999'}`,
      `--dht-file-path=${path.join(path.dirname(this.sessionFile), 'dht.dat')}`,
      `--dht-file-path6=${path.join(path.dirname(this.sessionFile), 'dht6.dat')}`,
      '--enable-peer-exchange=true',
      '--bt-save-metadata=true',
      '--follow-torrent=mem',
      '--bt-detach-seed-only=true',
      `--seed-ratio=${e.seedRatio ?? 1.0}`,
      `--seed-time=${e.seedTime || 0}`,
      '--bt-seed-unverified=false',
      '--bt-hash-check-seed=true',
      // Non-zero enables aria2's "ask for more peers when slow" behaviour.
      // 0 disables it, which hurts exactly when a swarm is thin.
      '--bt-request-peer-speed-limit=50K',
      '--optimize-concurrent-downloads=' + (e.optimize !== false),
      '--connect-timeout=10',
      '--timeout=30',
      '--retry-wait=3',
      '--max-tries=0',
      '--summary-interval=0',
      '--download-result=hide',
      '--console-log-level=warn',
      '--log-level=warn',
      `--log=${this.logFile}`,
      `--stop-with-process=${process.pid}`
    ];

    if (e.proxy) args.push(`--all-proxy=${e.proxy}`);
    if (e.userAgent) args.push(`--user-agent=${e.userAgent}`);

    // Global speed caps are applied live via changeGlobalOption, but seeding
    // them here avoids a burst of traffic before the first poll.
    if (settings.limits) {
      args.push(`--max-overall-download-limit=${settings.limits.down || 0}`);
      args.push(`--max-overall-upload-limit=${settings.limits.up || 0}`);
    }
    return args;
  }

  async start(settings) {
    if (this.starting) return this.starting;
    this.starting = this._start(settings).finally(() => { this.starting = null; });
    return this.starting;
  }

  async _start(settings) {
    if (!fs.existsSync(this.bin)) throw new Error(`Engine binary missing: ${this.bin}`);
    if (!this.port) this.port = await freePort();

    fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true });
    if (!fs.existsSync(this.sessionFile)) fs.writeFileSync(this.sessionFile, '');

    // A killed process can leave a truncated DHT table that fails to load.
    for (const name of ['dht.dat', 'dht6.dat']) {
      const p = path.join(path.dirname(this.sessionFile), name);
      try {
        if (fs.existsSync(p) && fs.statSync(p).size < 64) fs.rmSync(p, { force: true });
      } catch { /* ignore */ }
    }

    const args = this.buildArgs(settings);
    this.onLog('engine', `starting aria2 on 127.0.0.1:${this.port}`);

    this.proc = spawn(this.bin, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    this.proc.stdout.on('data', (d) => this.onLog('engine', String(d).trim()));
    this.proc.stderr.on('data', (d) => {
      this._stderr = (this._stderr + String(d)).slice(-4000);
      this.onLog('engine', String(d).trim());
    });
    this.proc.on('exit', (code) => {
      this.ready = false;
      this.onLog('engine', `aria2 exited (code ${code})`);
    });

    const deadline = Date.now() + 15000;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const v = await this.call('aria2.getVersion');
        this.version = v.version;
        this.ready = true;
        this.onLog('engine', `aria2 ${v.version} ready`);
        return v;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    throw new Error(`Engine did not become ready: ${lastErr ? lastErr.message : 'timeout'}\n${this._stderr}`);
  }

  async _request(method, params) {
    if (!this.port) throw new Error('Engine not started');
    const body = {
      jsonrpc: '2.0',
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      method,
      params
    };
    const res = await fetch(`http://127.0.0.1:${this.port}/jsonrpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) {
      const err = new Error(json.error.message || 'RPC error');
      err.code = json.error.code;
      throw err;
    }
    return json.result;
  }

  async call(method, params = []) {
    return this._request(method, [`token:${this.secret}`, ...params]);
  }

  /**
   * Batch several calls into one HTTP round-trip.
   * aria2's multicall expects the auth token inside each sub-call, not on the
   * outer call, and returns successful results wrapped in a single-element array.
   */
  async multicall(calls) {
    const payload = calls.map((c) => ({
      methodName: c.method,
      params: [`token:${this.secret}`, ...(c.params || [])]
    }));
    const results = await this._request('system.multicall', [payload]);
    return results.map((r) => {
      if (Array.isArray(r)) return r[0];
      if (r && (r.code || r.faultCode)) {
        const err = new Error(r.message || r.faultString || 'RPC error');
        err.code = r.code || r.faultCode;
        err.fault = true;
        return { __error: err };
      }
      return r;
    });
  }

  /** One poll of everything the UI needs. */
  async snapshot() {
    if (!this.ready) return null;
    const [active, waiting, stopped, stat, version] = await this.multicall([
      { method: 'aria2.tellActive', params: [STATUS_KEYS] },
      { method: 'aria2.tellWaiting', params: [0, 500, STATUS_KEYS] },
      { method: 'aria2.tellStopped', params: [0, 500, STATUS_KEYS] },
      { method: 'aria2.getGlobalStat' },
      { method: 'aria2.getVersion' }
    ]);
    const pick = (v) => (v && v.__error ? [] : v || []);
    return {
      active: pick(active),
      waiting: pick(waiting),
      stopped: pick(stopped),
      global: stat && !stat.__error ? stat : { downloadSpeed: '0', uploadSpeed: '0', numActive: '0', numWaiting: '0', numStopped: '0' },
      version: version && !version.__error ? version : { version: this.version }
    };
  }

  async stop() {
    if (!this.proc) return;
    try {
      await this.call('aria2.saveSession');
      await this.call('aria2.shutdown');
    } catch { /* engine may already be gone */ }
    await new Promise((r) => setTimeout(r, 400));
    try { this.proc.kill(); } catch { /* ignore */ }
    this.proc = null;
    this.ready = false;
  }
}

module.exports = { Aria2Engine, STATUS_KEYS, freePort };
