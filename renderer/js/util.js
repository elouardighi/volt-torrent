/* Small shared helpers + icon set for the renderer. Classic script -> window.U */
(() => {
  const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

  function bytes(n, digits = 1) {
    n = Number(n) || 0;
    if (n < 1) return '0 B';
    const i = Math.min(UNITS.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const v = n / Math.pow(1024, i);
    return `${v.toFixed(v >= 100 || i === 0 ? 0 : digits)} ${UNITS[i]}`;
  }

  function speed(n) {
    n = Number(n) || 0;
    if (n <= 0) return '0 B/s';
    return `${bytes(n)}/s`;
  }

  function eta(sec) {
    if (sec == null || !isFinite(sec) || sec <= 0) return '—';
    if (sec < 60) return `${Math.round(sec)}s`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
    return `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`;
  }

  function pct(v) {
    const p = Math.max(0, Math.min(1, Number(v) || 0)) * 100;
    return `${p >= 100 ? 100 : p.toFixed(p < 10 ? 1 : 0)}%`;
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function debounce(fn, ms = 200) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  const ICONS = {
    bolt: 'M13 2 4 14h6l-1 8 9-12h-6l1-8z',
    download: 'M12 3v12m0 0 4-4m-4 4-4-4M4 19h16',
    upload: 'M12 21V9m0 0 4 4m-4-4-4 4M4 5h16',
    pause: 'M9 5v14M15 5v14',
    play: 'M7 4l12 8-12 8V4z',
    plus: 'M12 5v14M5 12h14',
    search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
    sliders: 'M4 7h10M18 7h2M4 12h4M12 12h8M4 17h12M20 17h0',
    rss: 'M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16M6 19a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
    compass: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15.5 8.5l-2 5-5 2 2-5 5-2z',
    folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z',
    trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
    copy: 'M9 9h10v10H9zM5 15V5h10',
    x: 'M6 6l12 12M18 6L6 18',
    check: 'M4 12l5 5L20 6',
    alert: 'M12 3l9 16H3l9-16zM12 9v5M12 17h0',
    link: 'M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1',
    file: 'M6 3h8l4 4v14H6V3zM14 3v4h4',
    refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
    shield: 'M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3z',
    clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
    magnet: 'M6 4v7a6 6 0 0 0 12 0V4h-4v7a2 2 0 0 1-4 0V4H6z',
    external: 'M14 4h6v6M20 4l-9 9M11 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5',
    seed: 'M12 21V7m0 0-5 5m5-5 5 5M5 4h14',
    gauge: 'M12 21a9 9 0 1 1 9-9M12 12l4-3',
    wifi: 'M4 9a12 12 0 0 1 16 0M7 12a8 8 0 0 1 10 0M10 15a4 4 0 0 1 4 0M12 19h0',
    chevron: 'M9 6l6 6-6 6',
    star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3z'
  };

  function icon(name, size = 18, cls = '') {
    const d = ICONS[name] || ICONS.bolt;
    return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
      aria-hidden="true"><path d="${d}"/></svg>`;
  }

  window.U = { bytes, speed, eta, pct, esc, clamp, debounce, icon, ICONS };
})();
