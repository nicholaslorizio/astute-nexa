'use strict';
// Pro: sending and receiving mail as name@yourdomain.com. Brevo and DNS are faked here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, setupOwner, addUser, client, PW } = require('./helpers');
const { createBrevoDomains, checkDns, normDomain, hostPart } = require('../server/mail-domains');
const { createCloud } = require('../server/cloud');

const SECRET = 'test-inbound-secret-1234567890';
const INBOUND = { address: 'abc123@inbound.postmarkapp.com', secret: SECRET };
const setPlan = (srv, p) => srv.store.run("INSERT INTO meta (k, v) VALUES ('plan', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", p);
const fakeTransport = (refuseFrom = null) => {
  const sent = [];
  return { sent, sendMail: async (m) => {
    if (refuseFrom && String(m.from).includes(refuseFrom)) throw new Error('Brevo said 400: sender not valid');
    sent.push(m); return { messageId: m.messageId };
  } };
};
const BREVO_RECORDS = (d) => ({
  brevo_code: { type: 'TXT', value: `brevo-code:${d}-abc`, host_name: '@', status: false },
  dkim_record: { type: 'TXT', value: 'k=rsa;p=MIGf', host_name: 'mail._domainkey', status: false },
  dmarc_record: { type: 'TXT', value: 'v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com', host_name: '_dmarc', status: false },
});
// a fake of Brevo's /senders/domains API
function fakeBrevo() {
  const domains = new Map();
  const calls = [];
  const provider = {
    kind: 'brevo',
    async add(d) { calls.push(['add', d]); if (!domains.has(d)) domains.set(d, { authed: false, dnsReady: false }); return { records: recs(d), authenticated: false }; },
    async get(d) { calls.push(['get', d]); const x = domains.get(d); return { records: recs(d), authenticated: !!(x && x.authed) }; },
    async authenticate(d) { calls.push(['authenticate', d]); const x = domains.get(d); if (x && x.dnsReady) { x.authed = true; return true; } return false; },
    async remove(d) { calls.push(['remove', d]); domains.delete(d); },
  };
  const recs = (d) => Object.entries(BREVO_RECORDS(d)).map(([k, x]) => ({ purpose: { brevo_code: 'brevo_code', dkim_record: 'dkim', dmarc_record: 'dmarc' }[k], type: x.type, host: hostPart(x.host_name, d), value: x.value, ok: !!(domains.get(d) || {}).authed }));
  return { provider, domains, calls };
}
// a fake DNS: name -> list of TXT strings
function fakeDns() {
  const txt = new Map();
  return { txt, resolver: { async resolveTxt(n) { if (!txt.has(n)) { const e = new Error('none'); e.code = 'ENOTFOUND'; throw e; } return txt.get(n).map((v) => [v]); } } };
}
const forwarded = (fwd, to, extra = {}) => ({
  From: 'pat@outside.example', FromFull: { Email: 'pat@outside.example', Name: 'Pat Outside' },
  To: to, ToFull: [{ Email: to, Name: '' }], OriginalRecipient: fwd, MailboxHash: fwd.split('+')[1].split('@')[0],
  Subject: 'Hi', TextBody: 'Hello', HtmlBody: '', Headers: [{ Name: 'Message-ID', Value: `<m-${Math.random()}@outside.example>` }], Attachments: [], ...extra,
});

test('domain names are cleaned up and checked', () => {
  assert.equal(normDomain(' https://www.Acme.COM/path '), 'acme.com');
  assert.equal(normDomain('ceo@acme.co.uk'), 'acme.co.uk');
  assert.equal(normDomain('localhost'), null);
  assert.equal(normDomain('acme..com'), null);
  assert.equal(normDomain('1.2.3.4'), null);
  assert.equal(hostPart('@', 'acme.com'), '');
  assert.equal(hostPart('mail._domainkey.acme.com.', 'acme.com'), 'mail._domainkey');
});

