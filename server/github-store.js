'use strict';
// Keeps the online version's data in a private GitHub repo, for hosts whose disk is wiped on restart
// (like Render's free plan). On start it downloads every workspace; while running it uploads the
// workspaces that changed, at most once a minute, and once more when the host stops the server.
// Each save starts from what is on GitHub at that moment, so during a deploy, when the old and new
// copies of the server run side by side for a little while, neither copy wipes out the other's saves.
// The repo holds one commit with no history, so it never grows past the data itself.
// Settings: NEXA_GITHUB_REPO (owner/name), NEXA_GITHUB_TOKEN (fine-grained, Contents read and write
// on that repo only), NEXA_GITHUB_BRANCH (default main).
// With NEXA_DATA_KEY set, every file is locked (AES-256-GCM) before it goes to GitHub, so the data repo
// holds nothing readable. Files saved before the key was set are still read, and are locked on the next
// save. A file locked with a key this server doesn't have stops the start with a clear message, and
// nothing is overwritten. To change the key, put the old one in NEXA_DATA_OLD_KEYS (comma separated).
// Backups: the first save of each day also keeps the day's starting copy of every workspace under
// backups/<date>/, for BACKUP_DAYS days. They point at blobs already on GitHub, so they cost no upload.
// restoreBackup() puts one back; the running server brings it in at its next check.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const MAX_BLOB = 95 * 1024 * 1024; // GitHub refuses files over 100 MB
const BACKUP_DAYS = 14;
const MAGIC = Buffer.from('NXE1'); // a locked file starts with this, then the key's id, iv, tag and data

/** A data key from its setting, with a short id saved beside each locked file so the right key is found. */
function dataKey(secret) {
  const s = String(secret || '').trim();
  if (s.length < 32) throw new Error('NEXA_DATA_KEY must be at least 32 characters. Make one with: openssl rand -base64 32');
  return {
    key: crypto.createHash('sha256').update('astute-nexa data key\0' + s).digest(),
    id: crypto.createHash('sha256').update('astute-nexa data key id\0' + s).digest().subarray(0, 8),
  };
}
function dataKeysFromEnv(env) {
  const cur = String(env.NEXA_DATA_KEY || '').trim();
  const old = String(env.NEXA_DATA_OLD_KEYS || '').split(',').map((x) => x.trim()).filter(Boolean);
  return { dataKey: cur || null, oldDataKeys: old };
}

