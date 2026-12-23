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
  assert.deepEqual((await owner.get('/api/me/two-step')).body, { on: true, app: true, phones: [], backupLeft: 10, canUse: true, password: true, emailConfirm: false });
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

// ---------- a QR code to scan, Google and Apple sign-ins, and approving on a phone ----------
const { qrDataUrl, deviceName } = require('../server/two-step');
const sidOf = (setCookie) => String(setCookie).split(';')[0];
async function asSso(srv, c, email) {
  srv.store.run("UPDATE users SET pass_hash = 'sso$none' WHERE email = ?", email);
  c.cookie = sidOf(srv.ssoSignIn({ email, ua: 'test' }));
}

test('setup shows a QR code an authenticator app can scan, with the text key beside it', async () => {
  const srv = await startServer();
  const owner = await setupOwner(srv);
  const s = await owner.post('/api/me/two-step/start', { password: PW });
  assert.equal(s.status, 200);
  assert.match(s.body.qr, /^data:image\/svg\+xml;base64,/);
  assert.match(Buffer.from(s.body.qr.split(',')[1], 'base64').toString(), /<svg[\s\S]*<\/svg>/);
  assert.match(s.body.secret, /^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/);
  assert.match(qrDataUrl('otpauth://totp/x?secret=AB'), /^data:image\/svg/);
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'), 'Chrome on Windows');
  await srv.stop();
});

test('someone who signs in with Google can turn on two-step sign-in, confirming with an emailed code', async () => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@x.example', publicUrl: 'https://nexa.test/' });
  const owner = await setupOwner(srv);
  await asSso(srv, owner, 'olive@test.example');
  const info = (await owner.get('/api/me/two-step')).body;
  assert.equal(info.canUse, true);
  assert.equal(info.password, false);
  assert.equal(info.emailConfirm, true);
  const ask = await owner.post('/api/me/two-step/start', {});
  assert.equal(ask.status, 200);
  assert.equal(ask.body.emailSent, true);
  const mail = transport.sent.at(-1);
  assert.equal(mail.to, 'olive@test.example');
  const code = mail.subject.match(/(\d{6})/)[1];
  const wrong = await owner.post('/api/me/two-step/start', { emailCode: code === '000000' ? '111111' : '000000' });
  assert.equal(wrong.status, 403);
  const s = await owner.post('/api/me/two-step/start', { emailCode: code });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.ok(s.body.qr);
  const secret = s.body.secret.replace(/\s/g, '');
  const on = await owner.post('/api/me/two-step/on', { code: totp(secret, stepNow()) });
  assert.equal(on.status, 200);
  assert.equal(on.body.backupCodes.length, 10);
  // the code works once
  assert.equal((await owner.post('/api/me/two-step/start', { emailCode: code })).status, 400); // the app is set up already
  await srv.stop();
});

test('without outside mail, a Google sign-in from the last 30 minutes confirms it is you', async () => {
  const srv = await startServer();
  const owner = await setupOwner(srv);
  await asSso(srv, owner, 'olive@test.example');
  assert.equal((await owner.post('/api/me/two-step/start', {})).status, 200);
  srv.store.run('UPDATE sessions SET created_at = ?', Date.now() - 31 * 60 * 1000);
  const old = await owner.post('/api/me/two-step/start', {});
  assert.equal(old.status, 403);
  assert.match(old.body.error, /sign back in/);
  await srv.stop();
});

