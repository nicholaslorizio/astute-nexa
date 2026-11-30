'use strict';
// AI agent accounts: each AI assistant connection is its own account, linked to its person, and profile photos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startServer, setupOwner, addUser } = require('./helpers');

const mcp = (srv, key) => async (name, args = {}) => {
  const r = await fetch(srv.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  if (r.status !== 200) return { status: r.status };
  const b = await r.json();
  return { status: 200, text: b.result.content[0].text, isError: b.result.isError };
};
// the smallest real pictures of each kind the browser may send
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');
const dataUrl = (buf, type = 'image/png') => `data:${type};base64,${buf.toString('base64')}`;

test('AI agent accounts', async (t) => {
  const srv = await startServer({ requirePlan: true });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const maxId = (await member.get('/api/state')).body.user.id;
  let key, agent;

  await t.test('a connection is an agent account named for its app and person', async () => {
    const r = await member.post('/api/claude/keys', { name: 'Claude Code' });
    assert.equal(r.status, 201);
    key = r.body.key; agent = r.body.agent;
    assert.equal(agent.name, 'Claude Code for Max');
    assert.equal(agent.user_id, maxId);
    const list = (await owner.get('/api/agents')).body.agents;
    assert.deepEqual(list.map((a) => [a.name, a.user_name, a.status, a.can_manage]), [['Claude Code for Max', 'Max Member', 'active', true]]);
    assert.equal((await member.get('/api/agents')).body.agents[0].can_manage, true, 'its person manages it');
  });

  await t.test('its work is marked as the agent\'s and logged as the agent', async () => {
    const run = mcp(srv, key);
    const made = await run('create_file', { kind: 'doc', title: 'Agent notes', content: 'Hello' });
    const id = made.text.match(/id (f_[\w-]+)/)[1];
    assert.equal((await member.get('/api/files/' + id)).body.file.made_by_agent, 'Claude Code for Max');
    await run('add_comment', { file_id: id, body: 'Done' });
    const c = (await member.get(`/api/files/${id}/review`)).body.comments[0];
    assert.equal(c.agent.name, 'Claude Code for Max');
    const ev = (await owner.get('/api/audit')).body.events.find((e) => e.action === 'claude.create_file');
    assert.equal(ev.agent_name, 'Claude Code for Max');
    assert.equal(ev.user_name, 'Max Member');
  });

  await t.test('access is never wider than the person\'s', async () => {
    const ownerDoc = (await owner.post('/api/files', { kind: 'doc', title: 'Private', content: { html: '<p>secret</p>' } })).body.file.id;
    assert.equal((await mcp(srv, key)('read_file', { file_id: ownerDoc })).isError, true);
  });

  await t.test('an admin pauses it without touching the person, and only an admin turns it back on', async () => {
    const p = await owner.patch('/api/agents/' + agent.id, { status: 'paused' });
    assert.equal(p.status, 200);
    assert.equal(p.body.agent.paused_by_admin, true);
    assert.equal((await mcp(srv, key)('list_files')).status, 401, 'a paused agent stops');
    assert.equal((await member.get('/api/files?view=mine')).status, 200, 'its person keeps working');
    assert.equal((await member.patch('/api/agents/' + agent.id, { status: 'active' })).status, 403);
    assert.equal((await owner.patch('/api/agents/' + agent.id, { status: 'active' })).status, 200);
    assert.equal((await mcp(srv, key)('list_files')).status, 200);
    // a person may pause their own and turn it back on
    assert.equal((await member.patch('/api/agents/' + agent.id, { status: 'paused' })).status, 200);
    assert.equal((await member.patch('/api/agents/' + agent.id, { status: 'active' })).status, 200);
  });

  await t.test('other members can\'t manage someone else\'s agent', async () => {
    const other = await addUser(srv, owner, 'nia@test.example', 'member', 'Nia Member');
    assert.equal((await other.patch('/api/agents/' + agent.id, { status: 'paused' })).status, 404);
    assert.equal((await other.delete('/api/agents/' + agent.id)).status, 404);
    const seen = (await other.get('/api/agents')).body.agents;
    assert.equal(seen[0].can_manage, false);
  });

  await t.test('when the person is turned off, so is the agent', async () => {
    assert.equal((await owner.patch('/api/users/' + maxId, { status: 'disabled' })).status, 200);
    assert.equal((await mcp(srv, key)('list_files')).status, 401);
    assert.equal((await owner.patch('/api/users/' + maxId, { status: 'active' })).status, 200);
    assert.equal((await mcp(srv, key)('list_files')).status, 200);
    assert.equal((await member.post('/api/login', { email: 'max@test.example', password: 'correct horse battery 9' })).status, 200);
  });

  await t.test('an agent has an optional photo, set by its person or an admin', async () => {
    const r = await member.put(`/api/agents/${agent.id}/photo`, { photo: dataUrl(PNG) });
    assert.equal(r.status, 200);
    assert.ok(r.body.agent.photo_v);
    const img = await member.get('/api/photos/a/' + agent.id);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.deepEqual(img.buf, PNG);
    assert.equal((await owner.delete(`/api/agents/${agent.id}/photo`)).status, 200);
    assert.equal((await member.get('/api/photos/a/' + agent.id)).status, 404);
  });

  await t.test('removing the person removes their agents', async () => {
    const r2 = await member.post('/api/claude/keys', { name: 'Cursor' });
    assert.equal(r2.body.agent.name, 'Cursor for Max');
    assert.equal((await owner.delete('/api/users/' + maxId)).status, 200);
    assert.equal((await mcp(srv, key)('list_files')).status, 401);
    assert.equal((await owner.get('/api/agents')).body.agents.length, 0);
  });
});

test('profile photos for people', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const me = (await member.get('/api/state')).body.user;
  assert.equal(me.photo_v, null, 'no photo until one is set');

  const set = await member.put('/api/me/photo', { photo: dataUrl(PNG) });
  assert.equal(set.status, 200);
  assert.ok(set.body.user.photo_v);
  assert.ok((await owner.get('/api/users')).body.users.find((u) => u.id === me.id).photo_v, 'others see it');
  const img = await owner.get('/api/photos/u/' + me.id);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await srv.client().get('/api/photos/u/' + me.id)).status, 401, 'signed-in people only');

  // only real PNG, JPEG or WebP pictures, and not too big
  assert.equal((await member.put('/api/me/photo', { photo: 'data:image/svg+xml;base64,' + Buffer.from('<svg onload="x()"/>').toString('base64') })).status, 400);
  assert.equal((await member.put('/api/me/photo', { photo: dataUrl(Buffer.from('<script>alert(1)</script>')) })).status, 400, 'the bytes must be a picture');
  assert.equal((await member.put('/api/me/photo', { photo: dataUrl(Buffer.concat([PNG, Buffer.alloc(600 * 1024)])) })).status, 400);

  assert.equal((await member.delete('/api/me/photo')).status, 200);
  assert.equal((await owner.get('/api/photos/u/' + me.id)).status, 404);
});

