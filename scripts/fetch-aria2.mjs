/**
 * Downloads the aria2 engine binary into ./bin.
 * Safe to re-run: skips if the binary already exists.
 */
import { existsSync, mkdirSync, rmSync, createWriteStream } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '1.37.0';
const BIN_DIR = join(ROOT, 'bin');
const TARGET = join(BIN_DIR, process.platform === 'win32' ? 'aria2c.exe' : 'aria2c');

if (existsSync(TARGET)) {
  console.log('[engine] aria2 already present:', TARGET);
  process.exit(0);
}

if (process.platform !== 'win32') {
  console.log('[engine] Not Windows. Install aria2 with your package manager (e.g. `apt install aria2`)');
  console.log('[engine] and place the binary at:', TARGET);
  process.exit(0);
}

const url = `https://github.com/aria2/aria2/releases/download/release-${VERSION}/aria2-${VERSION}-win-64bit-build1.zip`;
const zip = join(tmpdir(), `aria2-${VERSION}.zip`);
const out = join(tmpdir(), `aria2-${VERSION}-x`);

mkdirSync(BIN_DIR, { recursive: true });

async function main() {
  console.log('[engine] downloading aria2', VERSION);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await import('node:fs').then(({ writeFileSync }) => writeFileSync(zip, buf));

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${out}' -Force`
  ], { stdio: 'inherit' });

  const { readdirSync, copyFileSync } = await import('node:fs');
  const found = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.toLowerCase() === 'aria2c.exe') found.push(p);
    }
  })(out);

  if (!found.length) throw new Error('aria2c.exe not found in archive');
  copyFileSync(found[0], TARGET);
  console.log('[engine] installed ->', TARGET);

  try {
    const v = execFileSync(TARGET, ['--version'], { encoding: 'utf8' }).split('\n')[0];
    console.log('[engine]', v.trim());
  } catch { /* ignore */ }
}

main().catch((err) => {
  console.error('[engine] download failed:', err.message);
  console.error('[engine] You can still run the app by putting aria2c.exe in ./bin or on your PATH.');
  process.exitCode = 0; // don't break npm install
});
