'use strict';
// One Reset password action for owners and admins: signed out now, back in by an emailed link or a temporary password.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser, PW } = require('./helpers');

const fakeTransport = () => { const sent = []; return { sent, fail: false, async sendMail(m) { if (this.fail) throw new Error('down'); sent.push(m); return {}; } }; };
const idOf = (srv, email) => srv.store.one('SELECT id FROM users WHERE email = ?', email).id;
const NEW_PW = 'my very own passphrase 9';

test('an admin emails a reset link: signed out now, the link sets their own password', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'no-reply@x.example', publicUrl: 'https://nexa.test/' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const ada = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const maxId = idOf(srv, 'max@test.example');

  // who may: admins for members, only owners for admins and owners, nobody for themselves, never members
  assert.equal((await max.get(`/api/users/${idOf(srv, 'ada@test.example')}/reset-password`)).status, 403);
  assert.equal((await ada.post(`/api/users/${idOf(srv, 'olive@test.example')}/reset-password`, { how: 'email' })).status, 403);
  assert.equal((await ada.post(`/api/users/${idOf(srv, 'ada@test.example')}/reset-password`, { how: 'email' })).status, 400);
  assert.equal((await ada.post(`/api/users/${maxId}/reset-password`, { how: 'magic' })).status, 400);

  const o = await ada.get(`/api/users/${maxId}/reset-password`);
  assert.equal(o.status, 200);
  assert.equal(o.body.can_email, true);
  assert.equal(o.body.email, 'max@test.example');

  const r = await ada.post(`/api/users/${maxId}/reset-password`, { how: 'email' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.sent, true);
  assert.equal((await max.get('/api/me')).status, 401, 'signed out everywhere right away');
  assert.equal(transport.sent.length, 1);
  const m = transport.sent[0];
  assert.equal(m.to, 'max@test.example');
  assert.match(m.from, /no-reply@x\.example/);
  assert.match(m.html, /Ada Admin reset your password/);
  const url = m.html.match(/href="([^"]+)"/)[1];
  assert.ok(url.startsWith('https://nexa.test/#/reset/'), url);

  // their old password now only reaches the new-password step
  const old = srv.client();
  assert.equal((await old.post('/api/login', { email: 'max@test.example', password: PW })).status, 200);
  assert.equal((await old.get('/api/state')).body.signInStep, 'password');

  const c = srv.client();
  assert.equal((await c.post('/api/reset/' + url.split('/').pop(), { password: NEW_PW })).status, 200);
  assert.equal((await c.get('/api/state')).body.signInStep, null);
  assert.equal((await c.get('/api/files')).status, 200);
  const log = srv.store.one("SELECT * FROM audit WHERE action = 'user.password_reset_by_admin'");
  assert.equal(log.target, maxId);
});

test('a temporary password: they sign in with it and must pick their own first', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const maxId = idOf(srv, 'max@test.example');

  // no outside mail here, so email is not offered
  const o = await owner.get(`/api/users/${maxId}/reset-password`);
  assert.equal(o.body.can_email, false);
  assert.equal((await owner.post(`/api/users/${maxId}/reset-password`, { how: 'email' })).status, 400);

  assert.equal((await owner.post(`/api/users/${maxId}/reset-password`, { how: 'temporary', password: 'short' })).status, 400);
  const TEMP = 'maple-river-cedar-42';
  assert.equal((await owner.post(`/api/users/${maxId}/reset-password`, { how: 'temporary', password: TEMP })).status, 200);
  assert.equal((await max.get('/api/me')).status, 401, 'signed out everywhere right away');
  assert.equal((await srv.client().post('/api/login', { email: 'max@test.example', password: PW })).status, 401, 'the old password stops working');

  const c = srv.client();
  assert.equal((await c.post('/api/login', { email: 'max@test.example', password: TEMP })).status, 200);
  assert.equal((await c.get('/api/state')).body.signInStep, 'password');
  assert.equal((await c.get('/api/files')).status, 403, 'nothing else until they pick their own');
  assert.equal((await c.patch('/api/me', { currentPassword: TEMP, newPassword: TEMP })).status, 400, 'not the temporary one again');
  assert.equal((await c.patch('/api/me', { currentPassword: TEMP, newPassword: NEW_PW })).status, 200);
  assert.equal((await c.get('/api/files')).status, 200);
  assert.equal((await srv.client().post('/api/login', { email: 'max@test.example', password: NEW_PW })).status, 200);
});

test('if the email does not go out, the admin still gets the link to send another way', async (t) => {
  const transport = fakeTransport();
  transport.fail = true;
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'no-reply@x.example', publicUrl: 'https://nexa.test/' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await addUser(srv, owner, 'max@test.example');
  const maxId = idOf(srv, 'max@test.example');
  const r = await owner.post(`/api/users/${maxId}/reset-password`, { how: 'email' });
  assert.equal(r.status, 200);
  assert.equal(r.body.sent, false);
  const token = r.body.path.split('/').pop();
  assert.equal((await srv.client().get('/api/reset/' + token)).status, 200);
});

test('a sign-in email that comes into the workspace itself gets no email, and Google-only accounts are explained', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'no-reply@x.example', publicUrl: 'https://nexa.test/' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await addUser(srv, owner, 'max@test.example');
  const maxId = idOf(srv, 'max@test.example');
  // the workspace's own mail domain (made by the Pro add-on when it is there)
  srv.store.run("CREATE TABLE IF NOT EXISTS mail_domains (domain TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'pending', verify_token TEXT NOT NULL DEFAULT '', route_token TEXT NOT NULL DEFAULT '', added_at INTEGER NOT NULL DEFAULT 0)");
  srv.store.run("INSERT INTO mail_domains (domain, status, verify_token, route_token, added_at) VALUES ('test.example', 'verified', 'v', 'r', 1)");
  const o = await owner.get(`/api/users/${maxId}/reset-password`);
  assert.equal(o.body.mail_inside, true);
  assert.equal(o.body.can_email, false);
  const r = await owner.post(`/api/users/${maxId}/reset-password`, { how: 'email' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /temporary password/);
  assert.equal(transport.sent.length, 0);

  srv.store.run("UPDATE users SET pass_hash = 'sso$none' WHERE id = ?", maxId);
  const g = await owner.get(`/api/users/${maxId}/reset-password`);
  assert.equal(g.status, 400);
  assert.match(g.body.error, /Google, Apple/);
});
