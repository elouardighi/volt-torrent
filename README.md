# Volt ⚡

A fast, good-looking BitTorrent desktop client for Windows/macOS/Linux built with Electron and the
**aria2** engine. It talks the real BitTorrent protocol — trackers, DHT, PEX, LPD, magnets, BitTorrent v2 —
and adds a few things most clients make you configure by hand.

![dark UI](build/icon.png)

---

## What's inside

| Feature | Details |
|---|---|
| **Turbo preset** | 200 peers/torrent, 16 splits/file, 16 connections/server, no upload cap, DHT + PEX + LPD on |
| **Multi-source "lightning" downloads** | Attach HTTP mirrors to a `.torrent`; aria2 pulls from the swarm *and* the mirrors at once and verifies every block against the piece hashes |
| **Magnets, .torrent URLs, files** | Paste, drag-drop, or open from the OS (registers a `magnet:` handler) |
| **Internet Archive library** | Search 17.8M+ public-domain / Creative-Commons items across films, live music, audiobooks, books, software and NASA footage, then add the item's `.torrent` in one click |
| **Magnet file preview** | Add a magnet paused; aria2 resolves the metadata (`bt-save-metadata`), then tick the files you want and resume |
| **Per-file selection** | Checkbox the files you actually want |
| **Live peer inspector** | Per-peer download/upload rate, seed flags |
| **Tracker viewer** | Every announce URL from every tier |
| **Speed scheduler** | Separate day/night limits, auto-applied every 30 s |
| **RSS auto-download** | Feeds + include/exclude regex, checked on a timer |
| **Watch folder** | Drop a `.torrent` in a folder, it gets added and cleaned up |
| **Clipboard detection** | Copy a magnet anywhere, Volt offers to add it |
| **Global + per-torrent limits** | Bytes/sec, 0 = unlimited |
| **Seeding rules** | Stop at ratio or after N minutes |
| **Tray + notifications** | Tooltip shows live speeds; notification on completion |
| **Sleep blocker** | Keeps the machine awake while transferring |
| **Dark / light theme** | Full CSS-variable theming |
| **Keyboard** | `Ctrl+N` add · `Ctrl+F` search · `Space` pause/resume · `Delete` remove · `Esc` close |

---

## Where to download stuff

Volt deliberately ships **no indexer**. It is a protocol client, not a catalogue. The **Discovery** tab
links only to sources that publish torrents themselves:

- **Linux images** — Ubuntu, Debian, Fedora, Arch, Mint, openSUSE
- **Public domain film** — Internet Archive
- **Creative Commons media** — Blender Open Movies, Wikimedia Commons
- **Open data** — OpenStreetMap planet dumps

That is also the best place to see the multi-source feature shine: distro images have official HTTP
mirrors, so you paste the `.torrent` on line 1 and the mirror URLs on the following lines.

### Library (Internet Archive)

The Discovery tab has a built-in catalog backed by `archive.org/advancedsearch.php`. Every item there is
hosted by the Archive itself, so the `.torrent` points at files the Archive is allowed to distribute:

| Collection | Size |
|---|---|
| Feature films | ~29,700 |
| All movies | ~17.8M |
| Live music (`etree`) | millions of concert recordings |
| Audiobooks (`librivoxaudio`) | public-domain readings |
| Books (`gutenberg`) | public-domain texts |
| Software / NASA | historical software, mission footage |

Search is free text + Lucene collection scope, 12 results per page, and **Add torrent** fetches the
item's `_archive.torrent` and hands it to the engine. No third-party indexer is bundled or contacted.

Use it for content you have the right to download.

---

## Getting the app

### Run from source

```bash
cd torrent-app
npm install          # also downloads aria2 into ./bin and generates the icon
npm start
```

Requirements: Node 18+ (Node 24 tested). On Linux install `aria2` with your package manager and put the
binary in `bin/aria2c` or on your `PATH`.

### Build installers

```bash
npm run build:win    # -> dist/Volt-Setup-1.0.0.exe + Volt-Portable-1.0.0.exe
npm run build        # current platform
```

The engine is bundled via `extraResources`, so the installer is self-contained.

### Windows build note

`electron-builder` normally extracts `winCodeSign` to stamp the icon and sign the executable. That
step needs symlink privileges and fails with:

