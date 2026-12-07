'use strict';
// A connected mail and calendar account (the add-on's sync): outside mail and invites go through it, Nexa tells it
// about changes, and what it brings in is filed in Relay and Cadence.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadAddon } = require('../server/addon');
const { startServer, setupOwner, addUser } = require('./helpers');

const DAY = 86400000;

test('a connected account sends outside mail, takes over invites, and hears about changes', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: path.join(__dirname, 'fixtures', 'sync-addon') });
  const st = addon.state;
  const srv = await startServer({ addon, ...addon.fromEnv({}) }); // no SMTP set up at all
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await addUser(srv, owner, 'max@test.example');

  const box = (await owner.get('/api/mail')).body;
  assert.equal(box.external, true);
  assert.deepEqual(box.connected, { label: 'Outlook', address: 'owner@firm.example' });
  assert.equal(box.my_address, 'owner@firm.example');

  const r = await owner.post('/api/mail', { to: 'pat@outside.example, max@test.example', subject: 'Hi', body_html: '<p>Hello</p>' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.emailed, ['pat@outside.example']);
  assert.equal(st.sent.length, 1);
  assert.deepEqual(st.sent[0].msg.to, ['pat@outside.example']);
  assert.match(st.sent[0].msg.from, /<owner@firm\.example>$/);
  assert.equal(st.sent[0].ref.messageId, r.body.id);
  assert.equal(srv.store.one('SELECT external_status FROM mail_messages WHERE id = ?', r.body.id).external_status, 'sent');

  // moving and deleting tell the account
  await owner.patch('/api/mail/' + r.body.id, { folder: 'trash' });
  assert.deepEqual(st.changes.at(-1).ids, [r.body.id]);
  assert.equal(st.changes.at(-1).type, 'mail.state');
  assert.equal(st.changes.at(-1).folder, 'trash');
  await owner.delete('/api/mail/' + r.body.id);
  assert.equal(st.changes.at(-1).type, 'mail.deleted');

  // the connected calendar sends the invitations, so Nexa doesn't send a second one
  const start = Date.now() + DAY;
  const ev = await owner.post('/api/events', { title: 'Kickoff', start_at: start, end_at: start + 3600000, attendees: 'pat@outside.example' });
  assert.equal(ev.status, 201);
  assert.deepEqual(ev.body.invites, { sent: [], failed: [], skipped: null, via: 'Outlook' });
  assert.equal(st.changes.at(-1).type, 'event.saved');
  assert.equal(st.changes.at(-1).id, ev.body.event.id);
  await owner.patch('/api/events/' + ev.body.event.id, { title: 'Kickoff call' });
  assert.equal(st.changes.at(-1).type, 'event.saved');
  await owner.delete('/api/events/' + ev.body.event.id);
  assert.equal(st.changes.at(-1).type, 'event.deleted');

  // without a connection, Nexa says outside mail isn't set up, as before
  st.connected = false;
  const no = await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'Hi', body_html: '<p>x</p>' });
  assert.equal(no.status, 400);
  st.connected = true;
});

