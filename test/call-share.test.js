'use strict';
// Share in a Huddle call: a new Relay email with a Cadence invite for the call. Nothing goes out until the person sends it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser } = require('./helpers');
const INV = require('../server/invites');

const INBOUND = { address: 'abc123@inbound.example', secret: 'test-inbound-secret-1234567890' };
const fakeTransport = () => { const sent = []; return { sent, sendMail: async (m) => { sent.push(m); return { messageId: m.messageId }; } }; };
const HOUR = 3600000;
const channelId = async (c, name) => (await c.get('/api/channels')).body.channels.find((x) => x.name === name).id;

test('Share in a call: the email, the invite on Cadence, and the calendar invite outside people get', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@x.example', inbound: INBOUND });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example');
  const guest = await addUser(srv, owner, 'gia@test.example', 'guest', 'Gia Guest');
  const general = await channelId(owner, 'general');
  const myAddr = (await owner.get('/api/mail')).body.my_address;

  // who may make one
  assert.equal((await srv.client().post('/api/mail/call-invite', { channel_id: general })).status, 401);
  assert.equal((await guest.post('/api/mail/call-invite', { channel_id: general })).status, 404, 'not in the channel');
  assert.equal((await owner.post('/api/mail/call-invite', { channel_id: 'c_nope' })).status, 404);

  // a call happening now: an hour from this minute, with a link that opens this channel's call
  const before = Date.now();
  const r = await owner.post('/api/mail/call-invite', { channel_id: general });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.url, /^http:\/\/127\.0\.0\.1:\d+\/call\/[A-Za-z0-9_-]{43}$/);
  assert.equal(r.body.title, 'Video call with Olive Owner');
  assert.equal(r.body.now, true);
  assert.equal(r.body.event_id, null);
  assert.ok(r.body.start_at <= before && before - r.body.start_at < 60000);
  assert.equal(r.body.end_at - r.body.start_at, HOUR);
  const info = await srv.client().get('/api/guest/call/' + r.body.url.split('/').pop());
  assert.equal(info.status, 200);
  assert.equal(transport.sent.length, 0, 'nothing is sent until the person sends the email');
  const invite = { ...r.body, tz: 'America/New_York' };

  await t.test('a draft keeps its invite, for the sender only', async () => {
    const d = await owner.post('/api/mail', { to: 'pat@outside.example', subject: r.body.title, body_html: '<p>hi</p>', draft: true, invite });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    const th = await owner.get('/api/mail/threads/' + d.body.thread_id);
    const kept = th.body.messages.at(-1).invite;
    assert.equal(kept.url, r.body.url);
    assert.equal(kept.channel_id, general);
    assert.equal(kept.tz, 'America/New_York');
    await owner.delete('/api/mail/' + d.body.id);
  });

  await t.test('a changed or made-up link is refused when sending', async () => {
    const bad = await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'x', body_html: '<p>x</p>', invite: { ...invite, url: srv.base + '/call/' + 'y'.repeat(43) } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /call link in this invite has ended/);
    const elsewhere = await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'x', body_html: '<p>x</p>', invite: { ...invite, url: 'https://evil.example/call/' + 'y'.repeat(43) } });
    assert.equal(elsewhere.status, 400);
    const otherRoom = await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'x', body_html: '<p>x</p>', invite: { ...invite, channel_id: 'c_other' } });
    assert.equal(otherRoom.status, 400);
    const backwards = await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'x', body_html: '<p>x</p>', invite: { ...invite, end_at: invite.start_at - 1 } });
    assert.equal(backwards.status, 400);
    assert.equal(transport.sent.length, 0);
  });

  await t.test('sending puts it on Cadence and sends outside people a calendar invite', async () => {
    const s = await owner.post('/api/mail', { to: 'pat@outside.example, max@test.example', cc: 'sam@outside.example', bcc: 'hidden@outside.example',
      subject: r.body.title, body_html: `<p><a href="${r.body.url}">Join the video call</a></p>`, invite });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    assert.ok(s.body.invite.event_id);
    assert.equal(s.body.invite.via, undefined);
    assert.deepEqual(s.body.inside, ['max@test.example']);

    assert.equal(transport.sent.length, 1, 'one email, with the invite in it');
    const m = transport.sent[0];
    assert.deepEqual(m.to, ['pat@outside.example']);
    assert.deepEqual(m.bcc, ['hidden@outside.example']);
    assert.equal(m.icalEvent.method, 'REQUEST');
    const lines = INV.icsLines(m.icalEvent.content);
    const v = (n) => lines.filter((l) => l.name === n);
    assert.equal(v('UID')[0].value, s.body.invite.event_id + '@nexa');
    assert.equal(v('URL')[0].value, r.body.url);
    assert.equal(v('SUMMARY')[0].value, 'Video call with Olive Owner');
    assert.equal(v('ORGANIZER')[0].value, 'mailto:' + myAddr);
    assert.deepEqual(v('ATTENDEE').map((a) => a.value).sort(), ['mailto:max@test.example', 'mailto:pat@outside.example', 'mailto:sam@outside.example'],
      'Bcc stays hidden from the guest list');

    // on the sender's calendar, and the colleague's, as a call
    const range = `from=${invite.start_at - HOUR}&to=${invite.end_at + HOUR}`;
    const mine = (await owner.get('/api/events?' + range)).body.events.find((e) => e.id === s.body.invite.event_id);
    assert.ok(mine);
    assert.equal(mine.start_at, invite.start_at);
    assert.equal(mine.tz, 'America/New_York');
    assert.match(mine.location, /Huddle video call: http/);
    assert.equal(mine.huddle, false, 'the event leaves the channel as it is');
    const theirs = await member.get('/api/events?' + range);
    assert.ok([...theirs.body.events, ...theirs.body.pending].some((e) => e.id === s.body.invite.event_id));
    // the channel is untouched: nobody was added to it or taken out
    assert.equal(srv.store.one('SELECT archived FROM channels WHERE id = ?', general).archived, 0);
  });
});