```
ERROR: Cannot create symbolic link : A required privilege is not held by the client.
```

Two options:

1. **Enable Developer Mode** (Settings → System → For developers), then set
   `"win": { "signAndEditExecutable": true }` in `package.json` — gives you a custom icon and version
   metadata on the `.exe`, and lets you sign it.
2. **Leave `signAndEditExecutable: false`** (the default here). It builds without admin rights; the
   `.exe` keeps the stock Electron icon, but the window and tray use the generated Volt icon at runtime.

The installers are unsigned either way, so Windows SmartScreen will warn on first run until you sign
them with a code-signing certificate.

### Engine

`bin/aria2c.exe` (aria2 1.37.0, GPLv2) is fetched by `scripts/fetch-aria2.mjs`. If it is missing at
runtime, `npm run engine` re-downloads it.

---

## Architecture

```
src/main.js              Electron main: window, tray, magnet protocol, polling, IPC, RSS/watch/scheduler
src/preload.js           contextBridge API (contextIsolation on, nodeIntegration off)
src/engine/aria2.js      spawns aria2 with --enable-rpc, JSON-RPC client, multicall polls
src/services/settings.js settings.json store with deep-merge defaults
src/services/rss.js      dependency-free RSS/Atom parser + regex filters
src/services/scheduler.js day/night window maths
src/services/watch.js    fs.watch folder
renderer/                plain-JS UI (no bundler): util.js, chart.js, app.js, styles.css
```

**Why a sidecar engine?** A JS-only torrent stack (WebTorrent) is convenient but single-threaded and
noticeably slower on big swarms. aria2 is C++, handles the full protocol, and exposes JSON-RPC — the UI
polls it 800 ms with a single `system.multicall`, so the renderer never blocks. It also gives us the
torrent + HTTP multi-source path that pure-JS clients cannot do.

**Polling model:** one HTTP request per tick returns active + waiting + stopped + global stats + version.
State is pushed to the renderer; the renderer diffs by `gid` and only mutates changed rows.

---

## MCP server (agent control)

`mcp/server.js` exposes the **running** client to any MCP client over stdio, with no dependencies.
It reads `%APPDATA%\Volt\rpc.json` (written by the app at startup) and talks to the live aria2
endpoint, so it always follows a restart to a new port.

Tools: `get_status`, `list_torrents`, `add_torrent`, `control_torrent`, `control_all`,
`set_speed_limit`, `set_seed_rules`, `set_peer_limit`, `set_options`, `get_peers`, `get_files`,
`select_files`, `diagnose`.

`diagnose` is the "why is it slow" tool: it reports caps, peer/seed counts per torrent and dead swarms.

Register it in `opencode.json` (already done in this repo):

```json
{
  "mcp": {
    "servers": {
      "volt": {
        "type": "local",
        "command": ["node", "mcp/server.js"],
        "cwd": "torrent-app",
        "protocol": "legacy"
      }
    }
  }
}
```

Or drive it from a shell:

```bash
node mcp/server.js --list
node mcp/server.js --diagnose
node mcp/server.js --call get_status
node mcp/server.js --call set_speed_limit '{"downKbps":5000}'
node mcp/server.js --call set_peer_limit '{"maxPeers":300}'
```

The RPC listener is bound to `127.0.0.1` with a random per-run secret; the secret lives only in your
user profile. There is no network exposure.

---

## Performance notes

The defaults are already aggressive. If you want to go further:

1. **Open your listen port.** `Settings → Performance → Listen port`. Forward it on your router, or
   you will be firewalled and mostly stuck on optimistic unchokes.
2. **Never cap upload.** BitTorrent is tit-for-tat; capping upload caps download.
3. **Put the download dir on NVMe.** Random 16 KiB writes on a spinning disk are the classic 10× killer.
4. **Linux host** if you can. Windows has no BBR; a 1 Gbps VPS with BBR + `fq` will beat a desktop on
   long-haul swarms every time. Pull finished files back with `rsync -avP`.
5. **Use mirrors.** Where an official HTTP mirror exists, multi-source beats the swarm.

---

## License

MIT for the app. Bundled aria2 is GPLv2 — see `bin/` and aria2's licence when redistributing.
