'use strict';
// Sign-in rules owners and admins set: a new password for one person, and two-step sign-in for everyone.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser, PW } = require('./helpers');
const WebSocket = require('ws');
const { totp, STEP_MS } = require('../server/two-step');

// whether the live connection (chat, calls) opens for this signed-in client
const wsOpens = (srv, c) => new Promise((resolve) => {
  const ws = new WebSocket(srv.base.replace('http', 'ws') + '/ws', { headers: { cookie: c.cookie, origin: srv.base } });
  ws.on('open', () => { ws.close(); resolve(true); });
  ws.on('error', () => resolve(false));
  ws.on('unexpected-response', () => resolve(false));
});

const NEW_PW = 'a brand new password 7';
const idOf = (srv, email) => srv.store.one('SELECT id FROM users WHERE email = ?', email).id;
async function turnOn(c) {
  const s = await c.post('/api/me/two-step/start', { password: PW });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const secret = s.body.secret.replace(/\s/g, '');
  assert.equal((await c.post('/api/me/two-step/on', { code: totp(secret, Math.floor(Date.now() / STEP_MS)) })).status, 200);
}
const signIn = async (srv, email, password = PW) => { const c = srv.client(); const r = await c.post('/api/login', { email, password }); return { c, r }; };

test('an admin can make a member set a new password: signed out now, and only the password step until it is done', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const admin = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const maxId = idOf(srv, 'max@test.example');
  assert.equal((await max.get('/api/me')).status, 200);

  // members can't, nobody can do it to themselves, and only an owner can do it to an admin
  assert.equal((await max.post(`/api/users/${idOf(srv, 'ada@test.example')}/new-password`)).status, 403);
  assert.equal((await admin.post(`/api/users/${idOf(srv, 'ada@test.example')}/new-password`)).status, 400);
  assert.equal((await admin.post(`/api/users/${idOf(srv, 'olive@test.example')}/new-password`)).status, 403);

  assert.equal((await admin.post(`/api/users/${maxId}/new-password`)).status, 200);
  assert.equal((await max.get('/api/me')).status, 401, 'signed out everywhere right away');
  const log = srv.store.one("SELECT * FROM audit WHERE action = 'user.new_password_required'");
  assert.equal(log.target, maxId);

  // their old password still signs them in, to the password step and nothing else
  const { c, r } = await signIn(srv, 'max@test.example');
  assert.equal(r.status, 200);
  assert.equal((await c.get('/api/state')).body.signInStep, 'password');
  const blocked = await c.get('/api/files');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.sign_in_step, 'password');
  // the same password again doesn't count
  assert.equal((await c.patch('/api/me', { currentPassword: PW, newPassword: PW })).status, 400);
  assert.equal((await c.patch('/api/me', { currentPassword: PW, newPassword: NEW_PW })).status, 200);
  assert.equal((await c.get('/api/state')).body.signInStep, null);
  assert.equal((await c.get('/api/files')).status, 200);
  assert.equal((await signIn(srv, 'max@test.example')).r.status, 401, 'the old password is gone');
  assert.equal((await signIn(srv, 'max@test.example', NEW_PW)).r.status, 200);
});

test('a reset link also finishes the password step', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await addUser(srv, owner, 'max@test.example');
  const maxId = idOf(srv, 'max@test.example');
  assert.equal((await owner.post(`/api/users/${maxId}/new-password`)).status, 200);
  const link = await owner.post(`/api/users/${maxId}/reset-link`);
  const token = link.body.path.split('/').pop();
  const c = srv.client();
  assert.equal((await c.post('/api/reset/' + token, { password: PW })).status, 400, 'not the old password');
  assert.equal((await c.post('/api/reset/' + token, { password: NEW_PW })).status, 200);
  assert.equal((await c.get('/api/state')).body.signInStep, null);
});

test('owners and admins can require two-step sign-in; people without it can only turn it on', async (t) => {
  const srv = await startServer({ secretKey: 'k' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const admin = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  const max = await addUser(srv, owner, 'max@test.example');

  assert.equal((await max.put('/api/settings/two-step', { required: true })).status, 403);
  const before = (await admin.get('/api/settings/two-step')).body;
  assert.deepEqual(before, { required: false, without: 3, can_turn_off: false });
  assert.equal((await admin.put('/api/settings/two-step', { required: true })).status, 400, 'their own comes first');
  await turnOn(admin);
  assert.equal((await admin.put('/api/settings/two-step', { required: true })).status, 200);
  assert.ok(srv.store.one("SELECT * FROM audit WHERE action = 'settings.two_step_required'"));

  // someone already signed in is held at the step too, and their live connection is refused
  assert.equal((await max.get('/api/state')).body.signInStep, 'two_step');
  const held = await max.get('/api/files');
  assert.equal(held.status, 403);
  assert.equal(held.body.sign_in_step, 'two_step');
  assert.equal((await max.post('/api/channels', { name: 'x' })).status, 403);
  assert.equal(await wsOpens(srv, max), false);

  // turning it on is allowed, and then everything opens
  await turnOn(max);
  assert.equal((await max.get('/api/state')).body.signInStep, null);
  assert.equal(await wsOpens(srv, max), true);
  assert.equal((await max.get('/api/files')).status, 200);

  // only an owner can stop requiring it
  assert.equal((await admin.put('/api/settings/two-step', { required: false })).status, 403);
  assert.equal((await owner.put('/api/settings/two-step', { required: false })).status, 403, 'the owner is held at the step too');
  await turnOn(owner);
  assert.equal((await owner.put('/api/settings/two-step', { required: false })).status, 200);
  assert.equal((await admin.get('/api/files')).status, 200);
});