test('Share in a scheduled call adds the people to that event', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@x.example', inbound: INBOUND });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await addUser(srv, owner, 'max@test.example');
  const start = Date.now() + 2 * 24 * HOUR;
  const made = await owner.post('/api/events', { title: 'Kickoff', start_at: start, end_at: start + HOUR, huddle: true, attendees: 'pat@outside.example' });
  const ev = made.body.event;
  transport.sent.length = 0;

  const r = await owner.post('/api/mail/call-invite', { channel_id: ev.call_channel });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.event_id, ev.id);
  assert.equal(r.body.title, 'Kickoff');
  assert.equal(r.body.start_at, start);
  assert.equal(r.body.now, false);
  assert.ok(r.body.expiresAt > start + HOUR, 'the link works through the meeting');

  const s = await owner.post('/api/mail', { to: 'lee@outside.example, max@test.example', subject: 'Kickoff', body_html: '<p>Join</p>', invite: r.body });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.invite.event_id, ev.id, 'no second event');
  assert.equal(srv.store.one('SELECT COUNT(*) AS n FROM events').n, 1);
  const addrs = srv.store.all('SELECT addr FROM event_attendees WHERE event_id = ?', ev.id).map((a) => a.addr).sort();
  assert.deepEqual(addrs, ['lee@outside.example', 'max@test.example', 'pat@outside.example']);
  // the colleague can join from the event's own channel
  assert.ok(srv.store.one('SELECT 1 AS x FROM channel_members WHERE channel_id = ? AND user_id = (SELECT id FROM users WHERE email = ?)', ev.call_channel, 'max@test.example'));
  assert.equal(transport.sent.length, 1);
  assert.equal(INV.icsLines(transport.sent[0].icalEvent.content).find((l) => l.name === 'UID').value, ev.id + '@nexa');
});

test('Share in a call with no outside mail: colleagues still get the email and the invite', async (t) => {
  const srv = await startServer({});
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example');
  const general = await channelId(owner, 'general');
  const r = await owner.post('/api/mail/call-invite', { channel_id: general });
  const s = await owner.post('/api/mail', { to: 'max@test.example', subject: r.body.title, body_html: '<p>Join</p>', invite: r.body });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const theirs = await member.get(`/api/events?from=${r.body.start_at - HOUR}&to=${r.body.end_at + HOUR}`);
  assert.ok([...theirs.body.events, ...theirs.body.pending].some((e) => e.id === s.body.invite.event_id));
  // outside people are refused before anything is saved, as with any email
  const out = await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'x', body_html: '<p>x</p>', invite: r.body });
  assert.equal(out.status, 400);
  assert.equal(srv.store.one('SELECT COUNT(*) AS n FROM events').n, 1);
});
