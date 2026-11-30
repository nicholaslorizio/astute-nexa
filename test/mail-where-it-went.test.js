'use strict';
// Relay says where a message went: by email, inside Nexa, or only to Sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser } = require('./helpers');

const fakeTransport = () => { const sent = []; return { sent, sendMail: async (m) => { sent.push(m); return { messageId: m.messageId }; } }; };

test('mail to your own address goes out by email when outside mail is on', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@gmail.example' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const me = (await owner.get('/api/me')).body;
  const myEmail = (me.user || me).email;
  const r = await owner.post('/api/mail', { to: myEmail, subject: 'Test to myself', body_html: '<p>hi</p>' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.emailed, [myEmail]);
  assert.deepEqual(r.body.inside, []);
  assert.equal(transport.sent.length, 1);
  assert.deepEqual(transport.sent[0].to, [myEmail]);
});

test('a colleague gets it inside Nexa, and the answer says so', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@gmail.example' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await addUser(srv, owner, 'max@test.example');
  const r = await owner.post('/api/mail', { to: 'max@test.example, pat@outside.example', subject: 'Hi' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.inside, ['max@test.example']);
  assert.deepEqual(r.body.emailed, ['pat@outside.example']);
  assert.deepEqual(transport.sent[0].to, ['pat@outside.example']);
});

test('without outside mail, mail to yourself is flagged as only in Sent', async (t) => {
  const srv = await startServer({});
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const me = (await owner.get('/api/me')).body;
  const r = await owner.post('/api/mail', { to: (me.user || me).email, subject: 'Test' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.self_only, true);
});
