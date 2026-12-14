'use strict';
// The add-on loader: Nexa runs on Free without an add-on, and loads one from NEXA_ADDON.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadAddon, addonDir } = require('../server/addon');
const { startServer, setupOwner, addUser } = require('./helpers');

const FAKE = path.join(__dirname, 'fixtures', 'fake-addon');

test('add-on loader', async (t) => {
  await t.test('no add-on: off, or no addon folder next to the app', () => {
    assert.equal(addonDir({ NEXA_ADDON: 'off' }), null);
    assert.equal(loadAddon({}, { dir: null }), null);
  });

  await t.test('a folder without index.js, or for another interface, stops the start', () => {
    assert.throws(() => loadAddon({}, { dir: path.join(__dirname, 'fixtures') }), /has no index\.js/);
  });

  await t.test('NEXA_ADDON loads the add-on and links it to Nexa', () => {
    const a = loadAddon({ NEXA_ADDON: FAKE });
    assert.equal(a.name, 'Fake add-on');
    assert.equal(a.dir, FAKE);
    const link = a.linked();
    assert.equal(typeof link.core('plan').createPlan, 'function', 'core() reaches Nexa server modules');
    assert.equal(link.pkg('express'), require('express'), 'pkg() gives the same packages Nexa uses');
  });
});

test('without an add-on, every workspace is on Free and paid routes do not exist', async (t) => {
  const srv = await startServer({ addon: null });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const plan = (await owner.get('/api/plan')).body;
  assert.equal(plan.plan, 'free');
  assert.equal(plan.enforced, true);
  assert.deepEqual(plan.list, []);
  for (const p of ['/api/billing/checkout', '/api/billing/portal', '/billing/stripe-webhook']) {
    assert.equal((await owner.post(p, {})).status, 404, p);
  }
  const s = (await owner.get('/api/settings')).body;
  assert.equal(s.billing, undefined);
  // the browser half is an empty script
  const js = await owner.get('/addon/addon.js');
  assert.equal(js.status, 200);
  assert.match(js.buf.toString(), /no add-on/);
  // a role change goes through with nothing to confirm
  const member = await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
  const id = (await owner.get('/api/users')).body.users.find((u) => u.email === 'gus@test.example').id;
  assert.ok(member);
  assert.equal((await owner.patch('/api/users/' + id, { role: 'member' })).status, 200);
});

test('with an add-on, its routes, limits, settings, confirms and browser file are on', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: FAKE });
  const srv = await startServer({ addon, ...addon.fromEnv({ FAKE_SETTING: 'yes' }), requirePlan: true });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  assert.deepEqual((await owner.get('/api/fake')).body, { ok: true, setting: 'yes' });
  assert.deepEqual((await owner.get('/api/settings')).body.fake, { on: true });
  srv.store.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('plan', 'pro')");
  const plan = (await owner.get('/api/plan')).body;
  assert.equal(plan.plan, 'pro');
  assert.deepEqual(plan.list, ['fake_feature']);
  assert.equal(plan.limits.callPeople, 99);
  const js = await owner.get('/addon/addon.js');
  assert.match(js.buf.toString(), /fakeAddon/);
  await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
  const id = (await owner.get('/api/users')).body.users.find((u) => u.email === 'gus@test.example').id;
  const held = await owner.patch('/api/users/' + id, { role: 'member' });
  assert.equal(held.status, 409);
  assert.equal(held.body.seat_confirm.seats, 2);
  assert.equal((await owner.patch('/api/users/' + id, { role: 'member', confirm_seat: true })).status, 200);
});