test('Brevo client: adds, finds an existing domain, authenticates and removes', async () => {
  const seen = [];
  const fetch = async (url, o) => {
    seen.push([o.method, url.replace('https://api.brevo.com/v3', ''), o.headers['api-key']]);
    const ok = (j, s = 200) => ({ ok: s < 300, status: s, text: async () => JSON.stringify(j) });
    if (o.method === 'POST') return ok({ code: 'invalid_parameter', message: 'Domain already exists in your account' }, 400);
    if (o.method === 'GET') return ok({ domain: 'acme.com', verified: true, authenticated: false, dns_records: BREVO_RECORDS('acme.com') });
    if (o.method === 'PUT') return ok({ code: 'invalid_parameter', message: 'DNS records not configured' }, 400);
    if (o.method === 'DELETE') return ok({ message: 'not found' }, 404);
    return ok({}, 500);
  };
  const b = createBrevoDomains('key-1', { fetch });
  const got = await b.add('acme.com');
  assert.deepEqual(got.records.map((r) => [r.purpose, r.host]), [['brevo_code', ''], ['dkim', 'mail._domainkey'], ['dmarc', '_dmarc']]);
  assert.equal(await b.authenticate('acme.com'), false);
  await b.remove('acme.com'); // a 404 is fine
  assert.deepEqual(seen.map((s) => s[0] + ' ' + s[1]), ['POST /senders/domains', 'GET /senders/domains/acme.com', 'PUT /senders/domains/acme.com/authenticate', 'DELETE /senders/domains/acme.com']);
  assert.ok(seen.every((s) => s[2] === 'key-1'));
});

test('DNS check reads each record, and SPF and DMARC are matched loosely', async () => {
  const { txt, resolver } = fakeDns();
  txt.set('acme.com', ['v=spf1 include:_spf.google.com include:spf.brevo.com ~all', 'brevo-code:x']);
  txt.set('_dmarc.acme.com', ['v=DMARC1; p=reject']);
  const out = await checkDns('acme.com', [
    { purpose: 'brevo_code', host: '', value: 'brevo-code:x' }, { purpose: 'dkim', host: 'mail._domainkey', value: 'k=rsa' },
    { purpose: 'spf', host: '', value: 'v=spf1 include:spf.brevo.com ~all' }, { purpose: 'dmarc', host: '_dmarc', value: 'v=DMARC1; p=none' },
  ], resolver);
  assert.deepEqual(out.map((r) => r.dns), [true, false, true, true]);
});

