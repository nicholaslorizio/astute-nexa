'use strict';
// Crews: groups of people with a color tag, an @handle, an always-open Huddle room and an owner's invite link;
// plus the status dots (online, busy, away), Appear offline, and the owner's switch that turns the dots off.
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startServer, setupOwner, addUser, PW } = require('./helpers');
const { handleFor, handlesIn } = require('../server/crews');

function socket(srv, c) {
  const ws = new WebSocket(srv.base.replace('http', 'ws') + '/ws', { headers: { cookie: c.cookie, origin: srv.base } });
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) waiters.splice(i, 1)[0].resolve(m); else inbox.push(m);
  });
  ws.next = (pred, ms = 3000) => {
    const i = inbox.findIndex(pred);
    if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
    return new Promise((resolve, reject) => { const w = { pred, resolve }; waiters.push(w); setTimeout(() => reject(new Error('timed out waiting for message')), ms); });
  };
  ws.none = async (pred, ms = 300) => { await new Promise((r) => setTimeout(r, ms)); return !inbox.some(pred); };
  ws.opened = new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
  return ws;
}
const me = async (c) => (await c.get('/api/state')).body.user;

test('crew handles and mentions', () => {
  assert.equal(handleFor('Night Shift'), 'night-shift');
  assert.equal(handleFor('  Café & Bar!! '), 'cafe-bar');
  assert.equal(handleFor('!!!'), '');
  assert.deepEqual(handlesIn('Hey @design and @Night-Shift, also mail me at a@design.com'), ['design', 'night-shift']);
  assert.deepEqual(handlesIn('no@mention here'), []);
});

test('crews: owners and admins make them, each one gets a room that follows the crew', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const max = await addUser(srv, owner, 'max@test.example');
  const ana = await addUser(srv, owner, 'ana@test.example', 'admin', 'Ana Admin');
  const maxU = await me(max), anaU = await me(ana);

  await t.test('only an owner or admin can make a crew', async () => {
    assert.equal((await max.post('/api/crews', { name: 'Design' })).status, 403);
    assert.equal((await owner.post('/api/crews', { name: '' })).status, 400);
    assert.equal((await owner.post('/api/crews', { name: 'Design', color: 'neon' })).status, 400);
  });

  let crew;
  await t.test('a new crew has a handle, a color and a room for its members', async () => {
    const r = await ana.post('/api/crews', { name: 'Design', color: 'teal', member_ids: [maxU.id, anaU.id] });
    assert.equal(r.status, 201);
    crew = r.body.crew;
    assert.equal(crew.handle, 'design');
    assert.equal(crew.color, 'teal');
    assert.deepEqual(crew.member_ids.sort(), [maxU.id, anaU.id].sort());
    assert.ok(crew.channel_id);
    assert.equal(crew.link, undefined, 'only an owner sees the invite link');
    const room = (await max.get('/api/channels')).body.channels.find((c) => c.id === crew.channel_id);
    assert.equal(room.crew_id, crew.id);
    assert.equal(room.name, 'crew-design');
    assert.ok(!(await owner.get('/api/channels')).body.channels.some((c) => c.id === crew.channel_id), 'people outside the crew are not in its room');
    assert.equal((await owner.post('/api/crews', { name: 'design' })).status, 409, 'handles are unique');
  });

  await t.test('everyone in the workspace sees the crews and their members', async () => {
    const r = await max.get('/api/crews');
    assert.equal(r.status, 200);
    assert.equal(r.body.crews.length, 1);
    assert.equal(r.body.can_manage, false);
    assert.ok(r.body.colors.includes('teal'));
  });

  await t.test('the room follows the crew: nobody is added, leaves or archives it by hand', async () => {
    const ownerU = await me(owner);
    assert.equal((await ana.post(`/api/channels/${crew.channel_id}/members`, { user_ids: [ownerU.id] })).status, 400);
    assert.equal((await max.post(`/api/channels/${crew.channel_id}/leave`)).status, 400);
    assert.equal((await ana.patch(`/api/channels/${crew.channel_id}`, { archived: true })).status, 400);
    const r = await ana.patch(`/api/crews/${crew.id}`, { member_ids: [anaU.id, ownerU.id], name: 'Brand Design', color: 'pink' });
    assert.equal(r.status, 200);
    assert.equal(r.body.crew.handle, 'brand-design');
    assert.ok((await owner.get('/api/channels')).body.channels.some((c) => c.id === crew.channel_id), 'a new member gets the room');
    assert.ok(!(await max.get('/api/channels')).body.channels.some((c) => c.id === crew.channel_id), 'a member who leaves the crew leaves the room');
  });

  await t.test('deleting a crew archives its room and keeps what was written', async () => {
    await owner.post(`/api/channels/${crew.channel_id}/messages`, { body: 'notes to keep' });
    assert.equal((await ana.delete(`/api/crews/${crew.id}`)).status, 200);
    assert.equal((await max.get('/api/crews')).body.crews.length, 0);
    const ch = srv.store.one('SELECT archived, crew_id FROM channels WHERE id = ?', crew.channel_id);
    assert.equal(ch.archived, 1);
    assert.equal(ch.crew_id, null);
    assert.equal(srv.store.one('SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?', crew.channel_id).n, 1);
  });

  await t.test('guests are not part of crews', async () => {
    const g = await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
    assert.equal((await g.get('/api/crews')).status, 403);
    const c = (await owner.post('/api/crews', { name: 'Ops', member_ids: [(await me(g)).id, maxU.id] })).body.crew;
    assert.deepEqual(c.member_ids, [maxU.id]);
  });
});

