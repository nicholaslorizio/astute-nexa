'use strict';
// Receiving outside mail through CloudMailin's free plan ("JSON (Normalized)" format), no domain needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, setupOwner, client } = require('./helpers');
const { createCloud } = require('../server/cloud');
const { normalizeInbound, parseAddresses, hashFor, headerMap } = require('../server/inbound-format');

const SECRET = 'test-inbound-secret-1234567890';
const INBOUND = { address: 'a1b2c3d4e5@cloudmailin.net', secret: SECRET };
const fakeTransport = () => { const sent = []; return { sent, sendMail: async (m) => { sent.push(m); return { messageId: m.messageId }; } }; };
// the shape CloudMailin posts with the JSON (Normalized) format
const cm = (to, extra = {}) => ({
  envelope: { to, recipients: [to], from: 'bounces+123@mailer.outside.example', helo_domain: 'mailer.outside.example', remote_ip: '203.0.113.5', spf: { result: 'pass', domain: 'outside.example' } },
  headers: { Received: ['from a', 'from b'], Date: 'Mon, 30 Nov 2026 16:00:00 +0000', From: 'Pat Outside <pat@outside.example>', To: to, Subject: 'Hello from CloudMailin', 'Message-ID': '<cm-1@outside.example>', ...(extra.headers || {}) },
  plain: 'Line one\nLine two', html: '', reply_plain: null,
  attachments: [], ...extra, ...(extra.headers ? { headers: { Date: 'x', From: 'Pat Outside <pat@outside.example>', To: to, Subject: 'Hello from CloudMailin', ...extra.headers } } : {}),
});

test('the CloudMailin translation reads names, addresses and who the mail is for', () => {
  assert.deepEqual(parseAddresses('"Outside, Pat" <pat@outside.example>, sam@y.example'), [{ Email: 'pat@outside.example', Name: 'Outside, Pat' }, { Email: 'sam@y.example', Name: '' }]);
  assert.equal(hashFor(['nobody@else.example', 'A1B2C3D4E5+acme.k7m2p9q4rt@CloudMailin.net'], INBOUND.address), 'acme.k7m2p9q4rt');
  assert.equal(hashFor(['other+acme.x@cloudmailin.net'], INBOUND.address), '');
  assert.deepEqual(headerMap({ message_id: '<x@y>', References: ['<a@b>', '<c@d>'] }), { 'message-id': ['<x@y>'], references: ['<a@b>', '<c@d>'] });
  // Postmark's JSON passes through untouched, and anything else is refused
  const pm = { MailboxHash: 'x', Headers: [] };
  assert.equal(normalizeInbound(pm, INBOUND.address), pm);
  assert.equal(normalizeInbound({ hello: 'there' }, INBOUND.address), null);
  // the person comes from the delivered address, not from what the sender wrote in To
  const p = normalizeInbound(cm('a1b2c3d4e5+abcdefghij@cloudmailin.net', { headers: { To: 'a1b2c3d4e5+zzzzzzzzzz@cloudmailin.net' } }), INBOUND.address);
  assert.equal(p.MailboxHash, 'abcdefghij');
  assert.deepEqual(p.FromFull, { Email: 'pat@outside.example', Name: 'Pat Outside' });
});

test('outside mail in through CloudMailin: delivered, threaded, attachments saved', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@gmail.example', inbound: INBOUND });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const addr = (await owner.get('/api/mail')).body.my_address;
  assert.match(addr, /^a1b2c3d4e5\+[a-z2-9]{10}@cloudmailin\.net$/);
  const hook = client(srv.base);

  assert.equal((await hook.post('/mail/inbound/wrong-secret-0000000000', cm(addr))).status, 403);
  assert.equal((await hook.post('/mail/inbound/' + SECRET, { hello: 'there' })).status, 400);

  const sent = (await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'Question', body_html: '<p>Can you help?</p>' })).body;
  const ref = transport.sent[0].messageId;
  const r = await hook.post('/mail/inbound/' + SECRET, cm(addr, {
    headers: { Subject: 'Re: Question', 'Message-ID': '<cm-2@outside.example>', 'In-Reply-To': ref },
    attachments: [{ file_name: 'photo.png', content_type: 'image/png', size: 9, disposition: 'attachment', content: Buffer.from('png bytes').toString('base64') },
      { file_name: 'big.zip', content_type: 'application/zip', url: 'https://example.invalid/kept-elsewhere' }],
  }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.thread_id, sent.thread_id);
  assert.equal(r.body.attachments, 1);
  assert.deepEqual(r.body.skipped, ['big.zip']);
  const msgs = (await owner.get('/api/mail/threads/' + sent.thread_id)).body.messages;
  assert.equal(msgs[1].from_addr, 'pat@outside.example');
  assert.equal(msgs[1].body_html, '<p>Line one<br>Line two</p>');
  // the same message twice is delivered once; unknown people are dropped with a 200 so CloudMailin does not bounce or retry
  assert.equal((await hook.post('/mail/inbound/' + SECRET, cm(addr, { headers: { 'Message-ID': '<cm-2@outside.example>' } }))).body.dropped, 'already delivered');
  assert.equal((await hook.post('/mail/inbound/' + SECRET, cm('a1b2c3d4e5+zzzzzzzzzz@cloudmailin.net'))).body.dropped, 'no such address');
});

test('Nexa Cloud: CloudMailin mail reaches the right workspace', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-cm-'));
  const cloud = createCloud({ dataDir, quiet: true, minFreeBytes: 0, inbound: INBOUND, mailTransport: fakeTransport() });
  await new Promise((r) => cloud.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + cloud.server.address().port;
  t.after(() => { cloud.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const b = client(base);
  const made = await b.post('/cloud/create?name=acme', { workspace: 'Acme', name: 'Olive', email: 'olive@acme.example', password: 'correct horse battery 9', sampleContent: false });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const res = await fetch(base + '/w/acme', { redirect: 'manual', headers: { cookie: b.cookie } });
  const ws = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const cookie = [b.cookie, ...made.headers.getSetCookie().map((c) => c.split(';')[0]), ws].filter(Boolean).join('; ');
  const box = await (await fetch(base + '/api/mail', { headers: { cookie } })).json();
  assert.match(box.my_address, /^a1b2c3d4e5\+acme\.[a-z2-9]{10}@cloudmailin\.net$/);
  const hook = client(base);
  const r = await hook.post('/mail/inbound/' + SECRET, cm(box.my_address));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.id);
  assert.equal((await hook.post('/mail/inbound/' + SECRET, { nope: 1 })).status, 400);
  assert.equal((await hook.post('/mail/inbound/' + SECRET, cm('a1b2c3d4e5+beta.aaaaaaaaaa@cloudmailin.net'))).body.dropped, 'no such workspace');
});