test('own domain: Pro only, admins set it up, DNS proves ownership, then mail goes both ways', async (t) => {
  const brevo = fakeBrevo();
  const dns = fakeDns();
  const transport = fakeTransport();
  const srv = await startServer({ requirePlan: true, mailTransport: transport, smtpFrom: 'team@gmail.example', inbound: INBOUND, mailDomainApi: brevo.provider, dnsResolver: dns.resolver });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { email: 'olive@acme.com' });
  const admin = await addUser(srv, owner, 'ada@acme.com', 'admin', 'Ada Admin');
  const member = await addUser(srv, owner, 'max@gmail.example', 'member', 'Max Member');
  const guest = await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
  const ids = Object.fromEntries((await owner.get('/api/users')).body.users.map((u) => [u.name.split(' ')[0].toLowerCase(), u.id]));

  await t.test('Free sees it as Pro, and adding is refused', async () => {
    const r = await owner.get('/api/admin/mail-domains');
    assert.equal(r.status, 200);
    assert.equal(r.body.pro, false);
    assert.equal((await owner.post('/api/admin/mail-domains', { domain: 'acme.com' })).status, 402);
    assert.equal(brevo.calls.length, 0);
  });

  let dom;
  await t.test('on Pro, only owners and admins add a domain, and shared mail domains are refused', async () => {
    setPlan(srv, 'pro');
    assert.equal((await member.get('/api/admin/mail-domains')).status, 403);
    assert.equal((await member.post('/api/admin/mail-domains', { domain: 'acme.com' })).status, 403);
    assert.equal((await guest.post('/api/admin/mail-domains', { domain: 'acme.com' })).status, 403);
    assert.equal((await admin.post('/api/admin/mail-domains', { domain: 'gmail.com' })).status, 400);
    assert.equal((await admin.post('/api/admin/mail-domains', { domain: 'not a domain' })).status, 400);
    const r = await admin.post('/api/admin/mail-domains', { domain: 'Acme.com' });
    assert.equal(r.status, 201);
    dom = r.body.domain;
    assert.equal(dom.domain, 'acme.com');
    assert.equal(dom.status, 'pending');
    assert.deepEqual(dom.records.map((x) => x.purpose), ['ownership', 'brevo_code', 'dkim', 'spf', 'dmarc']);
    assert.match(dom.records[0].value, /^nexa-domain-verify=[a-z2-9]{24}$/);
    assert.equal(dom.records[0].host, '_nexa-verify');
    assert.match(dom.forward_to, /^abc123\+d-[a-z2-9]{10}@inbound\.postmarkapp\.com$/);
    assert.equal((await admin.post('/api/admin/mail-domains', { domain: 'acme.com' })).status, 409);
    const log = (await owner.get('/api/audit')).body.events;
    assert.ok(log.some((e) => e.action === 'mail.domain_added'));
  });

  await t.test('it stays off until both Brevo and the ownership record check out', async () => {
    let r = await admin.post('/api/admin/mail-domains/acme.com/check', {});
    assert.equal(r.status, 200);
    assert.equal(r.body.domain.status, 'pending');
    assert.deepEqual(r.body.missing, ['ownership', 'brevo_code', 'dkim']);
    assert.equal((await admin.post('/api/admin/mail-domains/acme.com/check', {})).status, 429, 'checks are spaced out');
    // Brevo's records alone are not enough: another workspace on the same Brevo account would see them too
    brevo.domains.get('acme.com').dnsReady = true;
    srv.store.run("UPDATE mail_domains SET checked_at = 0");
    r = await admin.post('/api/admin/mail-domains/acme.com/check', {});
    assert.equal(r.body.domain.status, 'pending');
    assert.deepEqual(r.body.missing, ['ownership']);
    dns.txt.set('_nexa-verify.acme.com', [dom.records[0].value]);
    srv.store.run("UPDATE mail_domains SET checked_at = 0");
    r = await admin.post('/api/admin/mail-domains/acme.com/check', {});
    assert.equal(r.body.domain.status, 'verified');
    assert.deepEqual(r.body.missing, []);
    // people who sign in with an @acme.com address get it; guests and others do not
    const list = (await owner.get('/api/admin/mail-domains')).body.people;
    const addr = Object.fromEntries(list.map((p) => [p.name.split(' ')[0].toLowerCase(), p.address]));
    assert.equal(addr.olive, 'olive@acme.com');
    assert.equal(addr.ada, 'ada@acme.com');
    assert.equal(addr.max, null);
    assert.equal(addr.gus, undefined);
  });

  await t.test('admins give addresses; bad, taken or off-domain addresses are refused', async () => {
    assert.equal((await member.put('/api/admin/mail-addresses/' + ids.max, { address: 'max@acme.com' })).status, 403);
    assert.equal((await admin.put('/api/admin/mail-addresses/' + ids.max, { address: 'max@other.example' })).status, 400);
    assert.equal((await admin.put('/api/admin/mail-addresses/' + ids.max, { address: 'ada@acme.com' })).status, 409);
    assert.equal((await admin.put('/api/admin/mail-addresses/' + ids.gus, { address: 'gus@acme.com' })).status, 400);
    assert.equal((await admin.put('/api/admin/mail-addresses/' + ids.max, { address: '.max@acme.com' })).status, 400);
    const r = await admin.put('/api/admin/mail-addresses/' + ids.max, { address: 'Max@Acme.com' });
    assert.equal(r.status, 200);
    assert.equal(r.body.address, 'max@acme.com');
  });

  await t.test('mail goes out from the domain address, with replies to it', async () => {
    const box = (await member.get('/api/mail')).body;
    assert.equal(box.my_address, 'max@acme.com');
    assert.equal(box.own_domain, true);
    const r = await member.post('/api/mail', { to: 'pat@outside.example', subject: 'From acme', body_html: '<p>Hi</p>' });
    assert.equal(r.status, 201);
    const m = transport.sent.at(-1);
    assert.equal(m.from, '"Max Member" <max@acme.com>');
    assert.equal(m.replyTo, 'max@acme.com');
  });

  await t.test("a colleague's domain address stays inside Nexa", async () => {
    const before = transport.sent.length;
    const r = await member.post('/api/mail', { to: 'ada@acme.com', subject: 'Inside', body_html: '<p>Hi</p>' });
    assert.equal(r.status, 201);
    assert.equal(transport.sent.length, before);
    const inbox = (await admin.get('/api/mail')).body.threads;
    assert.ok(inbox.some((x) => x.subject === 'Inside'));
  });

  await t.test('forwarded mail reaches the person it was sent to, and unknown addresses go to the catch-all', async () => {
    let r = srv.receiveMail(forwarded(dom.forward_to, 'max@acme.com', { Subject: 'For Max' }));
    assert.ok(r.id);
    assert.ok((await member.get('/api/mail')).body.threads.some((x) => x.subject === 'For Max'));
    // a forwarder that rewrites To still says who it was for in Delivered-To
    r = srv.receiveMail(forwarded(dom.forward_to, 'undisclosed-recipients:;', { Subject: 'Via header', ToFull: [], Headers: [{ Name: 'Delivered-To', Value: 'ada@acme.com' }] }));
    assert.ok(r.id);
    assert.ok((await admin.get('/api/mail')).body.threads.some((x) => x.subject === 'Via header'));
    // sent to two people at once: each gets their own copy
    r = srv.receiveMail(forwarded(dom.forward_to, 'max@acme.com', { Subject: 'Both', CcFull: [{ Email: 'ada@acme.com' }] }));
    assert.equal(r.delivered, 2);
    // nobody has sales@: the catch-all (whoever added the domain) gets it
    r = srv.receiveMail(forwarded(dom.forward_to, 'sales@acme.com', { Subject: 'For sales' }));
    assert.ok(r.id);
    assert.ok((await admin.get('/api/mail')).body.threads.some((x) => x.subject === 'For sales'));
    // with no catch-all it is dropped
    assert.equal((await owner.patch('/api/admin/mail-domains/acme.com', { catchall_user: ids.gus })).status, 400);
    assert.equal((await owner.patch('/api/admin/mail-domains/acme.com', { catchall_user: null })).status, 200);
    r = srv.receiveMail(forwarded(dom.forward_to, 'sales@acme.com', { Subject: 'Dropped' }));
    assert.equal(r.dropped, 'no one has that address');
    // a made-up domain token goes nowhere
    r = srv.receiveMail(forwarded('abc123+d-zzzzzzzzzz@inbound.postmarkapp.com', 'max@acme.com'));
    assert.equal(r.dropped, 'no such address');
    assert.ok((await owner.get('/api/admin/mail-domains')).body.domains[0].last_mail_at > 0);
  });

  await t.test('back on Free, mail goes from the shared address again, and forwarded mail still arrives', async () => {
    setPlan(srv, 'free');
    const r = await member.post('/api/mail', { to: 'pat@outside.example', subject: 'Free again', body_html: '<p>Hi</p>' });
    assert.equal(r.status, 201);
    assert.equal(transport.sent.at(-1).from, '"Max Member" <team@gmail.example>');
    assert.match(transport.sent.at(-1).replyTo, /@inbound\.postmarkapp\.com$/);
    assert.ok(srv.receiveMail(forwarded(dom.forward_to, 'max@acme.com', { Subject: 'Still here' })).id);
    setPlan(srv, 'pro');
  });

  await t.test('removing a verified domain takes it off Brevo and clears addresses', async () => {
    assert.equal((await member.delete('/api/admin/mail-domains/acme.com')).status, 403);
    const r = await admin.delete('/api/admin/mail-domains/acme.com');
    assert.equal(r.status, 200);
    assert.ok(brevo.calls.some((c) => c[0] === 'remove' && c[1] === 'acme.com'));
    assert.equal((await member.get('/api/mail')).body.own_domain, false);
    const log = (await owner.get('/api/audit')).body.events;
    assert.ok(log.some((e) => e.action === 'mail.domain_removed'));
  });
});