test('crews: the invite link', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const ana = await addUser(srv, owner, 'ana@test.example', 'admin', 'Ana Admin');
  const max = await addUser(srv, owner, 'max@test.example');
  const crew = (await owner.post('/api/crews', { name: 'Night Shift', member_ids: [] })).body.crew;

  await t.test('only the owner turns the link on, off or makes a new one', async () => {
    assert.equal((await ana.patch(`/api/crews/${crew.id}/link`, { enabled: true })).status, 403);
    assert.equal((await max.patch(`/api/crews/${crew.id}/link`, { enabled: true })).status, 403);
    assert.equal((await owner.get('/api/crews')).body.crews[0].link.enabled, false);
  });

  let token;
  await t.test('a new person who uses the link becomes a member, in the crew, and never an admin', async () => {
    token = (await owner.patch(`/api/crews/${crew.id}/link`, { enabled: true })).body.link.token;
    assert.ok(token.length >= 20);
    const anon = srv.client();
    const info = await anon.get('/api/crew-join/' + token);
    assert.equal(info.status, 200);
    assert.equal(info.body.crew.name, 'Night Shift');
    assert.equal(info.body.signed_in, false);
    const r = await anon.post('/api/crew-join/' + token, { name: 'Nia New', email: 'nia@test.example', password: PW, role: 'owner' });
    assert.equal(r.status, 201);
    const nia = await me(anon);
    assert.equal(nia.role, 'member');
    const c = (await owner.get('/api/crews')).body.crews[0];
    assert.deepEqual(c.member_ids, [nia.id]);
    assert.ok((await anon.get('/api/channels')).body.channels.some((ch) => ch.id === c.channel_id), 'and goes straight into its room');
  });

  await t.test('someone already in the workspace joins the crew with the link', async () => {
    const r = await max.post('/api/crew-join/' + token, {});
    assert.equal(r.status, 200);
    assert.equal((await owner.get('/api/crews')).body.crews[0].member_ids.length, 2);
    assert.equal((await me(max)).role, 'member');
  });

  await t.test('turning the link off or making a new one stops the old one', async () => {
    await owner.patch(`/api/crews/${crew.id}/link`, { enabled: false });
    assert.equal((await srv.client().get('/api/crew-join/' + token)).status, 404);
    const fresh = (await owner.patch(`/api/crews/${crew.id}/link`, { enabled: true, reset: true })).body.link.token;
    assert.notEqual(fresh, token);
    assert.equal((await srv.client().get('/api/crew-join/' + token)).status, 404);
    assert.equal((await srv.client().get('/api/crew-join/' + fresh)).status, 200);
    const late = srv.client();
    assert.equal((await late.post('/api/crew-join/' + token, { name: 'Late', email: 'late@test.example', password: PW })).status, 404);
    assert.equal((await late.get('/api/state')).body.user, null);
  });

  await t.test('the workspace email domain rule still applies', async () => {
    await owner.patch('/api/settings', { join_domain: 'test.example' });
    const fresh = (await owner.get('/api/crews')).body.crews[0].link.token;
    assert.equal((await srv.client().post('/api/crew-join/' + fresh, { name: 'Out', email: 'out@else.example', password: PW })).status, 400);
  });
});