test('existing connections become agent accounts, one per app per person and one per key', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-agents-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'nexa.db');
  let srv = await startServer({ dbPath });
  const owner = await setupOwner(srv);
  const uid = (await owner.get('/api/state')).body.user.id;
  srv.close();
  // connections as they were kept before agent accounts: two sign-ins from ChatGPT, one key
  const db = new DatabaseSync(dbPath);
  db.exec('DELETE FROM agents');
  const ins = db.prepare('INSERT INTO ai_tokens (id, user_id, kind, name, token_hash, refresh_hash, expires_at, refresh_expires_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)');
  const later = Date.now() + 86400000;
  ins.run('ak_1', uid, 'oauth', 'ChatGPT', 'h1', 'r1', later, later, 1);
  ins.run('ak_2', uid, 'oauth', 'ChatGPT', 'h2', 'r2', later, later, 2);
  ins.run('ak_3', uid, 'key', 'Claude Code', 'h3', null, null, null, 3);
  db.close();
  srv = await startServer({ dbPath });
  t.after(() => srv.stop());
  const c = srv.client();
  assert.equal((await c.post('/api/login', { email: 'olive@test.example', password: 'correct horse battery 9' })).status, 200);
  const names = (await c.get('/api/agents')).body.agents.map((a) => a.name).sort();
  assert.deepEqual(names, ['ChatGPT for Olive', 'Claude Code for Olive']);
});