test('own domain: a pending domain is never taken off Brevo, and a refused sender falls back', async (t) => {
  const brevo = fakeBrevo();
  const dns = fakeDns();
  const transport = fakeTransport('@acme.com');
  const srv = await startServer({ requirePlan: true, mailTransport: transport, smtpFrom: 'team@gmail.example', inbound: INBOUND, mailDomainApi: brevo.provider, dnsResolver: dns.resolver });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { email: 'olive@acme.com' });
  setPlan(srv, 'pro');
  // another workspace may own this domain on the same Brevo account; an unproven one must not remove it
  const pending = (await owner.post('/api/admin/mail-domains', { domain: 'other.example.net' }));
  assert.equal(pending.status, 400, 'example domains are refused');
  const p2 = await owner.post('/api/admin/mail-domains', { domain: 'pending-co.com' });
  assert.equal(p2.status, 201);
  assert.equal((await owner.delete('/api/admin/mail-domains/pending-co.com')).status, 200);
  assert.ok(!brevo.calls.some((c) => c[0] === 'remove'));

  const d = (await owner.post('/api/admin/mail-domains', { domain: 'acme.com' })).body.domain;
  brevo.domains.get('acme.com').dnsReady = true;
  dns.txt.set('_nexa-verify.acme.com', [d.records[0].value]);
  assert.equal((await owner.post('/api/admin/mail-domains/acme.com/check', {})).body.domain.status, 'verified');
  const r = await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'Fallback', body_html: '<p>Hi</p>' });
  assert.equal(r.status, 201);
  const m = transport.sent.at(-1);
  assert.equal(m.from, '"Olive Owner" <team@gmail.example>');
  assert.equal(m.replyTo, 'olive@acme.com', 'replies still come back to the domain');
  assert.ok((await owner.get('/api/audit')).body.events.some((e) => e.action === 'mail.domain_sender_refused'));
});

