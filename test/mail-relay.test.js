'use strict';
// Relay mail to and from outside addresses: SMTP out, Postmark's inbound webhook in, on Free and Pro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, setupOwner, addUser, client } = require('./helpers');
const { limitsFromEnv } = require('../server/plan');
const { createCloud } = require('../server/cloud');

const SECRET = 'test-inbound-secret-1234567890';
const INBOUND = { address: 'abc123@inbound.postmarkapp.com', secret: SECRET };
const setPlan = (srv, p) => srv.store.run("INSERT INTO meta (k, v) VALUES ('plan', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", p);
const fakeTransport = () => { const sent = []; return { sent, sendMail: async (m) => { sent.push(m); return { messageId: m.messageId }; } }; };
const postmark = (to, extra = {}) => ({
  From: 'pat@outside.example', FromName: 'Pat Outside', FromFull: { Email: 'pat@outside.example', Name: 'Pat Outside' },
  To: to, ToFull: [{ Email: to, Name: '', MailboxHash: to.split('+')[1].split('@')[0] }], MailboxHash: to.split('+')[1].split('@')[0],
  Subject: 'Hello from outside', TextBody: 'Line one\nLine two\n\nNew paragraph <b>not bold</b>', HtmlBody: '',
  Headers: [{ Name: 'Message-ID', Value: '<out-1@outside.example>' }], Attachments: [], ...extra,
});

test('outside mail out: Reply-To comes back to Nexa, files go along, and Free has a daily cap', async (t) => {
  const transport = fakeTransport();
  const limits = limitsFromEnv({});
  limits.free.mailPerDay = 3;
  const srv = await startServer({ requirePlan: true, mailTransport: transport, smtpFrom: 'team@gmail.example', inbound: INBOUND, planLimits: limits });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example');

  const box = (await owner.get('/api/mail')).body;
  assert.equal(box.external, true);
  assert.match(box.my_address, /^abc123\+[a-z2-9]{10}@inbound\.postmarkapp\.com$/);
  assert.equal(box.outside_left, 3);
  assert.equal((await owner.get('/api/mail')).body.my_address, box.my_address, 'the address stays the same');

  const up = (await owner.post('/api/upload', Buffer.from('report body'), { 'x-filename': 'report.txt', 'content-type': 'text/plain' })).body.file;
  const doc = (await owner.post('/api/files', { kind: 'doc', title: 'Notes' })).body.file;
  const r = await owner.post('/api/mail', { to: 'pat@outside.example, max@test.example', subject: 'Report', body_html: '<p>Here</p>', attachments: [up.id, doc.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.not_attached, ['Notes']);
  const m = transport.sent[0];
  assert.deepEqual(m.to, ['pat@outside.example']);
  assert.equal(m.replyTo, box.my_address);
  assert.equal(m.from, '"Olive Owner" <team@gmail.example>');
  assert.match(m.messageId, /^<ml_.+@gmail\.example>$/);
  assert.equal(m.attachments.length, 1);
  assert.equal(m.attachments[0].filename, 'report.txt');
  assert.equal(m.attachments[0].content.toString(), 'report body');
  // people in the workspace get it inside Nexa, as before
  assert.equal((await member.get('/api/mail')).body.threads[0].subject, 'Report');

  assert.equal((await owner.post('/api/mail', { to: 'a@x.example, b@x.example', subject: 'Two' })).status, 201);
  const over = await owner.post('/api/mail', { to: 'c@x.example', subject: 'Three' });
  assert.equal(over.status, 429);
  assert.match(over.body.error, /3 outside addresses a day on Free, and has 0 left/);
  // inside mail has no cap
  assert.equal((await owner.post('/api/mail', { to: 'max@test.example', subject: 'Inside' })).status, 201);

  setPlan(srv, 'pro');
  assert.equal((await owner.patch('/api/settings/policies', { outside_mail: 'admins' })).status, 200);
  assert.equal((await member.post('/api/mail', { to: 'pat@outside.example', subject: 'Hi' })).status, 403);
});

test('outside mail in: Postmark delivers to the right person, threads replies, and drops spam', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@gmail.example', inbound: INBOUND });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const addr = (await owner.get('/api/mail')).body.my_address;
  const hook = client(srv.base);

  assert.equal((await hook.post('/mail/inbound/wrong-secret-0000000000', postmark(addr))).status, 403);

  // a reply to mail sent from Nexa joins that conversation
  const sent = (await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'Question', body_html: '<p>Can you help?</p>' })).body;
  const ref = transport.sent[0].messageId;
  const r = await hook.post('/mail/inbound/' + SECRET, postmark(addr, {
    Subject: 'Re: Question', Headers: [{ Name: 'Message-ID', Value: '<out-1@outside.example>' }, { Name: 'In-Reply-To', Value: ref }],
    Attachments: [{ Name: 'photo.png', Content: Buffer.from('png bytes').toString('base64'), ContentType: 'image/png', ContentLength: 9 }],
  }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.thread_id, sent.thread_id);
  assert.equal(r.body.attachments, 1);
  const inbox = (await owner.get('/api/mail')).body;
  assert.equal(inbox.threads[0].subject, 'Re: Question');
  assert.equal(inbox.threads[0].from_addr, 'pat@outside.example');
  const thread = (await owner.get('/api/mail/threads/' + sent.thread_id)).body.messages;
  assert.equal(thread.length, 2);
  const got = thread[1];
  assert.equal(got.body_html, '<p>Line one<br>Line two</p><p>New paragraph &lt;b&gt;not bold&lt;/b&gt;</p>');
  assert.equal(got.attachments[0].title, 'photo.png');
  const att = (await owner.get('/api/files/' + got.attachments[0].id)).body.file;
  assert.deepEqual(att.crumbs.map((c) => c.title), ['Mail attachments']);

  // the same message twice is delivered once
  assert.equal((await hook.post('/mail/inbound/' + SECRET, postmark(addr, { Headers: [{ Name: 'Message-ID', Value: '<out-1@outside.example>' }] }))).body.dropped, 'already delivered');
  // HTML mail is cleaned
  const h = await hook.post('/mail/inbound/' + SECRET, postmark(addr, { HtmlBody: '<p onclick="x()">Hi<script>alert(1)</script></p>', Headers: [{ Name: 'Message-ID', Value: '<out-2@outside.example>' }] }));
  const hm = (await owner.get('/api/mail/threads/' + h.body.thread_id)).body.messages[0];
  assert.equal(hm.body_html, '<p>Hi</p>');
  // spam and unknown addresses are dropped, with a 200 so Postmark does not retry
  const spam = await hook.post('/mail/inbound/' + SECRET, postmark(addr, { Headers: [{ Name: 'X-Spam-Score', Value: '7.5' }, { Name: 'Message-ID', Value: '<s@x>' }] }));
  assert.deepEqual([spam.status, spam.body.dropped], [200, 'spam']);
  const nobody = await hook.post('/mail/inbound/' + SECRET, postmark('abc123+zzzzzzzzzz@inbound.postmarkapp.com'));
  assert.deepEqual([nobody.status, nobody.body.dropped], [200, 'no such address']);
});

