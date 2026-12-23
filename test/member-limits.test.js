'use strict';
// What a plain member can and can't see or set: only their own activity, and none of the workspace's rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser } = require('./helpers');

const idOf = (srv, email) => srv.store.one('SELECT id FROM users WHERE email = ?', email).id;

test('a member sees only their own activity, never the workspace log', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  await addUser(srv, owner, 'mia@test.example', 'member', 'Mia Member');
  const maxId = idOf(srv, 'max@test.example');
  const miaId = idOf(srv, 'mia@test.example');

  assert.equal((await max.get('/api/audit')).status, 403);
  assert.equal((await max.get('/api/audit.csv')).status, 403);

  const mine = await max.get('/api/me/activity');
  assert.equal(mine.status, 200);
  assert.ok(mine.body.events.length > 0, 'their own sign-in shows');
  const ids = srv.store.all('SELECT user_id FROM audit').map((r) => r.user_id);
  assert.ok(ids.includes(miaId) || ids.some((x) => x && x !== maxId), 'the log has other people in it');
  // every line returned is one of Max's own
  const maxLines = srv.store.all('SELECT at, action FROM audit WHERE user_id = ?', maxId).map((r) => `${r.at}|${r.action}`);
  for (const ev of mine.body.events) assert.ok(maxLines.includes(`${ev.at}|${ev.action}`), `${ev.action} is Max's`);
  assert.equal(mine.body.events.length, Math.min(maxLines.length, 200));

  const own = await owner.get('/api/me/activity');
  assert.equal(own.status, 200);
  assert.ok(own.body.events.every((ev) => !mine.body.events.some((m) => m.at === ev.at && m.action === ev.action)), 'nothing of Max in the owner\'s own list');
});

test('a member can set none of the workspace rules', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  await addUser(srv, owner, 'mia@test.example', 'member', 'Mia Member');
  const miaId = idOf(srv, 'mia@test.example');

  assert.equal((await max.put('/api/settings/two-step', { required: true })).status, 403);
  assert.equal((await max.get('/api/settings/two-step')).status, 403);
  assert.equal((await max.patch('/api/settings/policies', { invite: 'members' })).status, 403);
  assert.equal((await max.patch('/api/admin/permissions', { invite: { member: true } })).status, 403);
  assert.equal((await max.get('/api/admin/overview')).status, 403);
  assert.equal((await max.post(`/api/users/${miaId}/new-password`)).status, 403);
  assert.equal((await max.post(`/api/users/${miaId}/reset-link`)).status, 403);
  assert.equal((await max.post(`/api/users/${miaId}/two-step/off`)).status, 403);
  assert.equal((await max.delete(`/api/users/${miaId}`)).status, 403);
});
