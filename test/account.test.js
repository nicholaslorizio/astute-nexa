'use strict';
// Account basics: reset links, removing a person, deleting your own account, and the proxy setting.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser, PW } = require('./helpers');
const { proxyHops } = require('../server/proxy');

const NEW_PW = 'a brand new passphrase 7';
const idOf = async (c, email) => (await c.get('/api/users')).body.users.find((u) => u.email === email).id;

test('password reset links', async (t) => {
  const srv = await startServer(); t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example');
  const ada = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  const maxId = await idOf(owner, 'max@test.example');
  const ownerId = await idOf(owner, 'olive@test.example');

  await t.test('only admins make them, and admins cannot make one for an owner', async () => {
    assert.equal((await max.post(`/api/users/${ownerId}/reset-link`)).status, 403);
    assert.equal((await ada.post(`/api/users/${ownerId}/reset-link`)).status, 403);
    assert.equal((await ada.post(`/api/users/${maxId}/reset-link`)).status, 200);
  });

  await t.test('the link sets a new password once and signs the old sessions out', async () => {
    const old = await owner.post(`/api/users/${maxId}/reset-link`);
    const r = await owner.post(`/api/users/${maxId}/reset-link`);
    assert.equal(r.status, 200);
    assert.equal(r.body.email, 'max@test.example');
    const token = r.body.path.split('/').pop();
    // only the newest link works
    assert.equal((await srv.client().get('/api/reset/' + old.body.path.split('/').pop())).status, 404);
    const look = await srv.client().get('/api/reset/' + token);
    assert.equal(look.status, 200);
    assert.equal(look.body.email, 'max@test.example');

    const fresh = srv.client();
    assert.equal((await fresh.post('/api/reset/' + token, { password: 'short' })).status, 400);
    assert.equal((await fresh.post('/api/reset/' + token, { password: NEW_PW })).status, 200);
    assert.equal((await fresh.get('/api/me')).body.user.email, 'max@test.example');
    assert.equal((await max.get('/api/me')).status, 401, 'the old session ended');
    assert.equal((await srv.client().post('/api/reset/' + token, { password: NEW_PW })).status, 404, 'a used link stops working');
    assert.equal((await srv.client().post('/api/login', { email: 'max@test.example', password: PW })).status, 401);
    assert.equal((await srv.client().post('/api/login', { email: 'max@test.example', password: NEW_PW })).status, 200);
  });

  await t.test('a turned-off account gets no link', async () => {
    await owner.patch('/api/users/' + maxId, { status: 'disabled' });
    assert.equal((await owner.post(`/api/users/${maxId}/reset-link`)).status, 400);
  });
});

test('removing a person and deleting your own account', async (t) => {
  const srv = await startServer(); t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example');
  const ada = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  const maxId = await idOf(owner, 'max@test.example');
  const ownerId = await idOf(owner, 'olive@test.example');

  await t.test('their files go, their chat messages stay as a former member', async () => {
    const ch = (await max.get('/api/channels')).body.channels.find((c) => c.kind === 'public');
    assert.ok(ch, 'max is in a public channel');
    assert.equal((await max.post(`/api/channels/${ch.id}/messages`, { body: 'hello from max' })).status < 300, true);
    const f = await max.post('/api/files', { kind: 'doc', title: 'Max notes' });
    assert.equal(f.status, 201);

    assert.equal((await ada.delete('/api/users/' + ownerId)).status, 403, 'an admin cannot remove an owner');
    assert.equal((await owner.delete('/api/users/' + ownerId)).status, 400, 'nobody removes themselves here');
    assert.equal((await max.delete('/api/users/' + ownerId)).status, 403);
    assert.equal((await ada.delete('/api/users/' + maxId)).status, 200);

    assert.equal((await max.get('/api/me')).status, 401);
    assert.equal((await srv.client().post('/api/login', { email: 'max@test.example', password: PW })).status, 401);
    assert.ok(!(await owner.get('/api/users')).body.users.some((u) => u.id === maxId), 'gone from People');
    assert.equal(srv.store.one('SELECT COUNT(*) AS n FROM files WHERE owner_id = ?', maxId).n, 0);
    const msgs = (await owner.get(`/api/channels/${ch.id}/messages`)).body.messages;
    const m = msgs.find((x) => x.body === 'hello from max');
    assert.ok(m, 'the message stays');
    assert.equal(m.user_name, 'Former member');
    assert.equal((await ada.delete('/api/users/' + maxId)).status, 404);
    // the email is free again, so the person can be invited back
    assert.equal((await owner.post('/api/invites', { email: 'max@test.example', role: 'member' })).status, 200);
  });

  await t.test('deleting your own account needs your password', async () => {
    assert.equal((await ada.req('DELETE', '/api/me', { password: 'wrong one' })).status, 403);
    assert.equal((await ada.req('DELETE', '/api/me', { password: PW })).status, 200);
    assert.equal((await ada.get('/api/me')).status, 401);
  });

  await t.test('the only owner cannot delete their account, and there is no workspace delete on the desktop app', async () => {
    const r = await owner.req('DELETE', '/api/me', { password: PW });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /only owner/);
    assert.equal((await owner.post('/api/workspace/delete', { name: 'x', password: PW })).status, 404);
  });
});

test('proxy hops from the environment', () => {
  assert.equal(proxyHops({}), 0);
  assert.equal(proxyHops({ NEXA_TRUST_PROXY: '1' }), 1);
  assert.equal(proxyHops({ NEXA_TRUST_PROXY: '1', RENDER: 'true' }), 2);
  assert.equal(proxyHops({ NEXA_PROXY_HOPS: '3', RENDER: 'true' }), 3);
  assert.equal(proxyHops({ RENDER: 'true' }), 0, 'Render alone does not switch it on');
});
