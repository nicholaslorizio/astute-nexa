'use strict';
// Fingerprinted scripts and styles (server/assets.js), keep-alive timing and the database settings.
const test = require('node:test');
const assert = require('node:assert');
const { startServer } = require('./helpers');
const { keepAlive } = require('../server/index');
const { openDb } = require('../server/db');

test('the app page fingerprints every script and style, and those are kept for a year', async () => {
  const srv = await startServer();
  try {
    const c = srv.client();
    const page = await c.get('/');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const html = page.buf.toString();
    const refs = [...html.matchAll(/(?:src|href)="(\/(?:js|shared|addon|css)\/[a-z0-9-]+\.(?:js|css))(\?v=[\w-]+)?"/g)];
    assert.ok(refs.length > 20, 'the page names its scripts');
    for (const [, url, v] of refs) {
      assert.ok(v || url.startsWith('/addon/'), `${url} has a fingerprint`);
    }
    // a fingerprinted file is kept for a year, the same file without it is checked every time
    const withV = refs.find(([, url, v]) => url === '/js/core.js' && v);
    const kept = await c.get(withV[1] + withV[2]);
    assert.equal(kept.status, 200);
    assert.equal(kept.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal((await c.get('/js/core.js')).headers.get('cache-control'), 'no-cache');
    const shared = refs.find(([, url, v]) => url.startsWith('/shared/') && v);
    assert.equal((await c.get(shared[1] + shared[2])).headers.get('cache-control'), 'public, max-age=31536000, immutable');
    const css = refs.find(([, url, v]) => url === '/css/nexa.css' && v);
    assert.equal((await c.get(css[1] + css[2])).headers.get('cache-control'), 'public, max-age=31536000, immutable');
    // fonts are kept for a day
    assert.equal((await c.get('/fonts/inter-latin-400-normal.woff2')).headers.get('cache-control'), 'public, max-age=86400');
    // the page answers 304 when the browser already has it, and keeps its security headers
    const again = await c.get('/', undefined, { 'if-none-match': page.headers.get('etag') });
    assert.equal(again.status, 304);
    assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.equal((await c.get('/index.html')).buf.toString(), html);
  } finally { await srv.stop(); }
});

test('an add-on file asked for with its fingerprint is kept for a year', { skip: !process.env.NEXA_ADDON }, async () => {
  const srv = await startServer();
  try {
    const c = srv.client();
    const html = (await c.get('/')).buf.toString();
    const m = html.match(/src="(\/addon\/addon\.js)\?(v=[\w-]+)"/);
    assert.ok(m, 'the add-on script has a fingerprint');
    assert.equal((await c.get(`${m[1]}?${m[2]}`)).headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal((await c.get(m[1])).headers.get('cache-control'), 'no-cache');
  } finally { await srv.stop(); }
});

test('connections are kept open longer than a proxy keeps them', () => {
  const s = keepAlive(require('node:http').createServer());
  assert.equal(s.keepAliveTimeout, 120000);
  assert.ok(s.headersTimeout > s.keepAliveTimeout);
});

test('a workspace database waits for a busy file and writes in WAL mode', () => {
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-db-'));
  try {
    const { db } = openDb(path.join(dir, 'nexa.db'));
    const one = (sql) => Object.values(db.prepare(sql).get())[0];
    assert.equal(one('PRAGMA journal_mode'), 'wal');
    assert.equal(one('PRAGMA busy_timeout'), 5000);
    assert.equal(one('PRAGMA synchronous'), 1); // NORMAL
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
