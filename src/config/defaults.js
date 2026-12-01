'use strict';

/**
 * Default application settings. Deep-merged over settings.json on load,
 * so new keys added in later versions get picked up automatically.
 */
module.exports = function defaults(downloadDir) {
  return {
    version: 1,
    downloadDir,
    theme: 'dark',

    // ---- engine (aria2) -------------------------------------------------
    engine: {
      turbo: true,
      listenPort: '6881-6999',
      maxConcurrent: 5,
      split: 16,
      maxConnPerServer: 16,
      minSplitSize: '4M',
      btMaxPeers: 200,
      dht: true,
      dht6: true,
      pex: true,
      lpd: true,
      seedRatio: 1.0,
      seedTime: 0,
      fileAllocation: 'none',
      proxy: '',
      userAgent: '',
      optimize: true
    },

    // ---- global speed limits (bytes/sec, 0 = unlimited) ------------------
    limits: { down: 0, up: 0 },

    // ---- quality of life -------------------------------------------------
    addTrackers: true,
    clipboardWatch: true,
    notifyOnComplete: true,
    minToTray: false,
    preventSleep: true,
    watch: { enabled: false, folder: '' },

    // scheduler: two windows, 24h clock
    scheduler: {
      enabled: false,
      day: { start: '08:00', end: '23:00', down: 0, up: 0 },
      night: { start: '23:00', end: '08:00', down: 0, up: 0 }
    },

    rss: {
      enabled: false,
      intervalMin: 20,
      feeds: []
    },

    trackers: [
      'udp://tracker.opentrackr.org:1337/announce',
      'udp://open.stealth.si:80/announce',
      'udp://tracker.torrent.eu.org:451/announce',
      'udp://tracker.openbittorrent.com:6969/announce',
      'udp://exodus.desync.com:6969/announce',
      'udp://open.demonii.com:1337/announce',
      'udp://tracker.dler.org:6969/announce',
      'udp://explodie.org:6969/announce',
      'udp://tracker1.bt.moack.co.kr:80/announce',
      'https://tracker.gbitt.info:443/announce'
    ]
  };
};