test('with two-step on, Google sign-in still asks for the code before it signs in', async () => {
  const srv = await startServer();
  const owner = await setupOwner(srv);
  await asSso(srv, owner, 'olive@test.example');
  const s = await owner.post('/api/me/two-step/start', {});
  const secret = s.body.secret.replace(/\s/g, '');
  const step = stepNow();
  await owner.post('/api/me/two-step/on', { code: totp(secret, step) });

  const pending = srv.ssoSignIn({ email: 'olive@test.example', ua: 'test' });
  assert.ok(srv.ssoWaitsOnTwoStep(pending));
  assert.match(pending, /HttpOnly/);
  const browser = srv.client();
  browser.cookie = sidOf(pending);
  const st = (await browser.get('/api/state')).body;
  assert.equal(st.user, null);
  assert.deepEqual(st.twoStepPending, { app: true, phone: false, email: false });
  assert.equal((await browser.get('/api/me')).status, 401);
  const bad = await browser.post('/api/login/two-step', { code: '000000' });
  assert.equal(bad.status, 401);
  const r = await browser.post('/api/login/two-step', { code: totp(secret, step + 1) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.headers.getSetCookie().some((c) => /^nexa_sid_2s=;/.test(c)), 'the waiting cookie is cleared');
  assert.equal((await browser.get('/api/me')).body.user.email, 'olive@test.example');
  // without two-step, Google signs straight in
  assert.ok(!srv.ssoWaitsOnTwoStep('nexa_sid=abc; Path=/'));
  await srv.stop();
});

test('a phone with Nexa open approves a sign-in when the right number is tapped', async () => {
  const srv = await startServer();
  const owner = await setupOwner(srv);
  // the phone: already signed in, it becomes the way to approve
  const phone = srv.client();
  await phone.post('/api/login', { email: 'olive@test.example', password: PW });
  const add = await phone.post('/api/me/two-step/phone', { password: PW }, { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile/15E148 Safari/604.1' });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.equal(add.body.name, 'Safari on iPhone');
  assert.equal(add.body.backupCodes.length, 10);
  const key = add.body.key;
  const info = (await phone.get('/api/me/two-step')).body;
  assert.equal(info.on, true);
  assert.equal(info.app, false);
  assert.equal(info.phones.length, 1);
  assert.equal((await owner.get('/api/me')).status, 401, 'turning it on signs other browsers out');
  assert.equal((await phone.get('/api/me')).status, 200, 'but not the phone that turned it on');

  // a laptop signs in: password, then the phone
  const laptop = srv.client();
  const login = await laptop.post('/api/login', { email: 'olive@test.example', password: PW });
  assert.equal(login.body.twoStep, true);
  assert.deepEqual(login.body.methods, { app: false, phone: true, email: false });
  const ticket = login.body.ticket;
  const first = await laptop.post('/api/login/two-step/ask', { ticket });
  assert.equal(first.status, 200);
  assert.ok(first.body.number >= 10 && first.body.number <= 99);
  // the phone sees the question only with its own key
  assert.deepEqual((await phone.get('/api/me/two-step/asks')).body.asks, []);
  let asks = (await phone.get('/api/me/two-step/asks', undefined, { 'x-nexa-device': key })).body.asks;
  assert.equal(asks.length, 1);
  assert.equal(asks[0].choices.length, 3);
  assert.ok(asks[0].choices.includes(first.body.number));
  assert.equal((await laptop.post('/api/login/two-step/wait', { ticket })).body.status, 'waiting');
  // a wrong number turns it away
  const wrongPick = asks[0].choices.find((n) => n !== first.body.number);
  const no = await phone.post('/api/me/two-step/asks/' + asks[0].id, { pick: wrongPick }, { 'x-nexa-device': key });
  assert.equal(no.body.approved, false);
  assert.equal((await laptop.post('/api/login/two-step/wait', { ticket })).body.status, 'denied');
  assert.equal((await laptop.get('/api/me')).status, 401);
  // asked again, the right number signs the laptop in
  const again = await laptop.post('/api/login/two-step/ask', { ticket });
  asks = (await phone.get('/api/me/two-step/asks', undefined, { 'x-nexa-device': key })).body.asks;
  assert.equal(asks.length, 1);
  const yes = await phone.post('/api/me/two-step/asks/' + asks[0].id, { pick: again.body.number }, { 'x-nexa-device': key });
  assert.equal(yes.body.approved, true);
  const done = await laptop.post('/api/login/two-step/wait', { ticket });
  assert.equal(done.status, 200);
  assert.equal(done.body.ok, true);
  assert.equal((await laptop.get('/api/me')).body.user.email, 'olive@test.example');
  // the ticket is used up
  assert.equal((await laptop.post('/api/login/two-step/wait', { ticket })).status, 401);
  await srv.stop();
});

test('No on the phone turns a sign-in away, and nobody else can answer for the phone', async () => {
  const srv = await startServer();
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example');
  const key = (await owner.post('/api/me/two-step/phone', { password: PW })).body.key;
  const maxKey = (await max.post('/api/me/two-step/phone', { password: PW })).body.key;
  const laptop = srv.client();
  const ticket = (await laptop.post('/api/login', { email: 'olive@test.example', password: PW })).body.ticket;
  const n = (await laptop.post('/api/login/two-step/ask', { ticket })).body.number;
  // Max's phone sees nothing of Olive's sign-in, and can't answer it
  assert.deepEqual((await max.get('/api/me/two-step/asks', undefined, { 'x-nexa-device': maxKey })).body.asks, []);
  // Olive's key in Max's browser doesn't belong to Max
  assert.equal((await max.get('/api/me/two-step/asks', undefined, { 'x-nexa-device': key })).body.phone, false);
  const id = (await owner.get('/api/me/two-step/asks', undefined, { 'x-nexa-device': key })).body.asks[0].id;
  assert.equal((await max.post('/api/me/two-step/asks/' + id, { pick: n }, { 'x-nexa-device': maxKey })).status, 404);
  const deny = await owner.post('/api/me/two-step/asks/' + id, { deny: true }, { 'x-nexa-device': key });
  assert.equal(deny.body.approved, false);
  assert.equal((await laptop.post('/api/login/two-step/wait', { ticket })).body.status, 'denied');
  // a person with no phone can't be asked
  assert.equal((await srv.client().post('/api/login/two-step/ask', { ticket: 'nope' })).status, 401);
  await srv.stop();
});

test('the phone itself signs back in with its own key, and the last phone can only go with Turn off', async () => {
  const srv = await startServer();
  const owner = await setupOwner(srv);
  const add = (await owner.post('/api/me/two-step/phone', { password: PW })).body;
  await owner.post('/api/logout');
  owner.cookie = '';
  const t1 = (await owner.post('/api/login', { email: 'olive@test.example', password: PW })).body.ticket;
  assert.equal((await owner.post('/api/login/two-step', { ticket: t1, device: 'x'.repeat(43) })).status, 401);
  const r = await owner.post('/api/login/two-step', { ticket: t1, device: add.key });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // the only way left can't be removed by itself
  const rm = await owner.delete('/api/me/two-step/phone/' + add.id);
  assert.equal(rm.status, 400);
  // with an authenticator app as well, it can
  const s = await owner.post('/api/me/two-step/start', { password: PW });
  const secret = s.body.secret.replace(/\s/g, '');
  const on = await owner.post('/api/me/two-step/on', { code: totp(secret, stepNow()) });
  assert.equal(on.body.backupCodes, null, 'adding the app keeps the backup codes already given');
  assert.equal((await owner.delete('/api/me/two-step/phone/' + add.id)).status, 200);
  assert.equal((await owner.get('/api/me/two-step')).body.phones.length, 0);
  await srv.stop();
});

test('turning off from the phone needs the password, and clears phones and codes', async () => {
  const srv = await startServer();
  const owner = await setupOwner(srv);
  const key = (await owner.post('/api/me/two-step/phone', { password: PW })).body.key;
  assert.equal((await owner.post('/api/me/two-step/off', { password: 'wrong' }, { 'x-nexa-device': key })).status, 403);
  assert.equal((await owner.post('/api/me/two-step/off', { password: PW, code: '123456' })).status, 403);
  assert.equal((await owner.post('/api/me/two-step/off', { password: PW }, { 'x-nexa-device': key })).status, 200);
  const info = (await owner.get('/api/me/two-step')).body;
  assert.equal(info.on, false);
  assert.equal(info.backupLeft, 0);
  assert.equal(srv.store.one('SELECT COUNT(*) AS n FROM two_step_devices').n, 0);
  await srv.stop();
});

test('someone the workspace requires two-step for can add a phone to meet it', async () => {
  const srv = await startServer();
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example');
  await turnOn(owner);
  assert.equal((await owner.put('/api/settings/two-step', { required: true })).status, 200);
  assert.equal((await max.get('/api/files')).status, 403);
  const add = await max.post('/api/me/two-step/phone', { password: PW });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.equal((await max.get('/api/state')).body.signInStep, null);
  await srv.stop();
});

// ---------- no signed-in phone to answer: a code by email ----------
async function phoneOnly(srv) {
  const owner = await setupOwner(srv);
  const add = await owner.post('/api/me/two-step/phone', { password: PW });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  return owner;
}
const signInWithPassword = async (c) => (await c.post('/api/login', { email: 'olive@test.example', password: PW })).body;

test('with no signed-in phone, a code by email finishes signing in, once', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@x.example', publicUrl: 'https://nexa.test/' });
  t.after(() => srv.stop());
  await phoneOnly(srv);
  const c = srv.client();
  const login = await signInWithPassword(c);
  assert.equal(login.twoStep, true);
  assert.deepEqual(login.methods, { app: false, phone: true, email: true });
  const ticket = login.ticket;

  const sent = await c.post('/api/login/two-step/email', { ticket }, { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.to, 'ol***@test.example');
  const mail = transport.sent.at(-1);
  assert.equal(mail.to, 'olive@test.example');
  assert.match(mail.html, /Chrome on Android/);
  const code = mail.subject.match(/(\d{6})/)[1];

  const wrong = await c.post('/api/login/two-step', { ticket, emailCode: code === '000000' ? '111111' : '000000' });
  assert.equal(wrong.status, 401);
  assert.equal((await c.get('/api/me')).status, 401);
  const ok = await c.post('/api/login/two-step', { ticket, emailCode: code });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await c.get('/api/me')).body.user.email, 'olive@test.example');
  // the sign-in is over, so the same code can't open a second one
  assert.equal((await srv.client().post('/api/login/two-step', { ticket, emailCode: code })).status, 401);
  // a code from one sign-in doesn't finish another
  const c2 = srv.client();
  const again = await signInWithPassword(c2);
  assert.equal((await c2.post('/api/login/two-step', { ticket: again.ticket, emailCode: code })).status, 401);
  // the phone still works as the first choice
  assert.equal((await c2.post('/api/login/two-step/ask', { ticket: again.ticket })).status, 200);
});

test('a newer email replaces the older code, and a sign-in can ask for three at most', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@x.example', publicUrl: 'https://nexa.test/' });
  t.after(() => srv.stop());
  await phoneOnly(srv);
  const c = srv.client();
  const { ticket } = await signInWithPassword(c);
  await c.post('/api/login/two-step/email', { ticket });
  const old = transport.sent.at(-1).subject.match(/(\d{6})/)[1];
  await c.post('/api/login/two-step/email', { ticket });
  const fresh = transport.sent.at(-1).subject.match(/(\d{6})/)[1];
  assert.equal((await c.post('/api/login/two-step/email', { ticket })).status, 200);
  assert.equal((await c.post('/api/login/two-step/email', { ticket })).status, 429);
  if (old !== fresh) assert.equal((await c.post('/api/login/two-step', { ticket, emailCode: old })).status, 401);
  const last = transport.sent.at(-1).subject.match(/(\d{6})/)[1];
  assert.equal((await c.post('/api/login/two-step', { ticket, emailCode: last })).status, 200);
});

