'use strict';
// Sign-in security: two-step sign-in with an authenticator app, backup codes, and a password reset link by email.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser, PW } = require('./helpers');
const { totp, matchStep, base32, unbase32, locker, STEP_MS } = require('../server/two-step');

const stepNow = () => Math.floor(Date.now() / STEP_MS);
const fakeTransport = () => { const sent = []; return { sent, sendMail: async (m) => { sent.push(m); return {}; } }; };

test('codes match the RFC 6238 test vectors', () => {
  const secret = base32(Buffer.from('12345678901234567890'));
  assert.equal(unbase32(secret).toString(), '12345678901234567890');
  // RFC 6238 appendix B, SHA1, last 6 digits
  assert.equal(totp(secret, Math.floor(59 / 30)), '287082');
  assert.equal(totp(secret, Math.floor(1111111109 / 30)), '081804');
  assert.equal(totp(secret, Math.floor(1234567890 / 30)), '005924');
  assert.equal(totp(secret, Math.floor(2000000000 / 30)), '279037');
  // one step of drift either way, no more
  const now = 1234567890 * 1000;
  assert.equal(matchStep(secret, totp(secret, Math.floor(now / STEP_MS) - 1), now), Math.floor(now / STEP_MS) - 1);
  assert.equal(matchStep(secret, totp(secret, Math.floor(now / STEP_MS) + 2), now), null);
  assert.equal(matchStep(secret, 'abc123', now), null);
});

test('secrets are locked with the server key when there is one', () => {
  const l = locker('k1');
  const sealed = l.seal('ABCD');
  assert.match(sealed, /^g1:/);
  assert.equal(l.open(sealed), 'ABCD');
  assert.equal(locker('other').open(sealed), null);
  assert.equal(locker(null).open(locker(null).seal('XY')), 'XY');
});

async function turnOn(c) {
  const s = await c.post('/api/me/two-step/start', { password: PW });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.match(s.body.uri, /^otpauth:\/\/totp\//);
  const secret = s.body.secret.replace(/\s/g, '');
  const step = stepNow();
  const on = await c.post('/api/me/two-step/on', { code: totp(secret, step) });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.backupCodes.length, 10);
  return { secret, step, codes: on.body.backupCodes };
}

test('two-step sign-in asks for a code after the password, and each code works once', async (t) => {
  const srv = await startServer({ secretKey: 'test-key' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  assert.equal((await owner.post('/api/me/two-step/start', { password: 'wrong' })).status, 403);
  const { secret, step, codes } = await turnOn(owner);
  assert.deepEqual((await owner.get('/api/me/two-step')).body, { on: true, backupLeft: 10, canUse: true });
  // the secret is stored locked
  const row = srv.store.one('SELECT totp_secret FROM users WHERE email = ?', 'olive@test.example');
  assert.match(row.totp_secret, /^g1:/);

  const c = srv.client();
  const r = await c.post('/api/login', { email: 'olive@test.example', password: PW });
  assert.equal(r.status, 200);
  assert.equal(r.body.twoStep, true);
  assert.ok(r.body.ticket);
  assert.equal(c.cookie, '', 'no session before the code');
  assert.equal((await c.get('/api/me')).status, 401);

  assert.equal((await c.post('/api/login/two-step', { ticket: r.body.ticket, code: '000000' })).status, 401);
  // the code used to turn it on can't be used again
  assert.equal((await c.post('/api/login/two-step', { ticket: r.body.ticket, code: totp(secret, step) })).status, 401);
  const ok = await c.post('/api/login/two-step', { ticket: r.body.ticket, code: totp(secret, step + 1) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await c.get('/api/me')).status, 200);

  // a backup code works once
  const c2 = srv.client();
  const r2 = await c2.post('/api/login', { email: 'olive@test.example', password: PW });
  const b = await c2.post('/api/login/two-step', { ticket: r2.body.ticket, code: codes[0].toUpperCase() });
  assert.equal(b.status, 200);
  assert.equal(b.body.backupLeft, 9);
  const c3 = srv.client();
  const r3 = await c3.post('/api/login', { email: 'olive@test.example', password: PW });
  assert.equal((await c3.post('/api/login/two-step', { ticket: r3.body.ticket, code: codes[0] })).status, 401);
  // a ticket is spent once it signs someone in
  assert.equal((await srv.client().post('/api/login/two-step', { ticket: r2.body.ticket, code: codes[1] })).status, 401);
});

test('too many wrong codes end the ticket', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await turnOn(owner);
  const c = srv.client();
  const r = await c.post('/api/login', { email: 'olive@test.example', password: PW });
  for (let i = 0; i < 5; i++) assert.equal((await c.post('/api/login/two-step', { ticket: r.body.ticket, code: '111111' })).status, 401);
  assert.equal((await c.post('/api/login/two-step', { ticket: r.body.ticket, code: '111111' })).status, 429);
});

test('turning it off needs the password and a code; new backup codes replace the old ones', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const { codes } = await turnOn(owner);
  const fresh = await owner.post('/api/me/two-step/backup-codes', { password: PW });
  assert.equal(fresh.status, 200);
  assert.notDeepEqual(fresh.body.backupCodes, codes);
  assert.equal((await owner.post('/api/me/two-step/off', { password: PW, code: codes[0] })).status, 403, 'old codes stop working');
  assert.equal((await owner.post('/api/me/two-step/off', { password: 'nope', code: fresh.body.backupCodes[0] })).status, 403);
  assert.equal((await owner.post('/api/me/two-step/off', { password: PW, code: fresh.body.backupCodes[0] })).status, 200);
  assert.equal((await owner.get('/api/me/two-step')).body.on, false);
  const r = await srv.client().post('/api/login', { email: 'olive@test.example', password: PW });
  assert.equal(r.body.twoStep, undefined);
});

