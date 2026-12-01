'use strict';

/**
 * Tiny aria2 JSON-RPC client used by the Volt MCP server.
 *
 * The Electron app publishes %APPDATA%/<app>/rpc.json with the live port and
 * secret. More than one profile can exist (installed app vs dev build) and a
 * crashed instance leaves a stale file behind, so every request walks the
 * candidates and uses the first endpoint that actually answers.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function candidateFiles() {
  const out = [];
  if (process.env.VOLT_RPC_FILE) out.push(process.env.VOLT_RPC_FILE);

  const appData = process.env.APPDATA;
  if (appData) {
    out.push(path.join(appData, 'Volt', 'rpc.json'));
    out.push(path.join(appData, 'Volt Dev', 'rpc.json'));
    out.push(path.join(appData, 'volt-torrent', 'rpc.json'));
  }

  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  out.push(path.join(config, 'Volt', 'rpc.json'));
  out.push(path.join(config, 'Volt Dev', 'rpc.json'));
  out.push(path.join(config, 'volt-torrent', 'rpc.json'));
  out.push(path.join(os.homedir(), 'Library', 'Application Support', 'Volt', 'rpc.json'));
  return out;
}

function targets() {
  if (process.env.VOLT_RPC_URL) {
    return [{
      url: process.env.VOLT_RPC_URL,
      secret: process.env.VOLT_RPC_SECRET || '',
      source: 'env'
    }];
  }

  const seen = new Set();
  const out = [];
  for (const file of candidateFiles()) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!data || !data.port) continue;
      const url = `http://127.0.0.1:${data.port}/jsonrpc`;
      if (seen.has(url)) continue;
      seen.add(url);
      out.push({ url, secret: data.secret || '', source: file });
    } catch { /* keep looking */ }
  }
  if (!out.length) {
    throw new Error('Volt is not running: no rpc.json found. Start the app and try again.');
  }
  return out;
}

function isNetworkError(err) {
  if (!err) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (err.name === 'TypeError') return true; // fetch failed
  return /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket hang up/i.test(err.message || '');
}

async function post(target, method, params) {
  const res = await fetch(target.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      method,
      params
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || `RPC error ${json.error.code}`);
  return json.result;
}

/** Walk candidates until one answers; real RPC errors are not retried. */
async function request(method, buildParams) {
  const list = targets();
  let lastError = null;
  for (const target of list) {
    try {
      const result = await post(target, method, buildParams(target));
      request.lastTarget = target;
      return result;
    } catch (err) {
      lastError = err;
      if (!isNetworkError(err) && !err.retryable) throw err;
    }
  }
  throw new Error(
    `Volt is not responding on ${list.length} endpoint(s): ${lastError ? lastError.message : 'unknown'}. Is the app running?`
  );
}

async function call(method, params = []) {
  return request(method, (t) => [`token:${t.secret}`, ...params]);
}

/** aria2 wants the token inside every sub-call and no outer token. */
async function multicall(calls) {
  const results = await request('system.multicall', (t) => [
    calls.map((c) => ({ methodName: c.method, params: [`token:${t.secret}`, ...(c.params || [])] }))
  ]);
  return results.map((r) => {
    const value = Array.isArray(r) ? r[0] : r;
    // A fault inside multicall is a 200 response, so surface it as an error
    // (unauthorized usually means we read a stale rpc.json).
    if (value && value.code && value.message && !value.gid) {
      const err = new Error(value.message);
      err.code = value.code;
      err.retryable = /unauthori[sz]ed|token/i.test(value.message);
      throw err;
    }
    return value;
  });
}

/** Best-effort endpoint lookup for display purposes. */
function discover() {
  const list = targets();
  return list[0];
}

function lastTarget() {
  return request.lastTarget || null;
}

module.exports = { call, multicall, discover, targets, lastTarget };
