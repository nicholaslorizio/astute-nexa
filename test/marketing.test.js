'use strict';
// News and offers from Astute Nexa: the owner's email kept at sign-up, the opt-out box, the profile setting,
// the unsubscribe link, and the list of owners the cloud host keeps for updates and the Marketing app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startServer, setupOwner, addUser, PW } = require('./helpers');
const { createCloud } = require('../server/cloud');
const { workspaceContacts, contactsCsv } = require('../server/marketing');
const { createBrevoTransport } = require('../server/mail-out');

const ownerId = (srv) => srv.store.one("SELECT id FROM users WHERE role = 'owner'").id;

test('sign-up keeps the owner’s email and the box’s answer', async (t) => {
  await t.test('box left unticked: opted in, and the choice is dated', async () => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const owner = await setupOwner(srv, { marketingOptOut: false });
    const u = srv.store.one("SELECT email, marketing_opt_out, marketing_changed_at FROM users WHERE role = 'owner'");
    assert.equal(u.email, 'olive@test.example');
    assert.equal(u.marketing_opt_out, 0);
    assert.ok(u.marketing_changed_at > 0);
    assert.deepEqual((await owner.get('/api/me/marketing')).body, { optedOut: false, changedAt: u.marketing_changed_at });
  });
  await t.test('box ticked: opted out', async () => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const owner = await setupOwner(srv, { marketingOptOut: true });
    assert.equal((await owner.get('/api/me/marketing')).body.optedOut, true);
    assert.deepEqual(srv.marketing.recipients(), []);
  });
  await t.test('a sign-up that showed no box: opted in, never asked', async () => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const owner = await setupOwner(srv);
    assert.deepEqual((await owner.get('/api/me/marketing')).body, { optedOut: false, changedAt: null });
  });
});

test('people change their choice in their profile', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  assert.equal((await srv.client().get('/api/me/marketing')).status, 401);
  assert.equal((await owner.put('/api/me/marketing', { optOut: 'yes' })).status, 400);
  const off = await owner.put('/api/me/marketing', { optOut: true });
  assert.equal(off.status, 200);
  assert.equal(off.body.optedOut, true);
  assert.ok(off.body.changedAt > 0);
  assert.equal((await owner.get('/api/me/marketing')).body.optedOut, true);
  assert.equal((await owner.put('/api/me/marketing', { optOut: false })).body.optedOut, false);
  const log = srv.store.all("SELECT action, detail FROM audit WHERE action LIKE 'marketing.%' ORDER BY at");
  assert.deepEqual(log.map((r) => r.action), ['marketing.opt_out', 'marketing.opt_in']);
  assert.equal(JSON.parse(log[0].detail).via, 'profile');
});