test('an admin can turn it off for a member who lost their phone, and only an owner can for an admin', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const ada = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  await turnOn(max);
  await turnOn(owner);
  const users = (await owner.get('/api/users')).body.users;
  const maxRow = users.find((u) => u.email === 'max@test.example');
  const oliveRow = users.find((u) => u.email === 'olive@test.example');
  assert.equal(maxRow.two_step, true);
  assert.equal(users.find((u) => u.email === 'ada@test.example').two_step, false);
  // members don't see who has it on
  assert.equal((await max.get('/api/users')).body.users[0].two_step, undefined);

  assert.equal((await max.post(`/api/users/${oliveRow.id}/two-step/off`)).status, 403);
  assert.equal((await ada.post(`/api/users/${oliveRow.id}/two-step/off`)).status, 403, 'an admin cannot for an owner');
  assert.equal((await owner.post(`/api/users/${oliveRow.id}/two-step/off`)).status, 400, 'not your own here');
  assert.equal((await ada.post(`/api/users/${maxRow.id}/two-step/off`)).status, 200);
  assert.equal((await max.get('/api/me')).status, 401, 'signed out everywhere');
  const r = await srv.client().post('/api/login', { email: 'max@test.example', password: PW });
  assert.equal(r.body.twoStep, undefined);
});

test('turning it on signs out your other sessions', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const other = srv.client();
  await other.post('/api/login', { email: 'olive@test.example', password: PW });
  assert.equal((await other.get('/api/me')).status, 200);
  await turnOn(owner);
  assert.equal((await other.get('/api/me')).status, 401);
  assert.equal((await owner.get('/api/me')).status, 200);
});

test('a reset link sets the password but with two-step on it does not sign in alone', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  await turnOn(max);
  const id = (await owner.get('/api/users')).body.users.find((u) => u.email === 'max@test.example').id;
  const link = await owner.post(`/api/users/${id}/reset-link`);
  assert.equal(link.status, 200, JSON.stringify(link.body));
  const token = (link.body.path || link.body.url).split('/').pop();
  const c = srv.client();
  const r = await c.post('/api/reset/' + token, { password: 'a brand new pass 42' });
  assert.equal(r.status, 200);
  assert.equal(r.body.signIn, true);
  assert.equal(c.cookie, '');
  const l = await c.post('/api/login', { email: 'max@test.example', password: 'a brand new pass 42' });
  assert.equal(l.body.twoStep, true);
});

test('forgot password emails a one-hour link, and answers the same for unknown addresses', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@x.example', publicUrl: 'https://nexa.test/' });
  t.after(() => srv.stop());
  await setupOwner(srv);
  const c = srv.client();
  assert.equal((await c.get('/api/state')).body.forgotByEmail, true);

  const unknown = await c.post('/api/password/forgot', { email: 'nobody@test.example' });
  const known = await c.post('/api/password/forgot', { email: 'olive@test.example' });
  assert.equal(unknown.status, 200);
  assert.equal(known.status, 200);
  assert.equal(unknown.body.message.replace('nobody', 'X'), known.body.message.replace('olive', 'X'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(transport.sent.length, 1);
  const m = transport.sent[0];
  assert.equal(m.to, 'olive@test.example');
  const url = m.html.match(/href="([^"]+)"/)[1];
  assert.ok(url.startsWith('https://nexa.test/#/reset/'), url);
  const token = url.split('/').pop();
  const r = await c.post('/api/reset/' + token, { password: 'a brand new pass 42' });
  assert.equal(r.status, 200);
  assert.equal((await c.get('/api/me')).status, 200);
  assert.equal((await c.post('/api/reset/' + token, { password: 'another new pass 43' })).status, 404, 'works once');

  // three links an hour per address at most
  for (let i = 0; i < 4; i++) await srv.client().post('/api/password/forgot', { email: 'olive@test.example' });
  await new Promise((r2) => setTimeout(r2, 50));
  assert.equal(transport.sent.length, 3);
});

test('without outside mail the login page keeps the ask-your-admin note', async (t) => {
  const srv = await startServer({ publicUrl: 'https://nexa.test' });
  t.after(() => srv.stop());
  await setupOwner(srv);
  const c = srv.client();
  assert.equal((await c.get('/api/state')).body.forgotByEmail, false);
  assert.equal((await c.post('/api/password/forgot', { email: 'olive@test.example' })).status, 400);
});