test('no code by email without outside mail, for Google-only accounts, or right after a reset by email', async (t) => {
  // without outside mail
  const plain = await startServer();
  t.after(() => plain.stop());
  await phoneOnly(plain);
  const p = plain.client();
  const pl = await signInWithPassword(p);
  assert.equal(pl.methods.email, false);
  assert.equal((await p.post('/api/login/two-step/email', { ticket: pl.ticket })).status, 400);

  // with mail, Google-only accounts: the inbox is often the same account, so it wouldn't be a second step
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@x.example', publicUrl: 'https://nexa.test/' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await asSso(srv, owner, 'olive@test.example');
  const s = await owner.post('/api/me/two-step/start', {});
  const code = transport.sent.at(-1).subject.match(/(\d{6})/)[1];
  const st = await owner.post('/api/me/two-step/start', { emailCode: code });
  await owner.post('/api/me/two-step/on', { code: totp(st.body.secret.replace(/\s/g, ''), stepNow()) });
  assert.ok(s.status === 200);
  const browser = srv.client();
  browser.cookie = sidOf(srv.ssoSignIn({ email: 'olive@test.example', ua: 'test' }));
  assert.deepEqual((await browser.get('/api/state')).body.twoStepPending, { app: true, phone: false, email: false });
  assert.equal((await browser.post('/api/login/two-step/email', {})).status, 400);

  // a password reset by an emailed link in the last day turns it off for that account
  const srv2 = await startServer({ mailTransport: fakeTransport(), smtpFrom: 'team@x.example', publicUrl: 'https://nexa.test/' });
  t.after(() => srv2.stop());
  await phoneOnly(srv2);
  const uid = srv2.store.one('SELECT id FROM users WHERE email = ?', 'olive@test.example').id;
  srv2.store.run('INSERT INTO password_resets (token_hash, user_id, created_by, created_at, expires_at, used_at) VALUES (?,?,?,?,?,?)',
    'h1', uid, uid, Date.now() - 1000, Date.now() + 3600e3, Date.now() - 500);
  const r = await signInWithPassword(srv2.client());
  assert.equal(r.methods.email, false);
});
