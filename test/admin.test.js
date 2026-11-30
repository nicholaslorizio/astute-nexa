'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startServer, setupOwner, addUser } = require('./helpers');
const { createBrevoTransport, outsideMailFromEnv, parseAddress } = require('../server/mail-out');

test('admin page: roles and permissions on the Free plan', async (t) => {
  const srv = await startServer({ requirePlan: true });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const admin = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  const member = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const guest = await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');

  await t.test('owners and admins see the overview; members do not', async () => {
    const o = await owner.get('/api/admin/overview');
    assert.equal(o.status, 200);
    assert.equal(o.body.can_edit, true);
    assert.deepEqual(o.body.roles, ['admin', 'member', 'guest']);
    assert.equal(o.body.matrix.invite.member, false);
    assert.equal(o.body.matrix.channels.member, true);
    assert.equal(o.body.counts.active, 4);
    assert.equal(o.body.counts.guest, 1);
    const a = await admin.get('/api/admin/overview');
    assert.equal(a.status, 200);
    assert.equal(a.body.can_edit, false);
    assert.equal((await member.get('/api/admin/overview')).status, 403);
  });

  await t.test('only owners change permissions, and bad input is refused', async () => {
    assert.equal((await admin.patch('/api/admin/permissions', { matrix: { channels: { member: false } } })).status, 403);
    assert.equal((await owner.patch('/api/admin/permissions', { matrix: { nonsense: { member: true } } })).status, 400);
    assert.equal((await owner.patch('/api/admin/permissions', { matrix: { channels: { owner: false } } })).status, 400);
    assert.equal((await owner.patch('/api/admin/permissions', { matrix: { channels: { member: 'yes' } } })).status, 400);
    const r = await owner.patch('/api/admin/permissions', { matrix: { channels: { member: false, guest: false }, invite: { member: true }, public_links: { guest: false } } });
    assert.equal(r.status, 200);
    assert.equal(r.body.matrix.channels.member, false);
    assert.equal(r.body.matrix.invite.member, true);
    const log = (await owner.get('/api/audit')).body.events;
    assert.ok(log.some((e) => e.action === 'settings.permissions'));
  });

  await t.test('the permissions are enforced, on Free', async () => {
    assert.equal((await member.post('/api/channels', { name: 'member-room' })).status, 403);
    assert.equal((await guest.post('/api/channels', { name: 'guest-room' })).status, 403);
    assert.equal((await admin.post('/api/channels', { name: 'admin-room', member_ids: [] })).status, 201);
    assert.equal((await owner.post('/api/channels', { name: 'owner-room', member_ids: [] })).status, 201);
    assert.equal((await member.post('/api/invites', { email: 'new@test.example', role: 'member' })).status, 200);
    assert.equal((await member.post('/api/invites', { email: 'boss@test.example', role: 'admin' })).status, 403);
    assert.equal((await guest.post('/api/invites', { email: 'g2@test.example', role: 'guest' })).status, 403);
  });

  await t.test('owners can always do everything, even with admins switched off', async () => {
    await owner.patch('/api/admin/permissions', { matrix: { channels: { admin: false } } });
    assert.equal((await admin.post('/api/channels', { name: 'admin-room-2', member_ids: [] })).status, 403);
    assert.equal((await owner.post('/api/channels', { name: 'owner-room-2', member_ids: [] })).status, 201);
  });

  await t.test('pending invites are listed and can be cancelled', async () => {
    const before = (await owner.get('/api/admin/overview')).body.invites;
    const inv = before.find((i) => i.email === 'new@test.example');
    assert.ok(inv, 'the invite made above is listed');
    assert.equal(inv.invited_by, 'Max Member');
    assert.match(inv.id, /^[0-9a-f]{24}$/);
    await owner.post('/api/invites', { email: 'boss2@test.example', role: 'admin' });
    const adminInv = (await owner.get('/api/admin/overview')).body.invites.find((i) => i.email === 'boss2@test.example');
    assert.equal((await admin.delete('/api/admin/invites/' + adminInv.id)).status, 403);
    assert.equal((await member.delete('/api/admin/invites/' + inv.id)).status, 403);
    assert.equal((await admin.delete('/api/admin/invites/' + inv.id)).status, 200);
    assert.equal((await admin.delete('/api/admin/invites/' + inv.id)).status, 404);
    assert.ok(!(await owner.get('/api/admin/overview')).body.invites.some((i) => i.email === 'new@test.example'));
  });

  await t.test('people export for IT, safe in a spreadsheet', async () => {
    assert.equal((await member.get('/api/admin/people.csv')).status, 403);
    await owner.patch('/api/me', { title: '=HYPERLINK("x")' });
    const r = await admin.get('/api/admin/people.csv');
    assert.equal(r.status, 200);
    const text = r.buf.toString('utf8');
    assert.match(text, /Name,Email,Role,Title,Status,Joined,Last sign-in/);
    assert.match(text, /gus@test\.example,guest/);
    assert.ok(!/,=HYPERLINK/.test(text), 'formulas are defused');
  });

  await t.test('the older policies route is free too and reads the same settings', async () => {
    const r = await owner.patch('/api/settings/policies', { outside_mail: 'admins' });
    assert.equal(r.status, 200);
    const m = (await owner.get('/api/admin/overview')).body.matrix;
    assert.deepEqual(m.outside_mail, { admin: true, member: false, guest: false });
  });
});