test('crews: @mentions reach the crew in Huddle and Relay', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const max = await addUser(srv, owner, 'max@test.example');
  const ana = await addUser(srv, owner, 'ana@test.example', 'member', 'Ana Two');
  const maxU = await me(max), anaU = await me(ana), ownerU = await me(owner);
  await owner.post('/api/crews', { name: 'Design', member_ids: [maxU.id, anaU.id, ownerU.id] });

  const a = socket(srv, max); await a.opened;
  const b = socket(srv, ana); await b.opened;
  t.after(() => { a.close(); b.close(); });

  await t.test('a Huddle message with @design pings each crew member who can read the channel, not the writer', async () => {
    const general = (await owner.get('/api/channels')).body.channels.find((c) => c.name === 'general');
    await owner.post(`/api/channels/${general.id}/messages`, { body: 'Review time @design' });
    const m = await a.next((x) => x.t === 'mention');
    assert.equal(m.crew.handle, 'design');
    assert.equal(m.channel_id, general.id);
    assert.equal(m.from, 'Olive Owner');
    await b.next((x) => x.t === 'mention');
  });

  await t.test('a private channel only pings crew members who are in it', async () => {
    const priv = (await owner.post('/api/channels', { name: 'secret-plans', kind: 'private' })).body.channel;
    await owner.post(`/api/channels/${priv.id}/members`, { user_ids: [maxU.id] });
    await owner.post(`/api/channels/${priv.id}/messages`, { body: '@design have a look' });
    await a.next((x) => x.t === 'mention' && x.channel_id === priv.id);
    assert.ok(await b.none((x) => x.t === 'mention' && x.channel_id === priv.id));
  });

  await t.test('Relay sends mail to @design to each person in the crew, except the sender', async () => {
    const r = await owner.post('/api/mail', { to: '@design', subject: 'Crew news', body_html: '<p>Hi</p>' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await max.get('/api/mail')).body.threads[0].subject, 'Crew news');
    assert.equal((await ana.get('/api/mail')).body.threads[0].subject, 'Crew news');
    assert.equal((await owner.post('/api/mail', { to: '@nobody', subject: 'x' })).status, 400);
  });
});

test('status dots: online, busy, away, appear offline, and the owner switch', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const max = await addUser(srv, owner, 'max@test.example');
  const maxU = await me(max);

  const a = socket(srv, owner); await a.opened;
  t.after(() => a.close());
  const hello = await a.next((m) => m.t === 'hello');
  assert.equal(hello.dots_off, false);
  assert.equal(hello.choice, '');

  const b = socket(srv, max); await b.opened;
  t.after(() => b.close());
  await b.next((m) => m.t === 'hello');
  const seen = (state) => a.next((m) => m.t === 'presence' && m.user_id === maxU.id && m.state === state);

  await t.test('a person who signs in shows as online', async () => {
    await seen('online');
    assert.equal((await owner.get('/api/channels')).body.presence[maxU.id], 'online');
  });

  await t.test('an idle browser shows as away, and back to online when they return', async () => {
    b.send(JSON.stringify({ t: 'idle', idle: true }));
    await seen('away');
    b.send(JSON.stringify({ t: 'idle', idle: false }));
    await seen('online');
  });

  await t.test('a person can pick busy or away for themselves', async () => {
    assert.equal((await max.put('/api/me/presence', { choice: 'busy' })).body.state, 'busy');
    await seen('busy');
    assert.equal((await max.put('/api/me/presence', { choice: 'whatever' })).status, 400);
  });

  await t.test('appear offline hides them from everyone, though they are still signed in', async () => {
    await max.put('/api/me/presence', { choice: 'offline' });
    const m = await a.next((x) => x.t === 'presence' && x.user_id === maxU.id);
    assert.equal(m.online, false);
    assert.equal(m.state, null);
    const r = (await owner.get('/api/channels')).body;
    assert.equal(r.presence[maxU.id], undefined);
    assert.ok(!r.online.includes(maxU.id));
  });

  await t.test('nobody can set another person\'s status', async () => {
    // the only way to set a status is for yourself; an owner setting it acts on the owner's own
    await owner.put('/api/me/presence', { choice: '' });
    assert.equal((await owner.get('/api/channels')).body.presence[maxU.id], undefined);
    assert.equal(srv.store.one('SELECT presence FROM users WHERE id = ?', maxU.id).presence, 'offline');
    await max.put('/api/me/presence', { choice: '' });
    await seen('online');
  });

  await t.test('an owner can turn the dots off for the whole workspace, and only an owner', async () => {
    const ana = await addUser(srv, owner, 'ana@test.example', 'admin', 'Ana Admin');
    assert.equal((await ana.patch('/api/settings', { status_dots: false })).status, 403);
    assert.equal((await owner.patch('/api/settings', { status_dots: false })).status, 200);
    const all = await b.next((m) => m.t === 'presence.all');
    assert.equal(all.dots_off, true);
    assert.deepEqual(all.presence, {});
    const r = (await max.get('/api/channels')).body;
    assert.deepEqual(r.presence, {});
    assert.deepEqual(r.online, []);
    assert.equal((await owner.get('/api/settings')).body.status_dots, false);
    await owner.patch('/api/settings', { status_dots: true });
    const back = await b.next((m) => m.t === 'presence.all' && !m.dots_off);
    assert.equal(back.presence[maxU.id], 'online');
  });
});