function createGithubStore({ repo, token, branch = 'main', dataDir, api = 'https://api.github.com', intervalMs = 60000, log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), dataKey: currentKey = null, oldDataKeys = [], now = () => new Date() }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) throw new Error('NEXA_GITHUB_REPO must look like owner/name');
  if (!token) throw new Error('NEXA_GITHUB_TOKEN is missing');
  const lock = currentKey ? dataKey(currentKey) : null;
  const keys = [...(lock ? [lock] : []), ...oldDataKeys.map((k) => { try { return dataKey(k); } catch { throw new Error('every key in NEXA_DATA_OLD_KEYS must be at least 32 characters'); } })];
  const encId = lock ? lock.id.toString('hex') : null; // what a file saved now is locked with (null: not locked)
  const wsRoot = path.join(dataDir, 'workspaces');
  const saved = new Map(); // path in repo -> { sha1 of content, mtime key } as last restored, pulled or uploaded
  let tree = new Map(); // path in repo -> blob sha as this server last saw it on GitHub
  const baseMeta = new Map(); // path in repo -> settings (meta table) as last restored, pulled or uploaded
  let seen = { commit: null, files: new Map() }; // the last commit read from GitHub, and its files
  let timers = [];
  let queue = Promise.resolve();
  let release = () => true; // closes an open workspace so a newer copy can replace it (set by start)
  const applied = new Set(); // restore requests this server has carried out (by the request's blob sha)
  const unreadable = new Map(); // path -> blob sha this server couldn't unlock, so it isn't fetched every minute

  async function gh(method, url, body) {
    for (let attempt = 0; ; attempt++) {
      let r;
      try {
        r = await fetch(api + url, {
          method,
          headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'astute-nexa', ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(30000),
        });
      } catch (e) {
        // GitHub could not be reached at all (network down, DNS, timeout): try again a few times.
        if (attempt >= 3) throw new Error(`GitHub ${method} ${url.split('?')[0]} could not be reached: ${e.message}`);
        await sleep(2000 * (attempt + 1));
        continue;
      }
      if (r.ok) return r.status === 204 ? null : r.json();
      if (r.status === 404 || r.status === 409) { const e = new Error('GitHub ' + r.status); e.status = r.status; throw e; }
      if (attempt >= 3 || (r.status < 500 && r.status !== 403 && r.status !== 429)) throw new Error(`GitHub ${method} ${url.split('?')[0]} failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
      await sleep(2000 * (attempt + 1));
    }
  }
  const R = '/repos/' + repo;
  const wsPath = (p) => { const m = /^workspaces\/([a-z0-9-]+)\.db\.gz$/.exec(p); return m && m[1]; };
  const restorePath = (p) => { const m = /^restore\/([a-z0-9-]+)$/.exec(p); return m && m[1]; };
  const backupDay = (p) => { const m = /^backups\/(\d{4}-\d{2}-\d{2})[^/]*\//.exec(p); return m && m[1]; };
  const today = () => now().toISOString().slice(0, 10);

  function sealed(buf) {
    if (!lock) return buf;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', lock.key, iv);
    const data = Buffer.concat([c.update(buf), c.final()]);
    return Buffer.concat([MAGIC, lock.id, iv, c.getAuthTag(), data]);
  }
  /** Unlocks a file read from GitHub. Files saved before encryption was turned on are read as they are. */
  function opened(p, buf) {
    if (buf.length < 40 || !buf.subarray(0, 4).equals(MAGIC)) return { buf, enc: null };
    const id = buf.subarray(4, 12);
    const k = keys.find((x) => x.id.equals(id));
    const fail = (msg) => { const e = new Error(msg); e.permanent = true; e.locked = true; return e; };
    if (!k) throw fail(`${p} on GitHub is locked with a data key this server doesn't have. Set NEXA_DATA_KEY to the key it was saved with${lock ? ', or add that key to NEXA_DATA_OLD_KEYS' : ''}. Nothing was changed.`);
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', k.key, buf.subarray(12, 24));
      d.setAuthTag(buf.subarray(24, 40));
      return { buf: Buffer.concat([d.update(buf.subarray(40)), d.final()]), enc: k.id.toString('hex') };
    } catch {
      throw fail(`${p} on GitHub could not be unlocked: it was changed or damaged after it was saved. Nothing was changed.`);
    }
  }
  const dbOf = (name) => path.join(wsRoot, name, 'nexa.db');

  /** The commit on GitHub now and its files, or an empty list when the branch doesn't exist yet. */
  async function remote() {
    let ref;
    try { ref = await gh('GET', `${R}/git/ref/heads/${encodeURIComponent(branch)}`); } catch (e) {
      if (e.status === 404) return { commit: null, files: new Map() };
      throw e;
    }
    const commit = ref.object.sha;
    if (commit === seen.commit) return { commit, files: new Map(seen.files) };
    const c = await gh('GET', `${R}/git/commits/${commit}`);
    const t = await gh('GET', `${R}/git/trees/${c.tree.sha}?recursive=1`);
    const files = new Map();
    for (const item of t.tree || []) if (item.type === 'blob') files.set(item.path, item.sha);
    seen = { commit, files };
    return { commit, files: new Map(files) };
  }

  async function fetchBlob(p, sha) {
    const b = await gh('GET', `${R}/git/blobs/${sha}`);
    const o = opened(p, Buffer.from(b.content, 'base64'));
    return { buf: wsPath(p) ? zlib.gunzipSync(o.buf) : o.buf, enc: o.enc };
  }
  // Puts a downloaded file in place. It runs without pausing, so no request can open the old copy halfway.
  function install(p, sha, { buf, enc }) {
    const name = wsPath(p);
    const dest = name ? dbOf(name) : path.join(dataDir, 'cloud-secret');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.incoming';
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    for (const ext of ['-wal', '-shm']) fs.rmSync(dest + ext, { force: true });
    fs.renameSync(tmp, dest);
    saved.set(p, { hash: sha1(buf), key: mtimeKey(dest), enc });
    tree.set(p, sha);
    if (name) baseMeta.set(p, metaOf(dest));
  }

  /** Downloads every saved workspace into the data folder. Call before the server starts. */
  async function restore() {
    fs.mkdirSync(wsRoot, { recursive: true });
    let r;
    try {
      // An empty repo answers 409, and a missing branch 404: both mean the settings need fixing.
      r = await remote();
      if (!r.commit) { const e = new Error(`can't find branch ${branch} in the GitHub repo ${repo}. Check NEXA_GITHUB_REPO and that the token can reach that repo.`); e.permanent = true; throw e; }
    } catch (e) {
      if (e.status === 409) { const e2 = new Error(`the GitHub repo ${repo} is empty. Add a README to it on GitHub, then restart.`); e2.permanent = true; throw e2; }
      throw e;
    }
    let n = 0;
    for (const [p, sha] of r.files) {
      if (wsPath(p) || p === 'cloud-secret') { install(p, sha, await fetchBlob(p, sha)); if (wsPath(p)) n++; } else tree.set(p, sha);
      if (restorePath(p)) applied.add(sha); // the restored copy came in with everything else
    }
    log(`GitHub save: restored ${n} workspace${n === 1 ? '' : 's'}.`);
    return n;
  }

  const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
  function mtimeKey(db) {
    let k = '';
    for (const f of [db, db + '-wal']) { try { const s = fs.statSync(f); k += s.mtimeMs + ':' + s.size + ';'; } catch { k += '-;'; } }
    return k;
  }
  // A clean copy of a workspace's database, the same however its write-ahead log happens to look.
  function snapshot(name) {
    const tmp = path.join(os.tmpdir(), `nexa-save-${name}-${process.pid}.db`);
    fs.rmSync(tmp, { force: true });
    const d = new DatabaseSync(dbOf(name), { readOnly: true });
    try { d.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`); } finally { d.close(); }
    const raw = fs.readFileSync(tmp);
    fs.rmSync(tmp, { force: true });
    return raw;
  }
  // The settings (the meta table) of a database file, or null when it can't be read.
  function metaOf(file) {
    let d;
    try {
      d = new DatabaseSync(file, { readOnly: true });
      return new Map(d.prepare('SELECT k, v FROM meta').all().map((r) => [r.k, r.v]));
    } catch { return null; } finally { try { d && d.close(); } catch {} }
  }
  function metaOfBuffer(buf) {
    const tmp = path.join(os.tmpdir(), `nexa-meta-${process.pid}-${crypto.randomBytes(4).toString('hex')}.db`);
    try { fs.writeFileSync(tmp, buf, { mode: 0o600 }); return metaOf(tmp); } finally { fs.rmSync(tmp, { force: true }); }
  }
  // A workspace changed on both copies keeps this copy's version, but a setting changed only on the other
  // copy (for example a key an owner saved there during a deploy) is brought in, so it isn't lost.
  // Returns how many settings were brought in.
  function mergeSettings(p, name, incoming) {
    const base = baseMeta.get(p);
    if (!base || !incoming) return 0;
    const changes = [];
    let here;
    try {
      here = metaOf(dbOf(name));
      if (!here) return 0;
      for (const k of new Set([...base.keys(), ...incoming.keys()])) {
        const was = base.get(k), theirs = incoming.get(k), ours = here.get(k);
        if (theirs !== was && ours === was) changes.push([k, theirs]);
      }
      if (!changes.length) return 0;
      const d = new DatabaseSync(dbOf(name));
      try {
        d.exec('PRAGMA busy_timeout = 5000');
        const put = d.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
        const del = d.prepare('DELETE FROM meta WHERE k = ?');
        d.exec('BEGIN');
        for (const [k, v] of changes) v === undefined ? del.run(k) : put.run(k, v);
        d.exec('COMMIT');
      } finally { d.close(); }
      return changes.length;
    } catch (e) {
      log(`GitHub save: couldn't bring in settings for workspace ${name}: ${e.message}`);
      return 0;
    }
  }

  /** True when a workspace was changed here since it was last restored, pulled or uploaded. */
  function changedHere(p, name) {
    const s = saved.get(p);
    if (!s) return true;
    const key = mtimeKey(dbOf(name));
    if (s.key === key) return false;
    const hash = sha1(snapshot(name));
    if (hash === s.hash) { saved.set(p, { hash, key }); return false; }
    return true;
  }

  // Brings in workspaces another copy of the server saved since this one last looked. This matters
  // during a deploy, when the old copy keeps running (and saves once more as it stops) after the new
  // copy has restored. A workspace changed on both sides keeps this copy's version.
  async function pull(r) {
    for (const [p, sha] of r.files) {
      const name = wsPath(p);
      if (!name || tree.get(p) === sha) continue;
      // A backup put back with restoreBackup() replaces this server's copy even if it changed here.
      const restoring = r.files.get('restore/' + name) === undefined ? false : !applied.has(r.files.get('restore/' + name));
      if (unreadable.get(p) === sha) continue;
      let got;
      try { got = await fetchBlob(p, sha); } catch (e) {
        if (!e.locked) throw e;
        // Another copy saved it with a key this one lacks (during a deploy that changes the key). Leave it
        // on GitHub as it is: it's not marked as seen, so this server never counts it as deleted here.
        log('GitHub save: ' + e.message);
        unreadable.set(p, sha);
        continue;
      }
      // From here to the end of the loop body nothing waits, so the workspace can't change in between.
      if (fs.existsSync(dbOf(name))) {
        if (!restoring && changedHere(p, name)) {
          const n = mergeSettings(p, name, metaOfBuffer(got.buf));
          log(`GitHub save: workspace ${name} changed in two places; keeping this server's copy` + (n ? ` and bringing in ${n} setting${n === 1 ? '' : 's'} changed only on the other copy.` : '.'));
          tree.set(p, sha); // this server's copy replaces it on the next save
          baseMeta.set(p, metaOfBuffer(got.buf));
          continue;
        }
        if (!release(name)) continue;
      }
      install(p, sha, got);
      if (restoring) applied.add(r.files.get('restore/' + name));
      log(restoring ? `GitHub save: put back the backup of workspace ${name}.` : `GitHub save: brought in the newer copy of workspace ${name}.`);
    }
    // A restore whose backup this server already has (it was restored before the server started) is done too.
    for (const [p, sha] of r.files) {
      const name = restorePath(p);
      if (name && !applied.has(sha) && tree.get('workspaces/' + name + '.db.gz') === r.files.get('workspaces/' + name + '.db.gz')) applied.add(sha);
    }
  }

  function changedFiles() {
    const out = [];
    const secret = path.join(dataDir, 'cloud-secret');
    if (fs.existsSync(secret)) {
      const buf = fs.readFileSync(secret);
      const s = saved.get('cloud-secret');
      if (s?.hash !== sha1(buf) || s.enc !== encId) out.push({ path: 'cloud-secret', buf: sealed(buf), hash: sha1(buf) });
    }
    for (const name of fs.existsSync(wsRoot) ? fs.readdirSync(wsRoot) : []) {
      if (!/^[a-z0-9-]+$/.test(name)) continue;
      if (!fs.existsSync(dbOf(name))) continue;
      const p = `workspaces/${name}.db.gz`;
      const key = mtimeKey(dbOf(name));
      const s = saved.get(p);
      // Unchanged and already saved the way this server saves now (locked with the current key, or not locked).
      if (s?.key === key && s.enc === encId) continue;
      const raw = snapshot(name);
      const hash = sha1(raw);
      if (s?.hash === hash && s.enc === encId) { saved.set(p, { hash, key, enc: encId }); continue; }
      const buf = sealed(zlib.gzipSync(raw, { level: 6 }));
      if (buf.length > MAX_BLOB) { log(`GitHub save: workspace ${name} is too big to save (${Math.round(buf.length / 1048576)} MB).`); continue; }
      out.push({ path: p, buf, hash, key, meta: metaOfBuffer(raw) });
    }
    return out;
  }

  async function saveOnce({ pullFirst = true } = {}) {
    for (let tries = 0; ; tries++) {
      const r = await remote();
      if (pullFirst) await pull(r);
      // A workspace with a backup waiting to be put back isn't uploaded, or it would undo the restore.
      const waiting = (fp) => { const name = wsPath(fp); const m = name && r.files.get('restore/' + name); return !!m && !applied.has(m); };
      const files = changedFiles().filter((f) => !waiting(f.path));
      // Start from what is on GitHub now, not from what this server restored, so another copy's saves are kept.
      const next = new Map(r.files);
      // Drop workspaces deleted here. One this server never had, or that changed on GitHub since, stays.
      let dropped = 0;
      for (const [p, sha] of [...next]) {
        const name = wsPath(p);
        if (name && !fs.existsSync(dbOf(name)) && tree.get(p) === sha) { next.delete(p); dropped++; }
        if (restorePath(p) && applied.has(sha)) { next.delete(p); dropped++; } // done: the request goes
      }
      if (!files.length && !dropped) return 0;
      // The day's first save keeps the day's starting copy of every workspace, and lets go of old backups.
      const day = today();
      if (![...next.keys()].some((p) => p.startsWith(`backups/${day}/`))) {
        for (const [p, sha] of r.files) if (wsPath(p) || p === 'cloud-secret') next.set(`backups/${day}/${p.replace(/^workspaces\//, '')}`, sha);
      }
      const cutoff = new Date(Date.parse(day) - (BACKUP_DAYS - 1) * 86400000).toISOString().slice(0, 10);
      for (const p of [...next.keys()]) if (backupDay(p) && backupDay(p) < cutoff) next.delete(p);
      for (const f of files) {
        const b = await gh('POST', `${R}/git/blobs`, { content: f.buf.toString('base64'), encoding: 'base64' });
        next.set(f.path, b.sha);
      }
      const t = await gh('POST', `${R}/git/trees`, { tree: [...next].map(([p, sha]) => ({ path: p, mode: '100644', type: 'blob', sha })) });
      const c = await gh('POST', `${R}/git/commits`, { message: 'Astute Nexa data ' + new Date().toISOString(), tree: t.sha, parents: [] });
      // If another copy saved while this one was uploading, start over from its save.
      const now = await remote().then((x) => x.commit, () => r.commit);
      if (now !== r.commit && tries < 3) { log('GitHub save: another server saved at the same moment; merging again.'); continue; }
      if (r.commit) await gh('PATCH', `${R}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: c.sha, force: true });
      else await gh('POST', `${R}/git/refs`, { ref: 'refs/heads/' + branch, sha: c.sha });
      for (const f of files) tree.set(f.path, next.get(f.path));
      for (const [p] of tree) if (wsPath(p) && !next.has(p)) tree.delete(p);
      seen = { commit: c.sha, files: new Map(next) };
      for (const f of files) { saved.set(f.path, { hash: f.hash, key: f.key, enc: encId }); if (f.meta !== undefined) baseMeta.set(f.path, f.meta); }
      return files.length;
    }
  }

  // Saves and pulls take turns, so they never overlap.
  function exclusive(fn) {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }
  /** Uploads whatever changed, after bringing in newer saves from another copy. */
  function save() {
    return exclusive(() => saveOnce()).catch((e) => { log('GitHub save failed: ' + e.message); return -1; });
  }
  /** Only brings in newer saves from another copy. */
  function sync() {
    return exclusive(async () => { await pull(await remote()); }).catch((e) => { log('GitHub check failed: ' + e.message); });
  }
  /**
   * Saves every minute. For the first few minutes it also checks every 10 seconds for the old copy's
   * last save during a deploy. opts.release(name) should close that workspace if it is open, and
   * return false if it can't be replaced right now.
   */
  function start(opts = {}) {
    if (timers.length) return;
    if (opts.release) release = opts.release;
    const fastMs = opts.fastMs ?? 10000, fastForMs = opts.fastForMs ?? 3 * 60000;
    const fast = setInterval(sync, fastMs);
    const slow = setInterval(save, intervalMs);
    const endFast = setTimeout(() => clearInterval(fast), fastForMs);
    timers = [fast, slow, endFast];
    for (const t of timers) t.unref();
  }
  /** The last save as the server stops. It skips pulling, since this copy is going away. */
  async function stop() {
    for (const t of timers) { clearInterval(t); clearTimeout(t); }
    timers = [];
    return exclusive(() => saveOnce({ pullFirst: false })).catch((e) => { log('GitHub save failed: ' + e.message); return -1; });
  }

  /** The backups on GitHub, newest first: [{ dir, day, workspaces: [names] }]. */
  async function listBackups() {
    const r = await remote();
    const dirs = new Map();
    for (const p of r.files.keys()) {
      const m = /^backups\/([^/]+)\/([a-z0-9-]+)\.db\.gz$/.exec(p);
      if (!m) continue;
      if (!dirs.has(m[1])) dirs.set(m[1], { dir: m[1], day: m[1].slice(0, 10), workspaces: [] });
      dirs.get(m[1]).workspaces.push(m[2]);
    }
    return [...dirs.values()].sort((a, b) => (a.dir < b.dir ? 1 : -1));
  }
  /**
   * Puts a workspace back as it was in a backup. The copy on GitHub now is kept as a backup first, so a
   * restore can itself be undone. The running server brings the restored copy in at its next check.
   */
  async function restoreBackup(name, dir) {
    if (!/^[a-z0-9-]+$/.test(name || '')) throw new Error('give the workspace name, like acme');
    for (let tries = 0; ; tries++) {
      const r = await remote();
      if (!r.commit) throw new Error('there is nothing saved on GitHub yet');
      const from = `backups/${dir}/${name}.db.gz`;
      const sha = r.files.get(from);
      if (!sha) throw new Error(`there is no backup of ${name} from ${dir}. See the list of backups.`);
      const ws = `workspaces/${name}.db.gz`;
      const next = new Map(r.files);
      const stamp = now().toISOString().replace(/[-:]/g, '').slice(0, 15);
      if (next.has(ws)) next.set(`backups/${today()}-before-restore-${stamp.slice(9)}/${name}.db.gz`, next.get(ws));
      next.set(ws, sha);
      const req = await gh('POST', `${R}/git/blobs`, { content: Buffer.from(`${sha} ${stamp}\n`).toString('base64'), encoding: 'base64' });
      next.set('restore/' + name, req.sha);
      const t = await gh('POST', `${R}/git/trees`, { tree: [...next].map(([p, s]) => ({ path: p, mode: '100644', type: 'blob', sha: s })) });
      const c = await gh('POST', `${R}/git/commits`, { message: `Astute Nexa: put back ${name} from ${dir}`, tree: t.sha, parents: [] });
      const nowCommit = await remote().then((x) => x.commit, () => r.commit);
      if (nowCommit !== r.commit && tries < 3) continue;
      await gh('PATCH', `${R}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: c.sha, force: true });
      seen = { commit: c.sha, files: new Map(next) };
      return { workspace: name, from: dir };
    }
  }

  return { restore, save, sync, start, stop, listBackups, restoreBackup };
}

// How often changed workspaces are saved to GitHub. Every save uploads each changed workspace whole, and a workspace
// with Shield computers reporting changes every minute, so saving every minute adds up to tens of GB a month of
// the host's bandwidth. A deploy or stop still saves first, so this only matters if the server crashes.
const saveMinutes = (env) => { const n = +env.NEXA_GITHUB_SAVE_MINUTES; return n >= 1 && n <= 60 ? n : 5; };

function githubStoreFromEnv(env, dataDir) {
  if (!env.NEXA_GITHUB_REPO) return null;
  return createGithubStore({ repo: env.NEXA_GITHUB_REPO, token: env.NEXA_GITHUB_TOKEN, branch: env.NEXA_GITHUB_BRANCH || 'main', dataDir, intervalMs: saveMinutes(env) * 60000, ...dataKeysFromEnv(env), ...(env.NEXA_GITHUB_API ? { api: env.NEXA_GITHUB_API } : {}) });
}

module.exports = { createGithubStore, githubStoreFromEnv, saveMinutes, BACKUP_DAYS };