test('a workspace that set the older policies keeps them', async (t) => {
  const srv = await startServer({ requirePlan: true });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  srv.store.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('policy', ?)", JSON.stringify({ channels: 'admins', invite: 'members' }));
  const m = (await owner.get('/api/admin/overview')).body.matrix;
  assert.deepEqual(m.channels, { admin: true, member: false, guest: false });
  assert.deepEqual(m.invite, { admin: true, member: true, guest: false });
});

test('outside mail through Brevo', async (t) => {
  await t.test('reads the settings from the environment', () => {
    assert.equal(outsideMailFromEnv({}).via, null);
    assert.equal(outsideMailFromEnv({ NEXA_SMTP_URL: 'smtp://x' }).via, 'smtp');
    const b = outsideMailFromEnv({ NEXA_SMTP_URL: 'smtp://x', NEXA_BREVO_API_KEY: ' key ', NEXA_SMTP_FROM: 'old@x.example' });
    assert.equal(b.via, 'brevo');
    assert.equal(b.from, 'old@x.example');
    assert.equal(outsideMailFromEnv({ NEXA_BREVO_API_KEY: 'k', NEXA_MAIL_FROM: 'new@x.example', NEXA_SMTP_FROM: 'old@x.example' }).from, 'new@x.example');
  });
  await t.test('parses addresses', () => {
    assert.deepEqual(parseAddress('"Olive Owner" <olive@test.example>'), { name: 'Olive Owner', email: 'olive@test.example' });
    assert.deepEqual(parseAddress('a@b.example'), { email: 'a@b.example' });
  });
  await t.test('sends the message in Brevo\'s shape', async () => {
    const calls = [];
    const tr = createBrevoTransport('secret-key', { fetch: async (url, o) => { calls.push({ url, o }); return new Response(JSON.stringify({ messageId: '<m1@brevo>' }), { status: 201 }); } });
    const r = await tr.sendMail({ from: '"Olive" <olive@x.example>', replyTo: 'in+abc@inbound.example', to: ['a@y.example'], cc: ['b@y.example'], bcc: [],
      subject: 'Hi', html: '<p>Hi</p>', messageId: '<1@nexa>', inReplyTo: '<0@y>', references: ['<0@y>'],
      attachments: [{ filename: 'a.txt', content: Buffer.from('hello') }] });
    assert.equal(r.messageId, '<m1@brevo>');
    assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(calls[0].o.headers['api-key'], 'secret-key');
    const b = JSON.parse(calls[0].o.body);
    assert.deepEqual(b.sender, { name: 'Olive', email: 'olive@x.example' });
    assert.deepEqual(b.to, [{ email: 'a@y.example' }]);
    assert.deepEqual(b.cc, [{ email: 'b@y.example' }]);
    assert.equal(b.bcc, undefined);
    assert.deepEqual(b.replyTo, { email: 'in+abc@inbound.example' });
    assert.equal(b.headers['In-Reply-To'], '<0@y>');
    assert.deepEqual(b.attachment, [{ name: 'a.txt', content: Buffer.from('hello').toString('base64') }]);
  });
  await t.test('only bcc still has someone in "to"', async () => {
    let body;
    const tr = createBrevoTransport('k', { fetch: async (u, o) => { body = JSON.parse(o.body); return new Response('{}', { status: 201 }); } });
    await tr.sendMail({ from: 'a@x.example', to: [], bcc: ['hidden@y.example'], subject: 's', html: 'h' });
    assert.deepEqual(body.to, [{ email: 'hidden@y.example' }]);
    assert.equal(body.bcc, undefined);
  });
  await t.test('a refusal becomes a clear error', async () => {
    const tr = createBrevoTransport('k', { fetch: async () => new Response(JSON.stringify({ code: 'unauthorized', message: 'Key not found' }), { status: 401 }) });
    await assert.rejects(tr.sendMail({ from: 'a@x.example', to: ['b@y.example'], subject: 's', html: 'h' }), /Brevo said 401: Key not found/);
  });
  await t.test('Relay sends outside mail through it and shows outside mail as on', async () => {
    let sent = null;
    const tr = createBrevoTransport('k', { fetch: async (u, o) => { sent = JSON.parse(o.body); return new Response('{}', { status: 201 }); } });
    const srv = await startServer({ mailTransport: tr, smtpFrom: 'team@x.example' });
    t.after(() => srv.stop());
    const owner = await setupOwner(srv);
    assert.equal((await owner.get('/api/settings')).body.external_mail, true);
    const r = await owner.post('/api/mail', { to: ['friend@outside.example'], subject: 'Hello', body_html: '<p>Hi there</p>' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(sent.to, [{ email: 'friend@outside.example' }]);
    assert.equal(sent.sender.email, 'team@x.example');
    assert.equal(sent.sender.name, 'Olive Owner');
  });
});