test('marketing email: who it may go to, and its unsubscribe link', async (t) => {
  const srv = await startServer({ publicUrl: 'https://nexa.test/' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { marketingOptOut: false });
  const uid = ownerId(srv);
  const admin = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  await addUser(srv, owner, 'max@test.example', 'member');

  await t.test('owners by default, other roles when named, opted-out people never', async () => {
    const r = srv.marketing.recipients();
    assert.deepEqual(r.map((x) => x.email), ['olive@test.example']);
    assert.match(r[0].unsubscribeUrl, /^https:\/\/nexa\.test\/unsubscribe\/[A-Za-z0-9_-]{32}$/);
    assert.deepEqual(srv.marketing.recipients({ roles: ['owner', 'admin', 'member'] }).map((x) => x.email).sort(), ['ada@test.example', 'max@test.example', 'olive@test.example']);
    await admin.put('/api/me/marketing', { optOut: true });
    assert.deepEqual(srv.marketing.recipients({ roles: ['owner', 'admin'] }).map((x) => x.email), ['olive@test.example']);
    assert.deepEqual(srv.marketing.recipients({ roles: ['nobody'] }), []);
    // the same link every time, so links in older emails keep working
    assert.equal(srv.marketing.unsubscribeUrl(uid), r[0].unsubscribeUrl);
  });

  await t.test('each email carries the link in its footer and headers', () => {
    const m = srv.marketing.withUnsubscribe({ to: 'olive@test.example', subject: 'New in Nexa', html: '<p>Hi</p>', text: 'Hi' }, uid);
    const url = srv.marketing.unsubscribeUrl(uid);
    assert.equal(m.headers['List-Unsubscribe'], `<${url}>`);
    assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.ok(m.html.startsWith('<p>Hi</p>') && m.html.includes(`href="${url}"`));
    assert.ok(m.text.includes(url));
    const adminId = srv.store.one("SELECT id FROM users WHERE email = 'ada@test.example'").id;
    assert.throws(() => srv.marketing.withUnsubscribe({ html: '' }, adminId), /opted out/);
    assert.throws(() => srv.marketing.withUnsubscribe({ html: '' }, 'u_nobody'), /No such person/);
  });

  await t.test('opening the link only shows a button; pressing it unsubscribes', async () => {
    const url = new URL(srv.marketing.unsubscribeUrl(uid));
    const page = await fetch(srv.base + url.pathname);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Unsubscribe from news and offers\?/);
    assert.match(html, /o•••@test\.example/);
    assert.ok(!html.includes('olive@test.example'), 'the full address stays off the page');
    assert.equal(srv.marketing.status(uid).optedOut, false, 'a mail scanner opening the link changes nothing');
    // the one-click POST a mail app sends has no sign-in and no Nexa header
    const done = await fetch(srv.base + url.pathname, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
    assert.equal(done.status, 200);
    assert.match(await done.text(), /You’re unsubscribed/);
    assert.equal(srv.marketing.status(uid).optedOut, true);
    assert.deepEqual(srv.marketing.recipients(), []);
    assert.equal((await owner.get('/api/me/marketing')).body.optedOut, true);
    // again: still fine, still unsubscribed
    assert.equal((await fetch(srv.base + url.pathname, { method: 'POST' })).status, 200);
    assert.match(await (await fetch(srv.base + url.pathname)).text(), /You’re unsubscribed/);
    const log = srv.store.all("SELECT detail FROM audit WHERE action = 'marketing.opt_out' AND target = ?", uid);
    assert.equal(log.length, 1);
    assert.equal(JSON.parse(log[0].detail).via, 'link');
  });

  await t.test('made-up and short tokens find no one', async () => {
    for (const p of ['/unsubscribe/abc', '/unsubscribe/' + 'A'.repeat(32)]) {
      assert.equal((await fetch(srv.base + p)).status, 404);
      assert.equal((await fetch(srv.base + p, { method: 'POST' })).status, 404);
    }
  });
});

test('no marketing email without a public address for the link', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  await setupOwner(srv);
  assert.equal(srv.marketing.unsubscribeUrl(ownerId(srv)), null);
  assert.throws(() => srv.marketing.withUnsubscribe({ html: '<p>Hi</p>' }, ownerId(srv)), /NEXA_PUBLIC_URL/);
});

