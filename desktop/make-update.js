#!/usr/bin/env node
'use strict';
// Makes the update that desktop apps download by themselves (see server/updater.js):
//   download/nexa-app.tar.gz  the app files without node_modules
//   download/latest.json      its version, checksum and a fingerprint of the dependencies it needs
// Run it after changing the version in package.json, then commit both files to main.
// When the dependencies in package-lock.json changed, desktop apps show "needs a fresh download" instead, so rebuild
// the full downloads too (desktop/build-mac-linux.sh and the Windows installer).
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.OUT || path.join(ROOT, 'download');
const REPO_RAW = 'https://raw.githubusercontent.com/nicholaslorizio/astute-nexa/main/download/';
const PARTS = ['server', 'shared', 'public', 'bin', 'package.json', 'package-lock.json', 'LICENSE', 'README.md', 'LICENSES'];

function walk(rel, out) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return;
  const st = fs.statSync(abs);
  if (st.isDirectory()) {
    out.push({ name: rel + '/', dir: true });
    for (const n of fs.readdirSync(abs).sort()) walk(path.posix.join(rel, n), out);
  } else if (st.isFile()) out.push({ name: rel, data: fs.readFileSync(abs), mode: st.mode & 0o111 ? 0o755 : 0o644 });
}

// A plain ustar archive, with fixed times so the same files always give the same checksum.
function header(name, size, type, mode) {
  const h = Buffer.alloc(512);
  let pre = '', base = name;
  if (Buffer.byteLength(name) > 100) {
    const i = name.lastIndexOf('/', name.length - 2);
    pre = name.slice(0, i); base = name.slice(i + 1);
    if (Buffer.byteLength(base) > 100 || Buffer.byteLength(pre) > 155) throw new Error('Path too long for the update: ' + name);
  }
  const put = (s, off, len) => h.write(s, off, len, 'utf8');
  put(base, 0, 100);
  put(mode.toString(8).padStart(7, '0') + '\0', 100, 8);
  put('0000000\0', 108, 8); put('0000000\0', 116, 8);
  put(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  put(Math.floor(Date.UTC(2026, 0, 1) / 1000).toString(8).padStart(11, '0') + '\0', 136, 12); // a fixed time
  h.fill(0x20, 148, 156);
  put(type, 156, 1);
  put('ustar\0', 257, 6); put('00', 263, 2);
  put(pre, 345, 155);
  let sum = 0; for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const entries = [];
  for (const p of PARTS) walk(p, entries);
  const chunks = [];
  for (const e of entries) {
    if (e.dir) { chunks.push(header(e.name, 0, '5', 0o755)); continue; }
    chunks.push(header(e.name, e.data.length, '0', e.mode), e.data, Buffer.alloc((512 - (e.data.length % 512)) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  const gz = zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'nexa-app.tar.gz'), gz);
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const latest = {
    version: pkg.version,
    bundle: REPO_RAW + 'nexa-app.tar.gz',
    sha256: sha(gz),
    lock: require('../server/updater').depsHash(path.join(ROOT, 'package-lock.json')),
    released: new Date().toISOString().slice(0, 10),
  };
  fs.writeFileSync(path.join(OUT, 'latest.json'), JSON.stringify(latest, null, 2) + '\n');
  console.log(`Update ${latest.version}: ${(gz.length / 1024 / 1024).toFixed(1)} MB, ${entries.filter((e) => !e.dir).length} files, sha256 ${latest.sha256}`);
}
main();