test('mail brought in from another service keeps its folders, threads, dates and files', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: path.join(__dirname, 'fixtures', 'sync-addon') });
  const st = addon.state;
  const srv = await startServer({ addon, ...addon.fromEnv({}) });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const me = srv.store.one("SELECT * FROM users WHERE role = 'owner'");
  const old = Date.UTC(2024, 2, 5, 14, 0);

  const a = st.relay.importMail(me, { msgId: '<a@x.example>', from: 'Pat@Outside.example', fromName: 'Pat', to: ['owner@firm.example'], subject: 'Contract',
    text: 'First line\nsecond\n\nNew <para>', date: old, folder: 'inbox', isRead: true,
    attachments: [{ name: 'terms.pdf', mime: 'application/pdf', buf: Buffer.from('%PDF-1.4 test') }] });
  assert.equal(a.attachments, 1);
  const again = st.relay.importMail(me, { msgId: '<a@x.example>', from: 'pat@outside.example', subject: 'Contract', text: 'x', date: old });
  assert.equal(again.duplicate, true);
  assert.equal(again.id, a.id);
  const b = st.relay.importMail(me, { msgId: '<b@x.example>', refs: ['<a@x.example>'], from: 'owner@firm.example', to: ['pat@outside.example'], subject: 'Re: Contract',
    html: '<p>Signed <script>alert(1)</script></p>', date: old + 3600000, folder: 'sent' });
  assert.equal(b.thread_id, a.thread_id, 'a reply joins its conversation');
  const c = st.relay.importMail(me, { threadKey: 'conv-9', from: 'lee@outside.example', subject: 'Matter 12', text: 'one', date: old, label: 'Clients/Acme' , folder: 'archive' });
  const d = st.relay.importMail(me, { threadKey: 'conv-9', from: 'lee@outside.example', subject: 'Matter 12', text: 'two', date: old + 1, label: 'Clients/Acme', folder: 'archive' });
  assert.equal(c.thread_id, d.thread_id, 'the service\'s own conversation id threads mail without references');

  const row = srv.store.one('SELECT * FROM mail_messages WHERE id = ?', a.id);
  assert.equal(row.created_at, old, 'the original date is kept');
  assert.equal(row.from_addr, 'pat@outside.example');
  assert.match(row.body_html, /<p>First line<br>second<\/p><p>New &lt;para&gt;<\/p>/);
  assert.doesNotMatch(srv.store.one('SELECT body_html FROM mail_messages WHERE id = ?', b.id).body_html, /script/);
  const thread = (await owner.get('/api/mail/threads/' + a.thread_id)).body.messages;
  assert.equal(thread.length, 2);
  assert.equal(thread[0].attachments[0].title, 'terms.pdf');

  const inbox = (await owner.get('/api/mail')).body;
  assert.deepEqual(inbox.labels, [{ label: 'Clients/Acme', count: 2, unread: 2 }]);
  assert.equal((await owner.get('/api/mail?folder=archive')).body.threads.length, 0, 'custom folders are kept apart from Archive');
  const acme = (await owner.get('/api/mail?folder=' + encodeURIComponent('label:Clients/Acme'))).body;
  assert.equal(acme.threads.length, 1);
  assert.equal(acme.threads[0].count, 2);
  // moving into and out of a custom folder from Nexa
  await owner.patch('/api/mail/' + a.id, { label: 'Clients/Acme', whole_thread: true });
  assert.equal((await owner.get('/api/mail?folder=' + encodeURIComponent('label:Clients/Acme'))).body.threads.length, 2);
  assert.equal(st.changes.at(-1).label, 'Clients/Acme');
  await owner.patch('/api/mail/' + c.id, { folder: 'inbox' });
  assert.equal(srv.store.one('SELECT label FROM mail_boxes WHERE message_id = ?', c.id).label, null);

  // the account's own changes come back without being sent out again
  const before = st.changes.length;
  st.relay.setMailState(me, a.id, { isRead: false, starred: true });
  st.relay.setMailState(me, d.id, { folder: 'trash' });
  assert.equal(st.changes.length, before);
  assert.equal(srv.store.one('SELECT starred FROM mail_boxes WHERE message_id = ?', a.id).starred, 1);
  st.relay.removeMail(me, d.id);
  assert.equal(srv.store.one('SELECT 1 AS x FROM mail_messages WHERE id = ?', d.id), undefined);
});

test('invitations from another calendar are answered, not edited', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: path.join(__dirname, 'fixtures', 'sync-addon') });
  const st = addon.state;
  const srv = await startServer({ addon, ...addon.fromEnv({}) });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const me = srv.store.one("SELECT * FROM users WHERE role = 'owner'");
  const start = Date.now() + 2 * DAY;
  const { id } = st.relay.upsertEvent(me, { title: 'Board review', start_at: start, end_at: start + 3600000, source: 'Outlook', readonly: true,
    organizer: 'Dana Partner', response: 'pending', attendees: [{ addr: 'dana@firm.example', response: 'accepted' }, { addr: 'bad address' }] });
  const mine = await owner.get(`/api/events?from=${start - DAY}&to=${start + DAY}`);
  const e = mine.body.events.find((x) => x.id === id);
  assert.equal(e.readonly, true);
  assert.equal(e.can_edit, false);
  assert.equal(e.source, 'Outlook');
  assert.equal(e.organizer, 'Dana Partner');
  assert.equal(e.my_response, 'pending');
  assert.equal(e.attendees.length, 1);
  assert.ok(mine.body.pending.some((x) => x.id === id), 'it waits for an answer');
  assert.equal((await owner.patch('/api/events/' + id, { title: 'Mine now' })).status, 403);
  assert.equal((await owner.delete('/api/events/' + id)).status, 403);
  assert.equal((await owner.post(`/api/events/${id}/rsvp`, { response: 'accepted' })).status, 200);
  assert.deepEqual(st.changes.at(-1), { user: me.id, type: 'event.rsvp', id, response: 'accepted' });
  // updated from the calendar, and declined ones drop off
  st.relay.upsertEvent(me, { id, title: 'Board review (moved)', start_at: start + 3600000, end_at: start + 7200000, readonly: true, organizer: 'Dana Partner', response: 'declined' });
  const after = (await owner.get(`/api/events?from=${start - DAY}&to=${start + DAY}`)).body;
  assert.ok(!after.events.some((x) => x.id === id));
  assert.equal(srv.store.one('SELECT title FROM events WHERE id = ?', id).title, 'Board review (moved)');
  // a long event is kept to 60 days rather than refused
  const long = st.relay.upsertEvent(me, { title: 'Sabbatical', start_at: start, end_at: start + 90 * DAY, all_day: true });
  const ev = st.relay.eventById(long.id);
  assert.equal(ev.end_at - ev.start_at, 60 * DAY);
  assert.equal(st.relay.deleteEvent(me, long.id), true);
  assert.equal(st.relay.eventById(long.id), null);
});
