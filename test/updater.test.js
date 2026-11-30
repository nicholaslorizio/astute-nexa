'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const U = require('../server/updater');

const ROOT = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-upd-'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// A tiny ustar .tar.gz with the given files ({ name: text }).
function tarGz(files, type = '0') {
  const parts = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(name, 0, 100); h.write('0000644\0', 100); h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.fill(0x20, 148, 156); h.write(type, 156); h.write('ustar\0', 257); h.write('00', 263);
    let s = 0; for (const b of h) s += b; h.write(s.toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

const LOCK = JSON.stringify({ name: 'x', version: '0.2.0', packages: { '': { version: '0.2.0', dependencies: { a: '1' } }, 'node_modules/a': { version: '1.0.0' } } });
function fakeBase(lock = LOCK) {
  const base = tmp();
  fs.mkdirSync(path.join(base, 'node_modules', 'fake-dep'), { recursive: true });
  fs.writeFileSync(path.join(base, 'node_modules', 'fake-dep', 'index.js'), 'module.exports = 42;');
  fs.writeFileSync(path.join(base, 'package-lock.json'), lock);
  return base;
}
function fakeFetch(map) {
  const calls = [];
  const f = async (url) => { calls.push(url); if (!(url in map)) return new Response('nope', { status: 404 }); const v = map[url]; return new Response(v, { status: 200 }); };
  f.calls = calls;
  return f;
}
const LATEST = 'https://raw.githubusercontent.com/nicholaslorizio/astute-nexa/main/download/latest.json';
const BUNDLE = 'https://raw.githubusercontent.com/nicholaslorizio/astute-nexa/main/download/nexa-app.tar.gz';

test('desktop updates', async (t) => {
  await t.test('compares versions', () => {
    assert.equal(U.newer('0.10.0', '0.9.9'), true);
    assert.equal(U.newer('0.2.0', '0.2.0'), false);
    assert.equal(U.newer('0.1.9', '0.2.0'), false);
  });

  await t.test('only runs in the desktop app, and can be turned off', () => {
    assert.equal(U.enabled({}), false);
    assert.equal(U.enabled({ NEXA_DESKTOP: '1' }), true);
    assert.equal(U.enabled({}, () => true), true, 'the Windows app is recognised by its single .exe');
    assert.equal(U.enabled({ NEXA_DESKTOP: '1', NEXA_UPDATES: 'off' }), false);
  });

  await t.test('refuses an update that writes outside its folder', () => {
    assert.throws(() => U.extractTarGz(tarGz({ '../evil.js': 'x' }), tmp()), /outside its folder/);
    assert.throws(() => U.extractTarGz(tarGz({ 'link': 'x' }, '2'), tmp()), /kind of file/);
  });

  await t.test('downloads, checks and unpacks a newer version, then the app picks it', async () => {
    const lock = LOCK.replace(/0\.2\.0/g, '0.3.0'); // only Nexa's own version differs
    const base = fakeBase(lock), data = tmp();
    const bundle = tarGz({ 'package.json': JSON.stringify({ version: '0.3.0' }), 'package-lock.json': lock,
      'server/index.js': "module.exports = { dep: require('fake-dep') };" });
    const f = fakeFetch({ [LATEST]: JSON.stringify({ version: '0.3.0', bundle: BUNDLE, sha256: sha(bundle), lock: U.depsHash(path.join(base, 'package-lock.json')) }), [BUNDLE]: bundle });
    assert.equal(await U.checkOnce({ dataDir: data, baseDir: base, version: '0.2.0', fetch: f }), 'ready');
    assert.equal(U.status.ready, '0.3.0');
    const dir = U.pickUpdate({ dataDir: data, baseDir: base, version: '0.2.0' });
    assert.equal(dir, path.join(data, 'updates', '0.3.0'));
    // the update finds the installed app's modules
    assert.equal(require(path.join(dir, 'server', 'index.js')).dep, 42);
    // the running version being newer or equal means nothing to pick
    assert.equal(U.pickUpdate({ dataDir: data, baseDir: base, version: '0.3.0' }), null);
    // a second check finds it already there
    assert.equal(await U.checkOnce({ dataDir: data, baseDir: base, version: '0.2.0', fetch: f }), 'ready');
    assert.equal(f.calls.filter((u) => u === BUNDLE).length, 1);
  });

  await t.test('an update that keeps failing to start is skipped', () => {
    const lock = LOCK.replace(/0\.2\.0/g, '0.3.0'); // only Nexa's own version differs
    const base = fakeBase(lock), data = tmp();
    const dir = path.join(data, 'updates', '0.3.0');
    fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'server', 'index.js'), '');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '0.3.0' }));
    fs.writeFileSync(path.join(dir, 'package-lock.json'), lock);
    fs.writeFileSync(path.join(data, 'updates', 'current.json'), JSON.stringify({ version: '0.3.0' }));
    for (let i = 0; i < 3; i++) assert.ok(U.pickUpdate({ dataDir: data, baseDir: base, version: '0.2.0' }));
    assert.equal(U.pickUpdate({ dataDir: data, baseDir: base, version: '0.2.0' }), null);
    U.markGood(data);
    assert.ok(U.pickUpdate({ dataDir: data, baseDir: base, version: '0.2.0' }));
  });

  await t.test('a bad checksum, a strange host or new dependencies are not installed', async () => {
    const base = fakeBase(), data = tmp();
    const bundle = tarGz({ 'package.json': JSON.stringify({ version: '0.3.0' }) });
    const lockSha = U.depsHash(path.join(base, 'package-lock.json'));
    await assert.rejects(U.checkOnce({ dataDir: data, baseDir: base, version: '0.2.0',
      fetch: fakeFetch({ [LATEST]: JSON.stringify({ version: '0.3.0', bundle: BUNDLE, sha256: 'ab'.repeat(32), lock: lockSha }), [BUNDLE]: bundle }) }), /checksum/);
    await assert.rejects(U.checkOnce({ dataDir: data, baseDir: base, version: '0.2.0',
      fetch: fakeFetch({ [LATEST]: JSON.stringify({ version: '0.3.0', bundle: 'https://evil.example/x.tgz', sha256: sha(bundle), lock: lockSha }) }) }), /Nexa repo/);
    U.status.current = null;
    assert.equal(await U.checkOnce({ dataDir: data, baseDir: base, version: '0.2.0',
      fetch: fakeFetch({ [LATEST]: JSON.stringify({ version: '0.3.0', bundle: BUNDLE, sha256: sha(bundle), lock: 'cd'.repeat(32) }) }) }), 'needs-download');
    assert.equal(U.status.download.version, '0.3.0');
    assert.ok(!fs.existsSync(path.join(data, 'updates', '0.3.0')));
    assert.equal(await U.checkOnce({ dataDir: data, baseDir: base, version: '0.3.0',
      fetch: fakeFetch({ [LATEST]: JSON.stringify({ version: '0.3.0' }) }) }), 'up-to-date');
  });

  await t.test('the update maker makes something the app can unpack', () => {
    const out = tmp();
    execFileSync(process.execPath, [path.join(ROOT, 'desktop', 'make-update.js')], { env: { ...process.env, OUT: out }, stdio: 'pipe' });
    const latest = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'));
    const gz = fs.readFileSync(path.join(out, 'nexa-app.tar.gz'));
    assert.equal(latest.version, require('../package.json').version);
    assert.equal(latest.sha256, sha(gz));
    assert.equal(latest.lock, U.depsHash(path.join(ROOT, 'package-lock.json')));
    const into = tmp();
    U.extractTarGz(gz, into);
    assert.ok(fs.existsSync(path.join(into, 'server', 'index.js')));
    assert.ok(fs.existsSync(path.join(into, 'public', 'js', 'admin.js')));
    assert.ok(!fs.existsSync(path.join(into, 'node_modules')));
    // the system tar reads it too
    execFileSync('tar', ['-tzf', path.join(out, 'nexa-app.tar.gz')], { stdio: 'pipe' });
  });
});