test('without inbound settings there is no outside address and the webhook is closed', async (t) => {
  const srv = await startServer({});
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const box = (await owner.get('/api/mail')).body;
  assert.equal(box.my_address, null);
  assert.equal(box.external, false);
  assert.equal((await client(srv.base).post('/mail/inbound/' + SECRET, {})).status, 403);
});

test('Nexa Cloud: one inbound address serves every workspace', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-mail-'));
  const cloud = createCloud({ dataDir, quiet: true, minFreeBytes: 0, inbound: INBOUND, mailTransport: fakeTransport() });
  await new Promise((r) => cloud.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + cloud.server.address().port;
  t.after(() => { cloud.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const b = client(base);
  const PW = 'correct horse battery 9';
  const made = await b.post('/cloud/create?name=acme', { workspace: 'Acme', name: 'Olive', email: 'olive@acme.example', password: PW, sampleContent: false });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  // the workspace's own session cookie has its name in it
  const res = await fetch(base + '/w/acme', { redirect: 'manual', headers: { cookie: b.cookie } });
  const ws = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const cookie = [b.cookie, ...made.headers.getSetCookie().map((c) => c.split(';')[0]), ws].filter(Boolean).join('; ');
  const box = await (await fetch(base + '/api/mail', { headers: { cookie } })).json();
  assert.match(box.my_address, /^abc123\+acme\.[a-z2-9]{10}@inbound\.postmarkapp\.com$/);
  const hook = client(base);
  assert.equal((await hook.post('/mail/inbound/nope-nope-nope-nope-nope', postmark(box.my_address))).status, 403);
  const r = await hook.post('/mail/inbound/' + SECRET, postmark(box.my_address));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.id);
  const other = await hook.post('/mail/inbound/' + SECRET, postmark('abc123+beta.aaaaaaaaaa@inbound.postmarkapp.com'));
  assert.equal(other.body.dropped, 'no such workspace');
});
