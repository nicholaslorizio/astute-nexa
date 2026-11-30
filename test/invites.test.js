'use strict';
// Huddle call links in Relay mail, and Cadence invites that Google, Outlook and Apple calendars accept.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser, client } = require('./helpers');
const INV = require('../server/invites');
const { createBrevoTransport } = require('../server/mail-out');
const NexaEmoji = require('../shared/emoji');
const { toDocHtml } = require('../server/mcp');

const SECRET = 'test-inbound-secret-1234567890';
const INBOUND = { address: 'abc123@inbound.example', secret: SECRET };
const fakeTransport = () => { const sent = []; return { sent, sendMail: async (m) => { sent.push(m); return { messageId: m.messageId }; } }; };
const HOUR = 3600000;

test('invite files: standard fields, folded lines, time zones and replies', () => {
  const start = Date.UTC(2026, 11, 3, 15, 0);
  const e = { id: 'ev_abcdEFGH1234', seq: 2, title: 'Plan, review; and ship', description: 'Line one\nLine two', location: '', start_at: start, end_at: start + HOUR,
    all_day: 0, recurrence: 'weekly', repeat_until: null, tz: 'America/New_York' };
  const url = 'https://nexa.example/w/team/call/' + 'x'.repeat(43);
  const ics = INV.inviteIcs(e, { method: 'REQUEST', organizer: { name: 'Olive "O" Owner', email: 'abc123+k3x9@inbound.example' },
    attendees: [{ addr: 'pat@outside.example', response: 'pending' }, { addr: 'max@test.example', name: 'Max', response: 'accepted' }], callUrl: url });
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  const lines = INV.icsLines(ics);
  const v = (n) => lines.filter((l) => l.name === n);
  assert.equal(v('METHOD')[0].value, 'REQUEST');
  assert.equal(v('UID')[0].value, 'ev_abcdEFGH1234@nexa');
  assert.equal(v('SEQUENCE')[0].value, '2');
  assert.equal(v('DTSTART').at(-1).params.TZID, 'America/New_York');
  assert.equal(v('DTSTART').at(-1).value, '20261203T100000');
  assert.equal(v('RRULE').at(-1).value, 'FREQ=WEEKLY');
  assert.equal(v('SUMMARY')[0].value, 'Plan\\, review\\; and ship');
  assert.equal(v('URL')[0].value, url);
  assert.match(v('LOCATION')[0].value, /Huddle video call/);
  assert.equal(v('ORGANIZER')[0].value, 'mailto:abc123+k3x9@inbound.example');
  assert.equal(v('ORGANIZER')[0].params.CN, 'O Owner'.replace(/^/, 'Olive '));
  assert.deepEqual(v('ATTENDEE').map((a) => [a.value, a.params.PARTSTAT, a.params.RSVP]),
    [['mailto:pat@outside.example', 'NEEDS-ACTION', 'TRUE'], ['mailto:max@test.example', 'ACCEPTED', 'TRUE']]);
  // the zone's daylight saving rules travel with the invite
  assert.deepEqual(v('BEGIN').map((l) => l.value), ['VCALENDAR', 'VTIMEZONE', 'DAYLIGHT', 'STANDARD', 'VEVENT']);
  const tzRules = lines.filter((l) => l.name === 'RRULE' && /YEARLY/.test(l.value)).map((l) => l.value);
  assert.deepEqual(tzRules, ['FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'FREQ=YEARLY;BYMONTH=11;BYDAY=1SU']);

  const cancel = INV.icsLines(INV.inviteIcs({ ...e, recurrence: 'none' }, { method: 'CANCEL', organizer: { name: 'O', email: 'o@x.example' }, attendees: [] }));
  assert.equal(cancel.find((l) => l.name === 'STATUS').value, 'CANCELLED');
  assert.ok(!cancel.some((l) => l.name === 'VTIMEZONE' || l.value === 'VTIMEZONE'));

  const allDay = INV.icsLines(INV.inviteIcs({ ...e, all_day: 1, recurrence: 'none', start_at: Date.UTC(2026, 11, 3), end_at: Date.UTC(2026, 11, 3, 23, 59) }, {}));
  assert.equal(allDay.find((l) => l.name === 'DTSTART').value, '20261203');
  assert.equal(allDay.find((l) => l.name === 'DTEND').value, '20261204');

  // what Google Calendar sends back when someone says yes
  const reply = ['BEGIN:VCALENDAR', 'METHOD:REPLY', 'BEGIN:VEVENT', 'UID:ev_abcdEFGH1234@nexa', 'ATTENDEE;CN="Pat";PARTSTAT=ACCEPTED:mailto:Pat@Outside.example', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  assert.deepEqual(INV.parseReply(reply), { uid: 'ev_abcdEFGH1234@nexa', attendees: [{ addr: 'pat@outside.example', response: 'accepted' }] });
  assert.equal(INV.parseReply(reply.replace('REPLY', 'REQUEST')), null);
  assert.equal(INV.eventIdFromUid('ev_abcdEFGH1234@nexa'), 'ev_abcdEFGH1234');
  assert.equal(INV.eventIdFromUid('ev_abcdEFGH1234@google.com'), null);
  assert.ok(INV.sameToken(INV.rsvpToken('s', 'ev_1', 'A@b.example'), INV.rsvpToken('s', 'ev_1', 'a@b.example')));
  assert.ok(!INV.sameToken(INV.rsvpToken('s', 'ev_1', 'a@b.example'), INV.rsvpToken('s', 'ev_2', 'a@b.example')));
});

test('Brevo sends the invite as an .ics file', async () => {
  let body;
  const t = createBrevoTransport('key', { fetch: async (u, o) => { body = JSON.parse(o.body); return new Response('{"messageId":"<x>"}', { status: 201 }); } });
  await t.sendMail({ from: '"O" <team@x.example>', to: 'pat@outside.example', subject: 'Invitation: Plan', html: '<p>hi</p>', icalEvent: { method: 'REQUEST', filename: 'invite.ics', content: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' } });
  assert.equal(body.attachment.length, 1);
  assert.equal(body.attachment[0].name, 'invite.ics');
  assert.equal(Buffer.from(body.attachment[0].content, 'base64').toString(), 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
});

test('emoji shortcodes for Claude, outside code', () => {
  assert.equal(NexaEmoji.shortcodes('Shipped :rocket: :tada: :nope:'), 'Shipped 🚀 🎉 :nope:');
  assert.equal(NexaEmoji.shortcodes(':+1: :white_check_mark:'), '👍 ✅');
  assert.equal(toDocHtml('Done :white_check_mark: and `:tada:`'), '<p>Done ✅ and <code>:tada:</code></p>');
  assert.ok(NexaEmoji.LIST.length >= 80);
});

test('Relay: a Huddle call link to put in an email', async (t) => {
  const srv = await startServer({ mailTransport: fakeTransport(), smtpFrom: 'team@x.example', inbound: INBOUND });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const guest = await addUser(srv, owner, 'gia@test.example', 'guest', 'Gia Guest');
  assert.equal((await srv.client().post('/api/mail/call-link', {})).status, 401);
  assert.equal((await guest.post('/api/mail/call-link', {})).status, 403);
  const r = await owner.post('/api/mail/call-link', { subject: 'Quarterly review' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.url, /^http:\/\/127\.0\.0\.1:\d+\/call\/[A-Za-z0-9_-]{43}$/);
  assert.match(r.body.channel_name, /^call-[a-z2-9]{5}$/);
  assert.ok(r.body.expiresAt > Date.now() + 6 * 24 * HOUR);
  // the room is private to the sender, and the link opens its call for someone without an account
  const room = srv.store.one('SELECT kind, topic FROM channels WHERE id = ?', r.body.channel_id);
  assert.equal(room.kind, 'private');
  assert.equal(room.topic, 'Call: Quarterly review');
  const info = await srv.client().get('/api/guest/call/' + r.body.path.split('/').pop());
  assert.equal(info.status, 200);
  assert.equal(info.body.host, 'Olive Owner');
});

test('Cadence: invites, updates, cancellations and answers for outside guests', async (t) => {
  const transport = fakeTransport();
  const srv = await startServer({ mailTransport: transport, smtpFrom: 'team@x.example', inbound: INBOUND });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example');
  const myAddr = (await owner.get('/api/mail')).body.my_address;
  const start = Date.now() + 2 * 24 * HOUR;

  const made = await owner.post('/api/events', { title: 'Kickoff', start_at: start, end_at: start + HOUR, huddle: true, tz: 'America/New_York',
    attendees: 'pat@outside.example, max@test.example, sam@outside.example' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const ev = made.body.event;
  assert.deepEqual(made.body.invites, { sent: ['pat@outside.example', 'sam@outside.example'], failed: [], skipped: null });
  assert.ok(ev.call_channel);
  assert.match(ev.call_path, /^\/call\/[A-Za-z0-9_-]{43}$/);
  assert.equal(ev.attendees.find((a) => a.addr === 'pat@outside.example').outside, true);
  // the member from the workspace is in the call's channel; outside guests get the link only
  assert.ok(srv.store.one('SELECT 1 AS x FROM channel_members WHERE channel_id = ? AND user_id = (SELECT id FROM users WHERE email = ?)', ev.call_channel, 'max@test.example'));
  const memberView = (await member.get(`/api/events?from=${start - HOUR}&to=${start + 2 * HOUR}`)).body.pending[0];
  assert.equal(memberView.call_path, null, 'only the organizer sees the guest link');

  assert.equal(transport.sent.length, 2);
  const inv = transport.sent[0];
  assert.equal(inv.to, 'pat@outside.example');
  assert.equal(inv.subject, 'Invitation: Kickoff');
  assert.equal(inv.replyTo, myAddr);
  assert.equal(inv.icalEvent.method, 'REQUEST');
  const lines = INV.icsLines(inv.icalEvent.content);
  assert.equal(lines.find((l) => l.name === 'ORGANIZER').value, 'mailto:' + myAddr);
  assert.equal(lines.find((l) => l.name === 'URL').value, srv.base + ev.call_path);
  assert.equal(lines.find((l) => l.name === 'SEQUENCE').value, '0');
  assert.match(inv.html, /Join the video call/);
  const rsvpUrl = /href="([^"]+\/rsvp\/[^"?]+)\?r=accepted"/.exec(inv.html)[1];
  assert.ok(rsvpUrl.startsWith(srv.base + '/rsvp/' + ev.id + '/'));
  assert.notEqual(rsvpUrl, /href="([^"]+\/rsvp\/[^"?]+)\?r=accepted"/.exec(transport.sent[1].html)[1], 'each guest has their own buttons');

  await t.test('the Yes button page answers only when pressed', async () => {
    const web = client(srv.base);
    const path = rsvpUrl.slice(srv.base.length);
    const page = await web.get(path + '?r=accepted');
    assert.equal(page.status, 200);
    assert.match(page.buf.toString(), /Kickoff/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const resp = () => srv.store.one('SELECT response FROM event_attendees WHERE event_id = ? AND addr = ?', ev.id, 'pat@outside.example').response;
    assert.equal(resp(), 'pending', 'opening the link answers nothing');
    const res = await fetch(srv.base + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'r=accepted', redirect: 'manual' });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Your answer is saved/);
    assert.equal(resp(), 'accepted');
    assert.equal((await web.get(`/rsvp/${ev.id}/${'A'.repeat(32)}`)).status, 404);
  });

  await t.test('an answer from a calendar app comes back by mail', async () => {
    const hook = client(srv.base);
    const reply = (from, partstat) => Buffer.from(['BEGIN:VCALENDAR', 'METHOD:REPLY', 'BEGIN:VEVENT', `UID:${ev.id}@nexa`, `ATTENDEE;PARTSTAT=${partstat}:mailto:${from}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')).toString('base64');
    const mail = (from, partstat, id) => ({ From: from, FromFull: { Email: from, Name: '' }, To: myAddr, MailboxHash: myAddr.split('+')[1].split('@')[0],
      Subject: 'Accepted: Kickoff', TextBody: 'Sam has accepted.', Headers: [{ Name: 'Message-ID', Value: `<${id}@outside.example>` }],
      Attachments: [{ Name: 'invite.ics', ContentType: 'text/calendar; method=REPLY', Content: reply(from === 'eve@outside.example' ? 'sam@outside.example' : from, partstat) }] });
    const r = await hook.post('/mail/inbound/' + SECRET, mail('sam@outside.example', 'TENTATIVE', 'r1'));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.rsvp, { event_id: ev.id, response: 'tentative' });
    assert.equal(r.body.attachments, 0, 'the answer file is not saved to Vault');
    const resp = () => srv.store.one('SELECT response FROM event_attendees WHERE event_id = ? AND addr = ?', ev.id, 'sam@outside.example').response;
    assert.equal(resp(), 'tentative');
    // someone else can't answer for Sam
    const spoof = await hook.post('/mail/inbound/' + SECRET, mail('eve@outside.example', 'DECLINED', 'r2'));
    assert.equal(spoof.body.rsvp, undefined);
    assert.equal(resp(), 'tentative');
  });

  await t.test('a change goes to every outside guest with a newer SEQUENCE', async () => {
    transport.sent.length = 0;
    const r = await owner.patch('/api/events/' + ev.id, { start_at: start + HOUR, end_at: start + 2 * HOUR });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.invites.sent.sort(), ['pat@outside.example', 'sam@outside.example']);
    assert.equal(transport.sent[0].subject, 'Updated invitation: Kickoff');
    assert.equal(INV.icsLines(transport.sent[0].icalEvent.content).find((l) => l.name === 'SEQUENCE').value, '1');
    // only the color changes: nobody is emailed
    transport.sent.length = 0;
    const quiet = await owner.patch('/api/events/' + ev.id, { color: '#ff0000' });
    assert.deepEqual(quiet.body.invites.sent, []);
    assert.equal(transport.sent.length, 0);
    // the organizer can choose not to email
    await owner.patch('/api/events/' + ev.id, { title: 'Kickoff call', notify: false });
    assert.equal(transport.sent.length, 0);
  });

  await t.test('taking a guest off cancels for them and gives the others a new link', async () => {
    transport.sent.length = 0;
    const before = (await owner.get(`/api/events?from=${start}&to=${start + 3 * HOUR}`)).body.events[0].call_path;
    const r = await owner.patch('/api/events/' + ev.id, { attendees: 'pat@outside.example, max@test.example' });
    assert.equal(r.status, 200);
    const cancel = transport.sent.find((m) => m.to === 'sam@outside.example');
    assert.equal(cancel.icalEvent.method, 'CANCEL');
    assert.equal(cancel.subject, 'Cancelled: Kickoff call');
    const update = transport.sent.find((m) => m.to === 'pat@outside.example');
    assert.equal(update.icalEvent.method, 'REQUEST');
    assert.notEqual(r.body.event.call_path, before);
    assert.equal((await srv.client().get('/api/guest/call/' + before.split('/').pop())).status, 404, 'the old link stops');
    assert.ok(+INV.icsLines(cancel.icalEvent.content).find((l) => l.name === 'SEQUENCE').value >= 2);
  });

  await t.test('cancelling the event tells outside guests and closes its call', async () => {
    transport.sent.length = 0;
    const room = ev.call_channel;
    const r = await owner.delete('/api/events/' + ev.id);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.invites.sent, ['pat@outside.example']);
    assert.equal(transport.sent[0].icalEvent.method, 'CANCEL');
    assert.equal(srv.store.one('SELECT archived FROM channels WHERE id = ?', room).archived, 1);
  });
});

test('Cadence: without outside mail, the event saves and says guests were not emailed', async (t) => {
  const srv = await startServer({});
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const start = Date.now() + 24 * HOUR;
  const r = await owner.post('/api/events', { title: 'Lunch', start_at: start, end_at: start + HOUR, attendees: 'pat@outside.example' });
  assert.equal(r.status, 201);
  assert.match(r.body.invites.skipped, /Outside email isn't set up/);
  // a video call with no outside guests still gets its own channel, so Join works
  const v = await owner.post('/api/events', { title: 'Standup', start_at: start, end_at: start + HOUR, huddle: true });
  assert.ok(v.body.event.call_channel);
  assert.equal(v.body.event.call_path, null);
});