test('own domain on Nexa Cloud: forwarded mail finds its workspace', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-domains-'));
  const brevo = fakeBrevo();
  const dns = fakeDns();
  const cloud = createCloud({ dataDir, quiet: true, minFreeBytes: 0, inbound: INBOUND, mailTransport: fakeTransport(), mailDomainApi: brevo.provider, dnsResolver: dns.resolver });
  await new Promise((r) => cloud.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + cloud.server.address().port;
  t.after(() => { cloud.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const b = client(base);
  const made = await b.post('/cloud/create?name=acme', { workspace: 'Acme', name: 'Olive', email: 'olive@acme.com', password: PW, sampleContent: false });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const res = await fetch(base + '/w/acme', { redirect: 'manual', headers: { cookie: b.cookie } });
  const ws = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const cookie = [b.cookie, ...made.headers.getSetCookie().map((c) => c.split(';')[0]), ws].filter(Boolean).join('; ');
  const call = (method, p, body) => fetch(base + p, { method, headers: { origin: base, 'x-nexa-csrf': '1', 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  cloud.tenants.get('acme').store.run("INSERT INTO meta (k, v) VALUES ('plan', 'pro') ON CONFLICT(k) DO UPDATE SET v = excluded.v");
  const add = await call('POST', '/api/admin/mail-domains', { domain: 'acme.com' });
  assert.equal(add.status, 201);
  const dom = (await add.json()).domain;
  assert.match(dom.forward_to, /^abc123\+acme\.d-[a-z2-9]{10}@inbound\.postmarkapp\.com$/);
  brevo.domains.get('acme.com').dnsReady = true;
  dns.txt.set('_nexa-verify.acme.com', [dom.records[0].value]);
  const chk = await call('POST', '/api/admin/mail-domains/acme.com/check', {});
  assert.equal((await chk.json()).domain.status, 'verified');
  const hook = await client(base).post('/mail/inbound/' + SECRET, forwarded(dom.forward_to, 'olive@acme.com', { Subject: 'Cloud hello' }));
  assert.equal(hook.status, 200, JSON.stringify(hook.body));
  assert.ok(hook.body.id);
});

test('own domain with CloudMailin receiving: forwarded mail is routed by the forwarding headers', async (t) => {
  const brevo = fakeBrevo();
  const dns = fakeDns();
  const CM = { address: 'a1b2c3d4e5@cloudmailin.net', secret: SECRET };
  const srv = await startServer({ requirePlan: true, mailTransport: fakeTransport(), smtpFrom: 'team@gmail.example', inbound: CM, mailDomainApi: brevo.provider, dnsResolver: dns.resolver });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { email: 'olive@acme.com' });
  setPlan(srv, 'pro');
  const dom = (await owner.post('/api/admin/mail-domains', { domain: 'acme.com' })).body.domain;
  assert.match(dom.forward_to, /^a1b2c3d4e5\+d-[a-z2-9]{10}@cloudmailin\.net$/);
  brevo.domains.get('acme.com').dnsReady = true;
  dns.txt.set('_nexa-verify.acme.com', [dom.records[0].value]);
  assert.equal((await owner.post('/api/admin/mail-domains/acme.com/check', {})).body.domain.status, 'verified');
  // CloudMailin's JSON (Normalized): delivered to the forwarding address, the original To kept in the headers
  const body = {
    envelope: { to: dom.forward_to, recipients: [dom.forward_to], from: 'bounces@fwd.example' },
    headers: { From: 'Pat Outside <pat@outside.example>', To: 'olive@acme.com', Subject: 'Via CloudMailin', 'Message-ID': '<cm-fwd@outside.example>', 'X-Forwarded-To': dom.forward_to },
    plain: 'Hello', html: '', attachments: [],
  };
  const r = await client(srv.base).post('/mail/inbound/' + SECRET, body);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.id);
  assert.ok((await owner.get('/api/mail')).body.threads.some((x) => x.subject === 'Via CloudMailin'));
});
