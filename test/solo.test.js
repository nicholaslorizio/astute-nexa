'use strict';
// "Just me" at sign-up: one person, no team link, and inviting someone later makes the same workspace a team.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, PW } = require('./helpers');
const { createCloud } = require('../server/cloud');

test('Just me makes a one-person workspace that can become a team', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = srv.client();
  const r = await owner.post('/api/setup', { name: 'Sam Solo', email: 'sam@solo.example', password: PW, sampleContent: false, solo: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  let s = (await owner.get('/api/settings')).body;
  assert.equal(s.solo, true);
  assert.equal(s.join_enabled, false, 'no team link for one person');
  assert.equal(s.workspace, 'Sam Solo', 'named after the person, not a team');
  assert.equal(s.users, 1, 'one seat');
  assert.equal((await srv.client().get('/api/join/' + s.join_token)).status, 404, 'the team link does not work while it is off');

  // a guest does not make it a team; a teammate does
  assert.equal((await owner.post('/api/invites', { email: 'g@x.example', role: 'guest' })).status, 200);
  assert.equal((await owner.get('/api/settings')).body.solo, true);
  assert.equal((await owner.post('/api/invites', { email: 'm@x.example', role: 'member' })).status, 200);
  s = (await owner.get('/api/settings')).body;
  assert.equal(s.solo, false, 'inviting a teammate turns it into a team');
  assert.equal(s.workspace, 'Sam Solo', 'same workspace, nothing reset');
});

test('turning the team link on also makes it a team', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = srv.client();
  await owner.post('/api/setup', { name: 'Sam Solo', email: 'sam@solo.example', password: PW, solo: true });
  assert.equal((await owner.patch('/api/settings', { join_enabled: true })).status, 200);
  const s = (await owner.get('/api/settings')).body;
  assert.equal(s.join_enabled, true);
  assert.equal(s.solo, false);
  assert.equal((await srv.client().get('/api/join/' + s.join_token)).status, 200);
});

test('a team sign-up is unchanged', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = srv.client();
  await owner.post('/api/setup', { workspace: 'Test Co', name: 'Olive Owner', email: 'olive@test.example', password: PW });
  const s = (await owner.get('/api/settings')).body;
  assert.equal(s.solo, false);
  assert.equal(s.join_enabled, true);
  assert.equal(s.workspace, 'Test Co');
});

test('the start page offers Just me and passes it through cloud sign-up', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-solo-'));
  const c = createCloud({ dataDir, quiet: true, minFreeBytes: 0, createsPerIpPerDay: 20 });
  await new Promise((r) => c.server.listen(0, '127.0.0.1', r));
  t.after(() => { c.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + c.server.address().port;
  const page = await (await fetch(base + '/cloud/')).text();
  assert.match(page, /name="who" value="solo"/);
  assert.match(page, /Just me/);
  const js = await (await fetch(base + '/cloud/cloud.js')).text();
  assert.match(js, /solo: solo\(\)/, 'the form sends the choice');
  assert.match(js, /&solo=1/, 'Google and Apple sign-up keep the choice');
  const r = await fetch(base + '/cloud/create?name=sam-solo', { method: 'POST', headers: { origin: base, 'x-nexa-csrf': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Sam Solo', email: 'sam@solo.example', password: PW, workspace: 'Sam Solo', sampleContent: false, solo: true }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ');
  const s = await (await fetch(base + '/w/sam-solo/api/settings', { headers: { cookie } })).json();
  assert.equal(s.solo, true);
  assert.equal(s.join_enabled, false);
});