test('Brevo gets the unsubscribe headers', async () => {
  let sent;
  const tr = createBrevoTransport('key', { fetch: async (url, o) => { sent = JSON.parse(o.body); return new Response('{"messageId":"m1"}', { status: 201 }); } });
  await tr.sendMail({ from: 'Astute Nexa <no-reply@nexa.test>', to: 'olive@test.example', subject: 'News', html: '<p>Hi</p>',
    headers: { 'List-Unsubscribe': '<https://nexa.test/unsubscribe/x>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }, messageId: '<a@b>' });
  assert.deepEqual(sent.headers, { 'List-Unsubscribe': '<https://nexa.test/unsubscribe/x>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'Message-ID': '<a@b>' });
});

test('the cloud host lists every workspace’s owners, older workspaces included', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-mkt-'));
  const cloud = createCloud({ dataDir, quiet: true, minFreeBytes: 0, createsPerIpPerDay: 20, publicUrl: 'https://nexa.test' });
  await new Promise((r) => cloud.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + cloud.server.address().port;
  t.after(() => { cloud.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const create = (name, email, extra) => fetch(base + '/cloud/create?name=' + name, { method: 'POST', headers: { origin: base, 'x-nexa-csrf': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ workspace: name.toUpperCase(), name: 'Owner ' + name, email, password: PW, sampleContent: false, ...extra }) });
  assert.equal((await create('alpha', 'al@alpha.example', { marketingOptOut: false })).status, 200);
  assert.equal((await create('beta', '=cmd@beta.example', { marketingOptOut: true })).status, 200);
  // a workspace from before this change: its file has none of the new columns
  fs.mkdirSync(path.join(dataDir, 'workspaces', 'old-co'), { recursive: true });
  const old = new DatabaseSync(path.join(dataDir, 'workspaces', 'old-co', 'nexa.db'));
  old.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); INSERT INTO meta VALUES ('workspace', 'Old, "Co"');
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, pass_hash TEXT, role TEXT, status TEXT DEFAULT 'active', created_at INTEGER);
    INSERT INTO users (id, email, name, pass_hash, role, created_at) VALUES ('u1', 'ollie@old.example', 'Ollie', 'x', 'owner', 1700000000000),
      ('u2', 'mo@old.example', 'Mo', 'x', 'member', 1700000000001);`);
  old.close();
  // a folder with no workspace file in it is skipped
  fs.mkdirSync(path.join(dataDir, 'workspaces', 'empty'), { recursive: true });

  const all = cloud.contacts();
  assert.deepEqual(all.map((c) => [c.workspace, c.email, c.marketingOptOut]), [
    ['alpha', 'al@alpha.example', false], ['beta', '=cmd@beta.example', true], ['old-co', 'ollie@old.example', false]]);
  assert.equal(all[0].workspaceName, 'ALPHA');
  assert.ok(all[0].marketingChangedAt > 0);
  assert.equal(all[2].marketingChangedAt, null, 'never asked');
  assert.deepEqual(cloud.contacts({ marketingOnly: true }).map((c) => c.email), ['al@alpha.example', 'ollie@old.example']);
  assert.deepEqual(workspaceContacts(path.join(dataDir, 'workspaces'), { roles: ['member'] }).map((c) => c.email), ['mo@old.example']);
  assert.deepEqual(workspaceContacts(path.join(dataDir, 'nowhere')), []);
  // reading the list changed nothing in the older file
  const check = new DatabaseSync(path.join(dataDir, 'workspaces', 'old-co', 'nexa.db'), { readOnly: true });
  assert.ok(!check.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'marketing_opt_out'));
  check.close();

  const csv = contactsCsv(all).trim().split('\n');
  assert.equal(csv[0], 'workspace,workspace_name,name,email,role,joined,marketing,marketing_chosen');
  assert.ok(csv[2].includes(",'=cmd@beta.example,"), 'a cell a spreadsheet would run as a formula is kept as text');
  assert.ok(csv[2].endsWith(',opted out,' + new Date(all[1].marketingChangedAt).toISOString().slice(0, 10)));
  assert.equal(csv[3], 'old-co,"Old, ""Co""",Ollie,ollie@old.example,owner,2023-11-14,yes,');

  await t.test('the unsubscribe link works on the cloud address', async () => {
    const t1 = cloud.tenants.get('alpha');
    const uid = t1.store.one("SELECT id FROM users WHERE role = 'owner'").id;
    const url = t1.marketing.unsubscribeUrl(uid);
    assert.match(url, /^https:\/\/nexa\.test\/w\/alpha\/unsubscribe\//);
    const p = new URL(url).pathname;
    const html = await (await fetch(base + p)).text();
    assert.ok(html.includes(`action="/w/alpha/unsubscribe/`), 'the button posts back to the same workspace');
    assert.ok(html.includes('href="/w/alpha/css/nexa.css"'));
    assert.equal((await fetch(base + p, { method: 'POST' })).status, 200);
    assert.deepEqual(cloud.contacts({ marketingOnly: true }).map((c) => c.email), ['ollie@old.example']);
  });
});
