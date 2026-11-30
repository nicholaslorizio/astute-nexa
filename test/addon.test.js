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
