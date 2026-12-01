'use strict';

const fs = require('node:fs');
const path = require('node:path');
const defaults = require('../config/defaults');

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Recursive merge: values from `patch` win, plain objects merge, arrays replace. */
function deepMerge(base, patch) {
  if (!isPlainObject(patch)) return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = deepMerge(out[key], value);
    else if (value !== undefined) out[key] = value;
  }
  return out;
}

class SettingsStore {
  constructor(userDataDir, downloadDir) {
    this.file = path.join(userDataDir, 'settings.json');
    this.defaults = defaults(downloadDir);
    this.data = this.defaults;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      this.data = deepMerge(this.defaults, JSON.parse(raw));
    } catch {
      this.data = this.defaults;
    }
    return this.data;
  }

  get() {
    return this.data;
  }

  save(patch) {
    this.data = deepMerge(this.data, patch);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch (err) {
      console.error('[settings] save failed:', err.message);
    }
    return this.data;
  }
}

module.exports = { SettingsStore, deepMerge };