test('an add-on can hold a workspace until a plan is picked, leaving the state and its own routes open', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: FAKE });
  const srv = await startServer({ addon, ...addon.fromEnv({}) });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  assert.equal((await owner.get('/api/state')).body.planNeeded, false);
  assert.equal((await owner.get('/api/users')).status, 200);
  srv.store.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('fake_gate', '1')");
  const held = await owner.get('/api/users');
  assert.equal(held.status, 402);
  assert.equal(held.body.plan_needed, true);
  assert.equal(held.body.error, 'Pick a plan first.');
  const st = (await owner.get('/api/state')).body;
  assert.equal(st.planNeeded, true);
  assert.equal(st.user.email !== undefined, true);
  assert.equal((await owner.get('/api/fake')).status, 200);
  srv.store.run("DELETE FROM meta WHERE k = 'fake_gate'");
  assert.equal((await owner.get('/api/users')).status, 200);
});

test('an add-on can keep one person out of one of its apps, on the server and in the menus', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: FAKE });
  const srv = await startServer({ addon, ...addon.fromEnv({}) });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const maxId = (await owner.get('/api/users')).body.users.find((u) => u.email === 'max@test.example').id;
  assert.equal((await max.get('/api/fake')).status, 200);
  assert.deepEqual((await max.get('/api/state')).body.appsOff, []);
  srv.store.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('fake_off', ?)", maxId);
  const off = await max.get('/api/fake');
  assert.equal(off.status, 403);
  assert.equal(off.body.app_off, true);
  assert.equal(off.body.error, 'You do not have the fake app.');
  assert.deepEqual((await max.get('/api/state')).body.appsOff, ['fake'], 'only app ids, as text');
  // everyone else, and the rest of Nexa, are as before
  assert.equal((await owner.get('/api/fake')).status, 200);
  assert.deepEqual((await owner.get('/api/state')).body.appsOff, []);
  assert.equal((await max.get('/api/users')).status, 200);
  // signed out, the state has nothing to leave out
  assert.deepEqual((await srv.client().get('/api/state')).body.appsOff, []);
});

test('a failing access check refuses the request instead of letting it through', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: FAKE });
  const srv = await startServer({ addon, ...addon.fromEnv({ FAKE_SETTING: 'broken-access' }) });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const r = await owner.get('/api/fake');
  assert.equal(r.status, 403);
  assert.equal(r.body.app_off, true);
  assert.equal((await owner.get('/api/users')).status, 200, 'other routes are not asked about');
});

test('an add-on can add AI tools for the people it picks, and they are logged like Nexa\'s own', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: FAKE });
  const srv = await startServer({ addon, ...addon.fromEnv({}) });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'mia@test.example', 'member', 'Mia Member');
  const rpc = async (key, method, params) => {
    const r = await fetch(srv.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return (await r.json()).result;
  };
  const ownerKey = (await owner.post('/api/claude/keys', { name: 'Claude' })).body.key;
  const tools = (await rpc(ownerKey, 'tools/list')).tools;
  assert.ok(tools.some((x) => x.name === 'fake_hello'));
  assert.equal(tools.filter((x) => x.name === 'list_files').length, 1, 'a Nexa tool keeps its own name');
  assert.equal(tools.find((x) => x.name === 'fake_hello').annotations.readOnlyHint, false);
  assert.match((await rpc(ownerKey, 'initialize', {})).instructions, /Say hello with fake_hello\./);
  const got = await rpc(ownerKey, 'tools/call', { name: 'fake_hello', arguments: { who: 'Ana' } });
  assert.equal(got.isError, false);
  assert.match(got.content[0].text, /^Hello Ana from /);
  assert.deepEqual(got.structuredContent, { who: 'Ana' });
  assert.ok(srv.store.one("SELECT 1 AS x FROM audit WHERE action = 'claude.fake_hello'"), 'the call is in the activity log');

  // a member does not see the tool and cannot call it
  const memberKey = (await member.post('/api/claude/keys', { name: 'Claude' })).body.key;
  assert.ok(!(await rpc(memberKey, 'tools/list')).tools.some((x) => x.name === 'fake_hello'));
  assert.doesNotMatch((await rpc(memberKey, 'initialize', {})).instructions, /fake_hello/);
  const r = await fetch(srv.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + memberKey },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fake_hello', arguments: {} } }) });
  assert.match((await r.json()).error.message, /Unknown tool/);
});
