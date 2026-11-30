'use strict';
// Updates for the desktop app (Windows, Mac and Linux downloads).
//
// The app checks a small file in the GitHub repo, download/latest.json, when it starts and every few hours.
// When a newer version is listed, it downloads that version's app files (no node_modules, so a few MB),
// checks them against the SHA-256 in latest.json, and unpacks them into the data folder under updates/.
// The next time the app opens, it runs the newer files. People's data is never touched.
//
// When a release changes Nexa's dependencies (package-lock.json), the small update can't carry them,
// so the app says a fresh download is needed instead. NEXA_UPDATES=off turns all of this off.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const LATEST_URL = 'https://raw.githubusercontent.com/nicholaslorizio/astute-nexa/main/download/latest.json';
const DOWNLOAD_PAGE = 'https://github.com/nicholaslorizio/astute-nexa#download';
// Update files are only fetched from the Nexa repo on GitHub.
const ALLOWED = [/^https:\/\/raw\.githubusercontent\.com\/nicholaslorizio\/astute-nexa\//, /^https:\/\/github\.com\/nicholaslorizio\/astute-nexa\//,
  /^https:\/\/objects\.githubusercontent\.com\//, /^https:\/\/release-assets\.githubusercontent\.com\//];
const EVERY_MS = 6 * 3600 * 1000;
const MAX_BUNDLE = 80 * 1024 * 1024;

const status = { enabled: false, current: null, ready: null, download: null, checked_at: null, error: null };

/** '0.10.1' > '0.9.9' */
function newer(a, b) {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0), pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
/** A fingerprint of the installed dependencies in a package-lock.json, leaving out Nexa's own version number. */
function depsHash(lockFile) {
  const lock = readJson(lockFile);
  if (!lock) return null;
  const pk = { ...(lock.packages || {}) };
  const root = pk[''] || {};
  delete pk[''];
  return sha256(JSON.stringify({ deps: root.dependencies || {}, packages: pk }));
}

/** Unpacks a plain (ustar) .tar.gz into dir. Refuses links and anything that would land outside dir. */
function extractTarGz(buf, dir) {
  const tar = zlib.gunzipSync(buf);
  const root = path.resolve(dir);
  const str = (b, s, l) => { const x = b.subarray(s, s + l); const z = x.indexOf(0); return x.subarray(0, z < 0 ? l : z).toString('utf8'); };
  let off = 0, files = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((c) => c === 0)) break;
    const name = (str(h, 345, 155) ? str(h, 345, 155) + '/' : '') + str(h, 0, 100);
    const size = parseInt(str(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    off += 512;
    const data = tar.subarray(off, off + size);
    off += Math.ceil(size / 512) * 512;
    if (type === 'x' || type === 'g') continue; // pax notes (like timestamps): not needed
    const rel = name.replace(/^\.\//, '');
    if (!rel || rel === '.') continue;
    const dest = path.resolve(root, rel);
    if (path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..') || (dest !== root && !dest.startsWith(root + path.sep))) throw new Error('The update has a file outside its folder: ' + rel);
    if (type === '5') { fs.mkdirSync(dest, { recursive: true }); continue; }
    if (type !== '0') throw new Error('The update has a kind of file Nexa does not unpack: ' + rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    files++;
  }
  return files;
}

/** Makes the node_modules of the installed app reachable from an update folder. */
function linkModules(updateDir, baseDir) {
  const target = path.join(baseDir, 'node_modules');
  const link = path.join(updateDir, 'node_modules');
  if (!fs.existsSync(target) || fs.existsSync(link)) return;
  // A junction on Windows needs no admin rights; elsewhere it's a normal folder link.
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

/**
 * Which copy of Nexa to run: the installed one, or a newer update already downloaded.
 * @returns {string|null} the folder of a newer copy, or null to run the installed one
 */
function pickUpdate({ dataDir, baseDir, version }) {
  const cur = readJson(path.join(dataDir, 'updates', 'current.json'));
  if (!cur || !newer(cur.version, version)) return null;
  const dir = path.join(dataDir, 'updates', String(cur.version).replace(/[^0-9.]/g, ''));
  const pkg = readJson(path.join(dir, 'package.json'));
  if (!pkg || pkg.version !== cur.version || !fs.existsSync(path.join(dir, 'server', 'index.js'))) return null;
  // Its dependencies must be the ones installed with the app.
  if (depsHash(path.join(dir, 'package-lock.json')) !== depsHash(path.join(baseDir, 'package-lock.json'))) return null;
  // An update that failed to start three times in a row is skipped, so a bad release can't lock anyone out.
  if ((cur.tries || 0) >= 3) return null;
  try { linkModules(dir, baseDir); } catch (e) { console.log('Could not link the update to its modules:', e.message); return null; }
  try { fs.writeFileSync(path.join(dataDir, 'updates', 'current.json'), JSON.stringify({ ...cur, tries: (cur.tries || 0) + 1 })); } catch { /* read-only: still try */ }
  return dir;
}

/** The update started fine, so it's no longer on trial. */
function markGood(dataDir) {
  const f = path.join(dataDir, 'updates', 'current.json');
  const cur = readJson(f);
  if (cur && cur.tries) { try { fs.writeFileSync(f, JSON.stringify({ ...cur, tries: 0 })); } catch { /* fine */ } }
}

async function getBuffer(url, fetchFn, limit) {
  if (!ALLOWED.some((re) => re.test(url))) throw new Error('Update files only come from the Nexa repo on GitHub.');
  const res = await fetchFn(url, { redirect: 'follow', signal: AbortSignal.timeout(120000), headers: { 'user-agent': 'astute-nexa-desktop' } });
  if (!res.ok) throw new Error(`GitHub said ${res.status}`);
  if (res.url && !ALLOWED.some((re) => re.test(res.url))) throw new Error('The update moved somewhere Nexa does not trust.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > limit) throw new Error('The update is too big.');
  return buf;
}

/** Looks for a newer version once. Downloads and unpacks it when the installed modules fit it. */
async function checkOnce({ dataDir, baseDir, version, fetch: fetchFn = (...a) => fetch(...a), latestUrl = LATEST_URL }) {
  status.checked_at = Date.now();
  const info = JSON.parse((await getBuffer(latestUrl, fetchFn, 64 * 1024)).toString('utf8'));
  if (!info || !/^\d+\.\d+\.\d+$/.test(String(info.version))) throw new Error('latest.json has no version.');
  const running = status.current || version;
  if (!newer(info.version, running)) { status.ready = null; status.download = null; return 'up-to-date'; }
  // The installed node_modules must match the new version's, or only a fresh download will do.
  if (info.lock && info.lock !== depsHash(path.join(baseDir, 'package-lock.json'))) {
    status.download = { version: info.version, url: DOWNLOAD_PAGE };
    return 'needs-download';
  }
  const updates = path.join(dataDir, 'updates');
  const dir = path.join(updates, info.version);
  const cur = readJson(path.join(updates, 'current.json'));
  if (cur && cur.version === info.version && fs.existsSync(path.join(dir, 'server', 'index.js'))) { status.ready = info.version; return 'ready'; }
  const buf = await getBuffer(String(info.bundle || ''), fetchFn, MAX_BUNDLE);
  if (!info.sha256 || sha256(buf) !== String(info.sha256).toLowerCase()) throw new Error('The update did not match its checksum, so it was not used.');
  const tmp = dir + '.part';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  extractTarGz(buf, tmp);
  const pkg = readJson(path.join(tmp, 'package.json'));
  if (!pkg || pkg.version !== info.version || !fs.existsSync(path.join(tmp, 'server', 'index.js'))) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('The update is missing files.'); }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  fs.writeFileSync(path.join(updates, 'current.json'), JSON.stringify({ version: info.version, at: Date.now() }));
  // Keep only the new copy and the one running now.
  for (const d of fs.readdirSync(updates)) {
    if (d === 'current.json' || d === info.version || d === status.current) continue;
    try { fs.rmSync(path.join(updates, d), { recursive: true, force: true }); } catch { /* in use: next time */ }
  }
  status.ready = info.version;
  console.log(`Astute Nexa ${info.version} is downloaded. It starts the next time the app opens.`);
  return 'ready';
}

/** Checks now and every few hours, in the background. */
function watch(opts) {
  status.enabled = true;
  status.current = opts.version;
  const run = () => checkOnce(opts).then(() => { status.error = null; }).catch((e) => { status.error = e.message; console.log('Update check:', e.message); });
  setTimeout(run, opts.firstDelay ?? 20000).unref();
  setInterval(run, EVERY_MS).unref();
}

// The desktop launcher sets NEXA_DESKTOP=1. The Windows app from version 0.1.0 is a single .exe made with Node's
// single executable feature, which is also how it's recognised.
const isSea = () => { try { return require('node:sea').isSea(); } catch { return false; } };
const enabled = (env = process.env, sea = isSea) => (env.NEXA_DESKTOP === '1' || sea()) && !['off', '0', 'false'].includes(String(env.NEXA_UPDATES || '').toLowerCase());
/** What the app shows people: nothing, "close and reopen", or "download the new version". */
function publicStatus() {
  if (!status.enabled) return null;
  return { current: status.current, ready: status.ready, download: status.download };
}

module.exports = { depsHash, pickUpdate, markGood, checkOnce, watch, enabled, publicStatus, extractTarGz, newer, status, LATEST_URL };
