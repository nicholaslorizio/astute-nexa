'use strict';
// A new workspace's owner confirms their email with a code before the workspace is made (server/signup-code.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCloud } = require('../server/cloud');
const { createSignupCodes } = require('../server/signup-code');
const { createBrevoTransport } = require('../server/mail-out');

const PW = 'correct horse battery 9';

function fakeTransport() {
  const sent = [];
  return { sent, sendMail: async (m) => { sent.push(m); return { messageId: 'x' }; } };
}
const codeIn = (m) => (/code is (\d{6})/.exec(m.text) || [])[1];

async function startCloud(opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-code-'));
  const c = createCloud({ dataDir, quiet: true, minFreeBytes: 0, createsPerIpPerDay: 20, ...opts });
  await new Promise((r) => c.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + c.server.address().port;
  const post = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', redirect: 'manual', headers: { origin: base, 'x-nexa-csrf': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let j = null; try { j = await r.json(); } catch { /* not json */ }
    return { status: r.status, body: j, cookies: r.headers.getSetCookie() };
  };
  const exists = (name) => fs.existsSync(path.join(dataDir, 'workspaces', name, 'nexa.db'));
  return { ...c, base, post, exists, stop: () => { c.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

const details = (email = 'olive@example.com') => ({ workspace: 'Acme', name: 'Olive', email, password: PW, sampleContent: false });

test('sign-up: the workspace is made only after the emailed code checks out', async (t) => {
  const mail = fakeTransport();
  const cloud = await startCloud({ verifyEmail: true, mailTransport: mail, smtpFrom: 'no-reply@nexa.example' });
  t.after(() => cloud.stop());

  const cfg = await (await fetch(cloud.base + '/cloud/config')).json();
  assert.equal(cfg.emailCode, true);

  const first = await cloud.post('/cloud/create?name=acme', details());
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.verify, true);
  assert.ok(first.body.ticket);
  assert.equal(cloud.exists('acme'), false, 'nothing is made before the code');
  assert.equal(first.cookies.length, 0, 'no one is signed in yet');

  assert.equal(mail.sent.length, 1);
  const m = mail.sent[0];
  assert.equal(m.to, 'olive@example.com');
  assert.match(m.from, /no-reply@nexa\.example/);
  const code = codeIn(m);
  assert.match(code, /^\d{6}$/);
  assert.match(m.subject, new RegExp(code));
  assert.ok(m.text && m.html, 'plain text and HTML');
  assert.doesNotMatch(m.text + m.html, /https?:|href=/, 'no links in the code email');

  // a wrong code, a code for another email and a made-up ticket don't make it
  const wrong = String((+code + 1) % 1e6).padStart(6, '0');
  assert.equal((await cloud.post('/cloud/create?name=acme', { ...details(), ticket: first.body.ticket, code: wrong })).status, 400);
  assert.equal((await cloud.post('/cloud/create?name=acme', { ...details('eve@example.com'), ticket: first.body.ticket, code })).status, 400);
  assert.equal((await cloud.post('/cloud/create?name=acme', { ...details(), ticket: 'made-up', code })).status, 400);
  assert.equal(cloud.exists('acme'), false);

  const ok = await cloud.post('/cloud/create?name=acme', { ...details(), ticket: first.body.ticket, code: code.slice(0, 3) + ' ' + code.slice(3) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(cloud.exists('acme'), true);
  assert.ok(ok.cookies.some((c) => c.startsWith('nexa_sid_acme=')), 'the owner is signed in');

  // the code is used up
  const again = await cloud.post('/cloud/create?name=acme2', { ...details(), ticket: first.body.ticket, code });
  assert.equal(again.status, 400);
});

test('sign-up: bad details get no code, and a code can be sent again', async (t) => {
  const mail = fakeTransport();
  let now = Date.now();
  const cloud = await startCloud({ verifyEmail: true, mailTransport: mail, signupCodes: { now: () => now } });
  t.after(() => cloud.stop());

  assert.equal((await cloud.post('/cloud/create?name=beta', { ...details(), email: 'not-an-email' })).status, 400);
  assert.equal((await cloud.post('/cloud/create?name=beta', { ...details(), password: 'short' })).status, 400);
  assert.equal((await cloud.post('/cloud/create?name=beta', { ...details(), name: '' })).status, 400);
  assert.equal((await cloud.post('/cloud/create?name=cloud', details())).status, 400, 'reserved address');
  assert.equal(mail.sent.length, 0);

  const first = await cloud.post('/cloud/create?name=beta', details());
  const ticket = first.body.ticket;
  const old = codeIn(mail.sent[0]);
  // too soon to send again
  assert.equal((await cloud.post('/cloud/create/resend', { ticket })).status, 429);
  now += 31 * 1000;
  const re = await cloud.post('/cloud/create/resend', { ticket });
  assert.equal(re.status, 200, JSON.stringify(re.body));
  assert.equal(mail.sent.length, 2);
  const fresh = codeIn(mail.sent[1]);
  if (fresh !== old) assert.equal((await cloud.post('/cloud/create?name=beta', { ...details(), ticket, code: old })).status, 400, 'the old code stops working');

  // a code runs out after 10 minutes
  now += 11 * 60 * 1000;
  const late = await cloud.post('/cloud/create?name=beta', { ...details(), ticket, code: fresh });
  assert.equal(late.status, 400);
  assert.match(late.body.error, /run out/);
  assert.equal(cloud.exists('beta'), false);
});

test('sign-up: off without outside mail, so self-hosted servers make workspaces straight away', async (t) => {
  const cloud = await startCloud({ verifyEmail: true });
  t.after(() => cloud.stop());
  const r = await cloud.post('/cloud/create?name=gamma', details());
  assert.equal(r.status, 200);
  assert.equal(r.body.verify, undefined);
  assert.equal(cloud.exists('gamma'), true);
});

test('signup codes: five wrong tries use a code up', async () => {
  const mail = fakeTransport();
  const codes = createSignupCodes({ transport: mail, from: 'no-reply@nexa.example' });
  const { ticket } = await codes.start({ name: 'delta', email: 'A@Example.com', ip: '1.2.3.4' });
  assert.equal(mail.sent[0].to, 'a@example.com');
  const code = codeIn(mail.sent[0]);
  const wrong = String((+code + 1) % 1e6).padStart(6, '0');
  for (let i = 0; i < 5; i++) assert.throws(() => codes.check({ ticket, name: 'delta', email: 'a@example.com', code: wrong }));
  assert.throws(() => codes.check({ ticket, name: 'delta', email: 'a@example.com', code }), /Too many wrong codes/);
});

test('signup codes: a failed send says so plainly', async () => {
  const codes = createSignupCodes({ transport: { sendMail: async () => { throw new Error('down'); } }, from: 'x@y.z' });
  await assert.rejects(codes.start({ name: 'eps', email: 'a@b.co', ip: '1' }), (e) => e.status === 502);
});

test('Brevo gets the plain-text copy too', async () => {
  let sent = null;
  const tr = createBrevoTransport('k', { fetch: async (u, o) => { sent = JSON.parse(o.body); return new Response('{"messageId":"m"}', { status: 201 }); } });
  await tr.sendMail({ from: 'a@b.co', to: 'c@d.co', subject: 's', html: '<p>hi</p>', text: 'hi' });
  assert.equal(sent.textContent, 'hi');
  assert.equal(sent.htmlContent, '<p>hi</p>');
});

test('sign-up: the news and offers choice comes through the code step', async (t) => {
  const mail = fakeTransport();
  const cloud = await startCloud({ verifyEmail: true, mailTransport: mail });
  t.after(() => cloud.stop());
  const first = await cloud.post('/cloud/create?name=omega', { ...details(), marketingOptOut: true });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const ok = await cloud.post('/cloud/create?name=omega', { ...details(), marketingOptOut: true, ticket: first.body.ticket, code: codeIn(mail.sent[0]) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const owners = cloud.contacts();
  assert.equal(owners.length, 1);
  assert.equal(owners[0].email, 'olive@example.com');
  assert.equal(owners[0].marketingOptOut, true);
  assert.ok(owners[0].marketingChangedAt, "the choice is dated");
});
