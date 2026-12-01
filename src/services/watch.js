'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Watches a folder for new .torrent files and hands them to `onTorrent`.
 * Files are ignored for a moment after being seen so a half-copied file
 * doesn't get parsed.
 */
class WatchFolder {
  constructor(onTorrent, onLog = () => {}) {
    this.onTorrent = onTorrent;
    this.onLog = onLog;
    this.watcher = null;
    this.folder = null;
    this.pending = new Map();
  }

  start(folder) {
    this.stop();
    if (!folder) return false;
    try {
      if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
      this.folder = folder;
      this.watcher = fs.watch(folder, { persistent: false }, (event, filename) => {
        if (!filename || !filename.toLowerCase().endsWith('.torrent')) return;
        const full = path.join(folder, filename);
        if (this.pending.has(full)) return;
        const timer = setTimeout(() => {
          this.pending.delete(full);
          try {
            const stat = fs.statSync(full);
            if (stat.size > 0) this.onTorrent(full);
          } catch { /* file vanished */ }
        }, 1500);
        this.pending.set(full, timer);
      });
      this.onLog('watch', `watching ${folder}`);
      return true;
    } catch (err) {
      this.onLog('watch', `cannot watch ${folder}: ${err.message}`);
      return false;
    }
  }

  stop() {
    if (this.watcher) { try { this.watcher.close(); } catch { /* ignore */ } }
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
    this.watcher = null;
  }
}

module.exports = { WatchFolder };
