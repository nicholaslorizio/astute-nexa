'use strict';
// Claude in Nexa through MCP: keys and OAuth, the tools, suggested edits a person accepts, and call notes.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const WebSocket = require('ws');
const { startServer, setupOwner, addUser } = require('./helpers');
const { applyOps, toDocHtml, htmlToText } = require('../server/mcp');

function mcpClient(srv, key) {
  let n = 0;
  const raw = async (body, headers = {}) => {
    const r = await fetch(srv.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(key ? { authorization: 'Bearer ' + key } : {}), ...headers }, body: JSON.stringify(body) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* empty */ }
    return { status: r.status, body: json, headers: r.headers };
  };
  const rpc = async (method, params) => (await raw({ jsonrpc: '2.0', id: ++n, method, params })).body;
  const tool = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    if (r.error) throw new Error(r.error.message);
    return { text: r.result.content[0].text, isError: r.result.isError };
  };
  return { raw, rpc, tool };
}

function socket(srv, c) {
  const ws = new WebSocket(srv.base.replace('http', 'ws') + '/ws', { headers: { cookie: c.cookie, origin: srv.base } });
  const inbox = [], waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) waiters.splice(i, 1)[0].resolve(m); else inbox.push(m);
  });
  ws.next = (pred, ms = 3000) => {
    const i = inbox.findIndex(pred);
    if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
    return new Promise((resolve, reject) => { waiters.push({ pred, resolve }); setTimeout(() => reject(new Error('timed out waiting for message')), ms); });
  };
  ws.opened = new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
  ws.json = (m) => ws.send(JSON.stringify(m));
  return ws;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('suggested edit operations', () => {
  const doc = applyOps('doc', { html: '<p>Hello world</p><p>Bye</p>' }, [{ op: 'replace', find: 'world', text: 'team' }, { op: 'append', text: '## Next\n- one' }]);
  assert.equal(doc.content.html, '<p>Hello team</p><p>Bye</p><h2>Next</h2><ul><li>one</li></ul>');
  assert.equal(doc.preview[0].before, 'world');
  assert.throws(() => applyOps('doc', { html: '<p>a a</p>' }, [{ op: 'replace', find: 'a', text: 'b' }]), /appears 2 times/);
  assert.throws(() => applyOps('doc', { html: '<p>a</p>' }, [{ op: 'replace', find: 'zzz', text: 'b' }]), /Could not find/);
  assert.equal(applyOps('doc', { html: '<p>x</p>' }, [{ op: 'replace', find: 'x', text: 'R & D' }]).content.html, '<p>R &amp; D</p>', 'plain text is escaped');
  const sheet = applyOps('sheet', { sheets: [{ name: 'Data', cells: { A1: '1' } }] }, [{ op: 'set', cell: 'b2', value: '=A1*2' }, { op: 'clear', cell: 'A1' }]);
  assert.deepEqual(sheet.content.sheets[0].cells, { B2: '=A1*2' });
  assert.throws(() => applyOps('sheet', { sheets: [] }, [{ op: 'set', cell: 'nope', value: 1 }]), /cell address/);
  const deck = applyOps('deck', { slides: [{ id: 's1', elements: [{ id: 'e1', type: 'text', text: 'Old' }] }] }, [{ op: 'set_text', slide: 1, element_id: 'e1', text: 'New' }, { op: 'add_slide', title: 'Two', body: ['a', 'b'] }]);
  assert.equal(deck.content.slides[0].elements[0].text, 'New');
  assert.equal(deck.content.slides.length, 2);
  assert.match(deck.content.slides[1].elements[1].text, /• a\n• b/);
  assert.throws(() => applyOps('deck', { slides: [] }, [{ op: 'delete_slide', slide: 4 }]), /no slide 4/);
  // AI assistants can change the look and layout of slides, not only their words
  const base = () => ({ theme: 'aurora', slides: [{ id: 's1', elements: [
    { id: 'e1', type: 'text', x: 80, y: 80, w: 400, h: 100, text: 'Hi', style: { size: 40 } },
    { id: 'e2', type: 'shape', x: 0, y: 0, w: 100, h: 100, style: { shape: 'round', fill: '#112233' } },
    { id: 'e3', type: 'chart', x: 500, y: 100, w: 400, h: 280, chart: { kind: 'bar', labels: ['Q1', 'Q2'], values: [3, 5] } },
  ] }] });
  const look = applyOps('deck', base(), [
    { op: 'set_element', slide: 1, element_id: 'e2', x: 20, w: 300, style: { shape: 'hexagon', fill: '#7C5CFF', fill2: '#22D3EE', angle: 90, shadow: true } },
    { op: 'set_element', slide: 1, element_id: 'e3', chart: { kind: 'donut', values: [4, 6] }, animation: 'rise' },
    { op: 'set_element', slide: 1, element_id: 'e1', style: { size: null, bold: true, color: '#FFFFFF' } },
    { op: 'add_element', slide: 1, type: 'icon', icon: 'star', x: 860, y: 20, w: 60, h: 60, style: { color: '#FFC145' } },
    { op: 'arrange', slide: 1, element_id: 'e2', to: 'back' },
    { op: 'set_slide', slide: 1, background: 'linear-gradient(135deg, #0B1020, #3D5AFE)', transition: 'zoom' },
    { op: 'set_theme', theme: 'ember' },
    { op: 'add_slide', title: 'Numbers', background: '#FFFFFF', elements: [{ type: 'chart', chart: { kind: 'pie', labels: ['A', 'B'], values: [1, 2] } }, { type: 'shape', text: 'Go', style: { shape: 'arrow', fill: '#FF6B35' } }] },
    { op: 'delete_element', slide: 1, element_id: 'e1' },
  ]);
  const [one, two] = look.content.slides;
  assert.equal(look.content.theme, 'ember');
  assert.deepEqual(one.elements.map((e) => e.id).slice(0, 2), ['e2', 'e3'], 'the shape went to the back and the text box is gone');
  assert.deepEqual(one.elements[0].style, { shape: 'hexagon', fill: '#7C5CFF', fill2: '#22D3EE', angle: 90, shadow: true });
  assert.equal(one.elements[0].x, 20); assert.equal(one.elements[0].w, 300); assert.equal(one.elements[0].h, 100, 'unchanged values stay');
  assert.deepEqual(one.elements[1].chart, { kind: 'donut', labels: ['Q1', 'Q2'], values: [4, 6] });
  assert.equal(one.elements[1].anim, 'rise');
  assert.equal(one.elements[2].type, 'icon'); assert.equal(one.elements[2].name, 'star');
  assert.equal(one.bg, 'linear-gradient(135deg, #0B1020, #3D5AFE)'); assert.equal(one.transition, 'zoom');
  assert.equal(two.bg, '#FFFFFF');
  assert.deepEqual(two.elements.map((e) => e.type), ['text', 'chart', 'shape']);
  assert.ok(look.preview.some((p) => /hexagon/.test(p.after)), 'the person sees what changes in Review');
  const bold = applyOps('deck', base(), [{ op: 'set_element', slide: 1, element_id: 'e1', style: { size: null, bold: true } }]).content.slides[0].elements[0];
  assert.deepEqual(bold.style, { bold: true }, 'a style set to null is cleared');
  // anything that could load outside content or break the slide is refused by name
  for (const [op, why] of [
    [{ op: 'set_element', slide: 1, element_id: 'e2', style: { fill: 'url(https://x.example/a.png)' } }, /hex color/],
    [{ op: 'set_element', slide: 1, element_id: 'e2', style: { backgroundImage: 'x' } }, /isn't a style/],
    [{ op: 'set_element', slide: 1, element_id: 'e2', style: { shape: 'blob' } }, /shape must be one of/],
    [{ op: 'set_slide', slide: 1, background: 'red; position: fixed' }, /hex color/],
    [{ op: 'add_element', slide: 1, type: 'image' }, /type must be one of/],
    [{ op: 'add_element', slide: 1, type: 'icon', icon: 'not-an-icon' }, /isn't an icon/],
    [{ op: 'add_element', slide: 1, type: 'chart' }, /needs chart data/],
    [{ op: 'set_element', slide: 1, element_id: 'e3', chart: { values: ['lots'] } }, /must be numbers/],
    [{ op: 'set_element', slide: 1, element_id: 'e2', x: 'left' }, /x must be a number/],
    [{ op: 'set_element', slide: 1, element_id: 'nope', x: 1 }, /no element "nope"/],
    [{ op: 'set_element', slide: 1, element_id: 'e2', type: 'chart' }, /can't change type/],
    [{ op: 'set_theme', theme: 'neon' }, /theme must be one of/],
    [{ op: 'set_slide', slide: 1, transition: 'spin' }, /transition must be one of/],
    [{ op: 'arrange', slide: 1, element_id: 'e2', to: 'middle' }, /to must be one of/],
    [{ op: 'explode', slide: 1 }, /not "explode"/],
  ]) assert.throws(() => applyOps('deck', base(), [op]), why, JSON.stringify(op));
  assert.equal(applyOps('deck', base(), [{ op: 'set_element', slide: 1, element_id: 'e2', x: 99999 }]).content.slides[0].elements[1].x, 1920, 'positions stay near the slide');
  const moved = applyOps('deck', { slides: [{ id: 'a', elements: [] }, { id: 'b', elements: [] }, { id: 'c', elements: [] }] }, [{ op: 'move_slide', slide: 3, to: 1 }]);
  assert.deepEqual(moved.content.slides.map((s) => s.id), ['c', 'a', 'b']);
  assert.equal(htmlToText(toDocHtml('# Title\nSome **bold** text\n\n1. first\n2. second')), '# Title\nSome bold text\n\n- first\n- second');
});

test('Claude through MCP', async (t) => {
  const srv = await startServer({ requirePlan: true });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const guest = await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
  let key, mcp, docId;

  await t.test('people make a Claude key; guests may not by default', async () => {
    const info = await owner.get('/api/claude');
    assert.equal(info.body.on, true);
    assert.equal(info.body.allowed, true);
    assert.equal(info.body.url, srv.base + '/mcp');
    const k = await owner.post('/api/claude/keys', { name: 'Claude Code' });
    assert.equal(k.status, 201);
    assert.match(k.body.key, /^nxk_/);
    key = k.body.key;
    assert.equal((await guest.post('/api/claude/keys', {})).status, 403);
    assert.equal((await owner.get('/api/claude')).body.connections.length, 1);
    mcp = mcpClient(srv, key);
  });

  await t.test('without a key, Claude is told how to connect', async () => {
    const r = await mcpClient(srv, null).raw({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate'), /resource_metadata=".*\/\.well-known\/oauth-protected-resource"/);
    assert.equal((await mcpClient(srv, 'nxk_wrong').raw({ jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
    const meta = await (await fetch(srv.base + '/.well-known/oauth-protected-resource')).json();
    assert.equal(meta.resource, srv.base + '/mcp');
    const as = await (await fetch(srv.base + '/.well-known/oauth-authorization-server')).json();
    assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  });

  await t.test('handshake and tool list', async () => {
    const init = await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.equal(init.result.serverInfo.name, 'astute-nexa');
    assert.match(init.result.instructions, /Olive Owner/);
    assert.equal((await mcp.raw({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    const names = (await mcp.rpc('tools/list')).result.tools.map((x) => x.name);
    for (const n of ['list_files', 'read_file', 'create_file', 'suggest_edit', 'add_comment', 'draft_mail', 'list_events', 'read_call_notes', 'save_call_notes']) assert.ok(names.includes(n), n);
    assert.ok(!names.some((n) => /send|delete|share/.test(n)), 'nothing that sends, deletes or shares');
    assert.equal((await mcp.rpc('nope/nope')).error.code, -32601);
  });

  await t.test('makes and reads a document, a sheet and a deck', async () => {
    const d = await mcp.tool('create_file', { kind: 'doc', title: 'Plan', content: '# Plan\nShip **Nexa** on Friday.' });
    docId = d.text.match(/id (f_[\w-]+)/)[1];
    const read = await mcp.tool('read_file', { file_id: docId });
    assert.match(read.text, /# Plan/);
    assert.match(read.text, /Ship Nexa on Friday/);
    const s = await mcp.tool('create_file', { kind: 'sheet', title: 'Budget', rows: [['Item', 'Cost'], ['Laptops', 1200], ['Desks', 300], ['Total', '=SUM(B2:B3)']] });
    const sheetId = s.text.match(/id (f_[\w-]+)/)[1];
    assert.match((await mcp.tool('read_file', { file_id: sheetId })).text, /B4: =SUM\(B2:B3\) {2}→ 1500/);
    const k = await mcp.tool('create_file', { kind: 'deck', title: 'Pitch', slides: [{ title: 'Astute Nexa', body: ['Free', 'Yours'], notes: 'Smile' }] });
    const deck = await owner.get('/api/files/' + k.text.match(/id (f_[\w-]+)/)[1]);
    assert.equal(deck.body.content.slides[0].notes, 'Smile');
    // an assistant can lay out a designed deck from the start, and read every part of it back
    const designed = await mcp.tool('create_file', { kind: 'deck', title: 'Designed', theme: 'glacier', slides: [{ background: 'linear-gradient(135deg, #0EA5C6, #10B981)', transition: 'fade', elements: [
      { type: 'text', x: 60, y: 60, w: 600, h: 90, text: 'Growth', style: { size: 54, bold: true }, animation: 'rise' },
      { type: 'chart', x: 520, y: 160, w: 380, h: 300, chart: { kind: 'line', labels: ['Jan', 'Feb', 'Mar'], values: [2, 4, 9] } },
      { type: 'icon', icon: 'sparkle', x: 60, y: 200, w: 80, h: 80 },
      { type: 'shape', x: 0, y: 500, w: 960, h: 40, style: { shape: 'rect', fill: '#0C2733' } },
    ] }] });
    const designedId = designed.text.match(/id (f_[\w-]+)/)[1];
    const saved = (await owner.get('/api/files/' + designedId)).body.content;
    assert.equal(saved.theme, 'glacier');
    assert.equal(saved.slides[0].bg, 'linear-gradient(135deg, #0EA5C6, #10B981)', 'a gradient background survives saving');
    assert.deepEqual(saved.slides[0].elements.map((e) => e.type), ['text', 'chart', 'icon', 'shape']);
    assert.equal(saved.slides[0].elements[0].anim, 'rise');
    assert.deepEqual(saved.slides[0].elements[1].chart.values, [2, 4, 9]);
    assert.equal(saved.slides[0].elements[2].name, 'sparkle');
    const shown = (await mcp.tool('read_file', { file_id: designedId })).text;
    assert.match(shown, /Theme glacier/);
    assert.match(shown, /line chart Jan=2, Feb=4, Mar=9/);
    assert.match(shown, /icon sparkle/);
    assert.match(shown, /shape rect; at 0,500 size 960x40; style fill #0C2733/);
    assert.match(shown, /animation rise/);
    assert.equal((await mcp.tool('create_file', { kind: 'deck', title: 'Bad', slides: [{ elements: [{ type: 'shape', style: { fill: 'javascript:1' } }] }] })).isError, true);
    // a suggested design change waits for a person, and accepting it keeps the chart, icon and look
    const sg = await mcp.tool('suggest_edit', { file_id: designedId, summary: 'Make the chart a bar chart', changes: [{ op: 'set_element', slide: 1, element_id: saved.slides[0].elements[1].id, chart: { kind: 'bar' } }, { op: 'add_element', slide: 1, type: 'icon', icon: 'chart', x: 880, y: 20, w: 48, h: 48 }] });
    assert.match(sg.text, /Nothing changed yet/);
    const sid = (await owner.get('/api/files/' + designedId + '/review')).body.suggestions[0].id;
    assert.equal((await owner.post('/api/files/' + designedId + '/suggestions/' + sid + '/accept', {})).status, 200);
    const after = (await owner.get('/api/files/' + designedId)).body.content.slides[0];
    assert.equal(after.elements[1].chart.kind, 'bar');
    assert.deepEqual(after.elements.map((e) => e.type), ['text', 'chart', 'icon', 'shape', 'icon']);
    assert.equal(after.elements[4].name, 'chart');
    assert.match((await mcp.tool('list_files', { view: 'mine' })).text, /Plan .*Budget|Budget .*Plan/s);
    assert.match((await mcp.tool('search', { query: 'friday' })).text, /Plan/);
  });

  await t.test('an edit waits for a person, who accepts it', async () => {
    const s = await mcp.tool('suggest_edit', { file_id: docId, summary: 'Move the date', changes: [{ op: 'replace', find: 'Friday', text: 'Monday' }] });
    assert.match(s.text, /Nothing changed yet/);
    assert.match((await owner.get('/api/files/' + docId)).body.content.html, /Friday/, 'the file is unchanged until accepted');
    const bad = await mcp.tool('suggest_edit', { file_id: docId, summary: 'x', changes: [{ op: 'replace', find: 'Tuesday', text: 'y' }] });
    assert.equal(bad.isError, true);
    const rv = await owner.get(`/api/files/${docId}/review`);
    assert.equal(rv.body.suggestions.length, 1);
    assert.equal(rv.body.suggestions[0].via, 'Claude Code for Olive');
    assert.equal(rv.body.suggestions[0].agent.name, 'Claude Code for Olive', 'the suggestion is the agent\'s');
    assert.deepEqual(rv.body.suggestions[0].changes[0], { what: 'Replace', before: 'Friday', after: 'Monday' });
    const ok = await owner.post(`/api/files/${docId}/suggestions/${rv.body.suggestions[0].id}/accept`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.match((await owner.get('/api/files/' + docId)).body.content.html, /Monday/);
    assert.equal((await owner.get(`/api/files/${docId}/review`)).body.suggestions.length, 0);
    assert.match((await mcp.tool('list_suggestions', { file_id: docId })).text, /accepted: Move the date/);
    const log = (await owner.get('/api/audit')).body.events.map((e) => e.action);
    assert.ok(log.includes('claude.suggest_edit') && log.includes('file.suggestion_accepted'));
  });

  await t.test('a suggestion that no longer fits is refused, and rejecting works', async () => {
    await mcp.tool('suggest_edit', { file_id: docId, summary: 'Again', changes: [{ op: 'replace', find: 'Monday', text: 'Sunday' }] });
    const cur = (await owner.get('/api/files/' + docId)).body;
    await owner.put('/api/files/' + docId, { content: { html: cur.content.html.replace('Monday', 'Thursday') }, baseVersion: cur.file.version });
    const sid = (await owner.get(`/api/files/${docId}/review`)).body.suggestions[0].id;
    assert.equal((await owner.post(`/api/files/${docId}/suggestions/${sid}/accept`, {})).status, 409);
    assert.equal((await owner.post(`/api/files/${docId}/suggestions/${sid}/reject`, {})).status, 200);
  });

  await t.test('Claude acts only as the person: no access to others\' private files', async () => {
    const mk = await member.post('/api/claude/keys', {});
    const m = mcpClient(srv, mk.body.key);
    const r = await m.tool('read_file', { file_id: docId });
    assert.equal(r.isError, true);
    assert.match(r.text, /not found/i);
    await owner.put(`/api/files/${docId}/shares`, { shares: [{ user_id: (await member.get('/api/state')).body.user.id, perm: 'view' }] });
    assert.equal((await m.tool('read_file', { file_id: docId })).isError, false);
    const s = await m.tool('suggest_edit', { file_id: docId, summary: 'x', changes: [{ op: 'append', text: 'y' }] });
    assert.match(s.text, /can only view/);
    assert.equal((await m.tool('add_comment', { file_id: docId, body: 'Looks good', quote: 'Plan' })).isError, false);
    const c = (await owner.get(`/api/files/${docId}/review`)).body.comments;
    assert.equal(c[0].by, 'Max Member');
    assert.equal(c[0].via, 'MCP app for Max', 'a key with no name works as an MCP app agent');
    assert.equal(c[0].agent.name, 'MCP app for Max');
  });

  await t.test('mail is only saved as a draft', async () => {
    const r = await mcp.tool('draft_mail', { to: ['max@test.example'], subject: 'Hello', body: 'Hi Max,\n\nSee you Monday.' });
    assert.match(r.text, /has not been sent/);
    const drafts = (await owner.get('/api/mail?folder=drafts')).body.threads;
    assert.equal(drafts[0].subject, 'Hello');
    assert.equal((await member.get('/api/mail?folder=inbox')).body.threads.filter((x) => x.subject === 'Hello').length, 0);
    assert.match((await mcp.tool('list_mail', { folder: 'drafts' })).text, /Hello/);
  });

  await t.test('owners turn Claude off, and roles can be switched off', async () => {
    assert.equal((await member.patch('/api/admin/claude', { on: false })).status, 403);
    const ad = await owner.get('/api/admin/claude');
    assert.equal(ad.body.on, true);
    assert.ok(ad.body.people >= 2);
    assert.equal((await owner.patch('/api/admin/claude', { on: false })).status, 200);
    assert.equal((await mcp.raw({ jsonrpc: '2.0', id: 9, method: 'ping' })).status, 403);
    await owner.patch('/api/admin/claude', { on: true });
    assert.equal((await mcp.raw({ jsonrpc: '2.0', id: 9, method: 'ping' })).status, 200);
    await owner.patch('/api/admin/permissions', { matrix: { claude: { member: false } } });
    const mk = (await owner.get('/api/claude')).body; // owner is still allowed
    assert.equal(mk.allowed, true);
    assert.equal((await member.post('/api/claude/keys', {})).status, 403);
    await owner.patch('/api/admin/permissions', { matrix: { claude: { member: true } } });
    assert.equal((await owner.patch('/api/admin/claude', { disconnect_all: true })).status, 200);
    assert.equal((await mcp.raw({ jsonrpc: '2.0', id: 9, method: 'ping' })).status, 401);
  });

  await t.test('OAuth: claude.ai connects with a sign-in and an Allow button', async () => {
    const reg = await (await fetch(srv.base + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) })).json();
    assert.match(reg.client_id, /^nxc_/);
    const bad = await fetch(srv.base + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }) });
    assert.equal(bad.status, 400);
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: challenge, code_challenge_method: 'S256', state: 'st8' });
    const signedOut = await srv.client().get('/oauth/authorize?' + q);
    assert.match(signedOut.buf.toString(), /Sign in to Test Co/);
    const page = await owner.get('/oauth/authorize?' + q);
    const html = page.buf.toString();
    assert.match(html, /Let Claude work in Test Co\?/);
    assert.match(html, /can't send mail/);
    const nonce = html.match(/name="nonce" value="([^"]+)"/)[1];
    // someone else can't use the owner's consent
    const steal = await member.req('POST', '/oauth/authorize', `nonce=${nonce}&decision=allow`, { 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(steal.status, 400);
    const page2 = await owner.get('/oauth/authorize?' + q);
    const nonce2 = page2.buf.toString().match(/name="nonce" value="([^"]+)"/)[1];
    const allow = await owner.req('POST', '/oauth/authorize', `nonce=${nonce2}&decision=allow`, { 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(allow.status, 302);
    const back = new URL(allow.headers.get('location'));
    assert.equal(back.origin + back.pathname, 'https://claude.ai/api/mcp/auth_callback');
    assert.equal(back.searchParams.get('state'), 'st8');
    const code = back.searchParams.get('code');
    const tok = async (body) => fetch(srv.base + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
    assert.equal((await tok({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: 'wrong'.repeat(10) })).status, 400);
    // a code works once, even after a wrong try
    const page3 = await owner.get('/oauth/authorize?' + q);
    const nonce3 = page3.buf.toString().match(/name="nonce" value="([^"]+)"/)[1];
    const code2 = new URL((await owner.req('POST', '/oauth/authorize', `nonce=${nonce3}&decision=allow`, { 'content-type': 'application/x-www-form-urlencoded' })).headers.get('location')).searchParams.get('code');
    const t1 = await (await tok({ grant_type: 'authorization_code', code: code2, client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier })).json();
    assert.match(t1.access_token, /^nxa_/);
    assert.equal((await tok({ grant_type: 'authorization_code', code: code2, client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier })).status, 400);
    const viaOauth = mcpClient(srv, t1.access_token);
    assert.equal((await viaOauth.rpc('ping')).result !== undefined, true);
    const t2 = await (await tok({ grant_type: 'refresh_token', refresh_token: t1.refresh_token })).json();
    assert.match(t2.access_token, /^nxa_/);
    assert.equal((await tok({ grant_type: 'refresh_token', refresh_token: t1.refresh_token })).status, 400, 'refresh tokens work once');
    const conns = (await owner.get('/api/claude')).body.connections;
    assert.equal(conns.filter((c) => c.kind === 'oauth').length, 1, 'one line per connected app');
    assert.equal((await owner.delete('/api/claude/connections/' + conns.find((c) => c.kind === 'oauth').id)).status, 200);
    assert.equal((await mcpClient(srv, t2.access_token).raw({ jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
    const deny = await owner.get('/oauth/authorize?' + q);
    const n4 = deny.buf.toString().match(/name="nonce" value="([^"]+)"/)[1];
    const d = await owner.req('POST', '/oauth/authorize', `nonce=${n4}&decision=deny`, { 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(new URL(d.headers.get('location')).searchParams.get('error'), 'access_denied');
  });
});

test('ChatGPT and other MCP clients connect the same way', async (t) => {
  const srv = await startServer({ requirePlan: true });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const CB = 'https://chatgpt.com/connector_platform_oauth_redirect';
  const resource = srv.base + '/mcp';
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  let token;

  await t.test('discovery says what ChatGPT checks for', async () => {
    const prm = await (await fetch(srv.base + '/.well-known/oauth-protected-resource')).json();
    const as = await (await fetch(srv.base + '/.well-known/oauth-authorization-server')).json();
    assert.equal(prm.authorization_servers[0], as.issuer, 'issuer matches exactly');
    assert.ok(as.code_challenge_methods_supported.includes('S256'));
    assert.equal(as.authorization_response_iss_parameter_supported, true);
    assert.ok(as.registration_endpoint);
  });

  await t.test('sign-in with dynamic registration, resource and iss', async () => {
    const reg = await (await fetch(srv.base + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: [CB], token_endpoint_auth_method: 'client_secret_post' }) })).json();
    assert.equal(reg.token_endpoint_auth_method, 'none', 'Nexa makes it a public client with PKCE');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const params = { response_type: 'code', client_id: reg.client_id, redirect_uri: CB, code_challenge: challenge, code_challenge_method: 'S256', state: 'gpt', scope: 'nexa' };
    // a token for another server is refused, back at ChatGPT with iss
    const other = await owner.get('/oauth/authorize?' + new URLSearchParams({ ...params, resource: 'https://evil.example/mcp' }));
    assert.equal(other.status, 302);
    const wrong = new URL(other.headers.get('location'));
    assert.equal(wrong.searchParams.get('error'), 'invalid_target');
    assert.equal(wrong.searchParams.get('iss'), srv.base);
    const page = await owner.get('/oauth/authorize?' + new URLSearchParams({ ...params, resource }));
    assert.match(page.buf.toString(), /Let ChatGPT work in Test Co\?/);
    const nonce = page.buf.toString().match(/name="nonce" value="([^"]+)"/)[1];
    const allow = await owner.req('POST', '/oauth/authorize', `nonce=${nonce}&decision=allow`, form);
    const back = new URL(allow.headers.get('location'));
    assert.equal(back.origin + back.pathname, CB);
    assert.equal(back.searchParams.get('iss'), srv.base, 'RFC 9207 iss on the answer');
    assert.equal(back.searchParams.get('state'), 'gpt');
    const tok = (body) => fetch(srv.base + '/oauth/token', { method: 'POST', headers: form, body: new URLSearchParams(body) });
    const code = back.searchParams.get('code');
    assert.equal((await tok({ grant_type: 'authorization_code', code, redirect_uri: CB, code_verifier: verifier, client_id: reg.client_id, resource: 'https://evil.example/mcp' })).status, 400);
    // the refused try did not use the code up
    const t1 = await (await tok({ grant_type: 'authorization_code', code, redirect_uri: CB, code_verifier: verifier, client_id: reg.client_id, resource })).json();
    assert.match(t1.access_token, /^nxa_/);
    const t2 = await (await tok({ grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: reg.client_id, resource })).json();
    token = t2.access_token;
    assert.match(token, /^nxa_/);
    const conns = (await owner.get('/api/claude')).body.connections;
    assert.deepEqual(conns.map((c) => [c.app, c.name]), [['ChatGPT', 'ChatGPT for Olive']], 'one agent account, kept across a refresh');
  });

  await t.test('tools: search and fetch for deep research, and work marked as from ChatGPT', async () => {
    const mcp = mcpClient(srv, token);
    const tools = (await mcp.rpc('tools/list')).result.tools;
    for (const x of tools) assert.equal(typeof x.annotations.readOnlyHint, 'boolean', x.name);
    assert.ok(tools.every((x) => x.annotations.destructiveHint === false), 'nothing destroys');
    assert.equal(tools.find((x) => x.name === 'fetch').annotations.readOnlyHint, true);
    const made = await mcp.tool('create_file', { kind: 'doc', title: 'Roadmap', content: 'Launch in March.' });
    const id = made.text.match(/id (f_[\w-]+)/)[1];
    const found = (await mcp.rpc('tools/call', { name: 'search', arguments: { query: 'march' } })).result;
    assert.match(found.content[0].text, /Roadmap/, 'Claude still gets the same text');
    assert.deepEqual(found.structuredContent.results[0], { id, title: 'Roadmap', url: `${srv.base}/#/write/${id}` });
    const got = (await mcp.rpc('tools/call', { name: 'fetch', arguments: { id } })).result;
    assert.equal(got.structuredContent.title, 'Roadmap');
    assert.match(got.structuredContent.text, /Launch in March/);
    assert.equal(JSON.parse(got.content[0].text).id, id);
    assert.equal((await mcp.tool('fetch', { id: 'f_nope' })).isError, true);
    await mcp.tool('suggest_edit', { file_id: id, summary: 'Move date', changes: [{ op: 'replace', find: 'March', text: 'April' }] });
    assert.equal((await owner.get(`/api/files/${id}/review`)).body.suggestions[0].via, 'ChatGPT for Olive');
    await mcp.tool('add_comment', { file_id: id, body: 'Check the date' });
    assert.equal((await owner.get(`/api/files/${id}/review`)).body.comments[0].agent.name, 'ChatGPT for Olive');
    assert.equal((await owner.get('/api/files/' + id)).body.file.made_by_agent, 'ChatGPT for Olive', 'a file the agent made is marked as its');
    // ChatGPT's own pages may call Nexa; other sites may not
    assert.equal((await mcp.raw({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://chatgpt.com' })).status, 200);
    assert.equal((await mcp.raw({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status, 403);
  });
});

test('call notes', async (t) => {
  const srv = await startServer({ requirePlan: true });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const outsider = await addUser(srv, owner, 'out@test.example', 'member', 'Otto Outsider');
  const maxId = (await max.get('/api/state')).body.user.id;
  const dm = (await owner.post('/api/dm', { user_ids: [maxId] })).body.channel;
  const open = [];
  t.after(() => open.forEach((w) => w.terminate()));
  const sock = async (c) => { const w = socket(srv, c); open.push(w); await w.opened; await w.next((m) => m.t === 'hello'); return w; };
  const a = await sock(owner), b = await sock(max);
  let notesId;

  await t.test('turning notes on tells everyone in the call', async () => {
    a.json({ t: 'call.join', channel_id: dm.id });
    const joined = await a.next((m) => m.t === 'call.joined');
    assert.equal(joined.notes, null);
    assert.equal(joined.notes_allowed, true);
    b.json({ t: 'call.join', channel_id: dm.id });
    await b.next((m) => m.t === 'call.joined');
    b.json({ t: 'call.caption', channel_id: dm.id, text: 'before notes are on' });
    a.json({ t: 'call.notes', channel_id: dm.id, on: true });
    const seen = await b.next((m) => m.t === 'call.notes');
    assert.equal(seen.notes.by, 'Olive Owner');
    notesId = seen.notes.id;
    a.json({ t: 'call.caption', channel_id: dm.id, text: 'We will ship on Friday.' });
    await wait(50);
    b.json({ t: 'call.caption', channel_id: dm.id, text: 'I will write the release notes.' });
    await max.post(`/api/channels/${dm.id}/messages`, { body: 'link to the checklist' });
    await wait(100);
    a.json({ t: 'call.notes', channel_id: dm.id, on: false });
    assert.equal((await b.next((m) => m.t === 'call.notes')).notes, null);
    a.json({ t: 'call.caption', channel_id: dm.id, text: 'after notes are off' });
    await wait(100);
  });

  await t.test('only people in the channel read them', async () => {
    const n = (await max.get('/api/calls/notes/' + notesId)).body;
    assert.deepEqual(n.transcript.map((l) => [l.name, l.text]), [['Olive Owner', 'We will ship on Friday.'], ['Max Member', 'I will write the release notes.']]);
    assert.equal(n.chat[0].body, 'link to the checklist');
    assert.equal((await outsider.get('/api/calls/notes/' + notesId)).status, 404);
    assert.equal((await outsider.get('/api/calls/notes')).body.notes.length, 0);
    assert.equal((await owner.get('/api/calls/notes')).body.notes[0].lines, 2);
  });

  await t.test('Claude reads them and saves a notes document', async () => {
    const mcp = mcpClient(srv, (await owner.post('/api/claude/keys', {})).body.key);
    assert.match((await mcp.tool('list_call_notes')).text, new RegExp(notesId));
    const txt = (await mcp.tool('read_call_notes', { notes_id: notesId })).text;
    assert.match(txt, /Olive Owner: We will ship on Friday\./);
    assert.match(txt, /Chat during the call\n.*link to the checklist/);
    const saved = await mcp.tool('save_call_notes', { notes_id: notesId, title: 'Release sync', content: '## Summary\nShip Friday.\n\n## Action items\n- Max: release notes' });
    const fid = saved.text.match(/document id (f_[\w-]+)/)[1];
    const f = (await owner.get('/api/files/' + fid)).body;
    assert.equal(f.file.title, 'Release sync');
    assert.match(f.content.html, /<h2>Action items<\/h2><ul><li>Max: release notes<\/li><\/ul>/);
    assert.equal((await owner.get('/api/calls/notes')).body.notes[0].doc_id, fid);
    const outsiderMcp = mcpClient(srv, (await outsider.post('/api/claude/keys', {})).body.key);
    assert.equal((await outsiderMcp.tool('read_call_notes', { notes_id: notesId })).isError, true);
  });

  await t.test('without Claude, the transcript saves as a plain document', async () => {
    const r = await max.post(`/api/calls/notes/${notesId}/doc`, {});
    assert.equal(r.status, 201);
    const f = (await max.get('/api/files/' + r.body.file.id)).body;
    assert.match(f.content.html, /Max Member: I will write the release notes\./);
  });

  await t.test('owners turn call notes off, which stops notes in calls', async () => {
    a.json({ t: 'call.notes', channel_id: dm.id, on: true });
    await b.next((m) => m.t === 'call.notes' && m.notes);
    assert.equal((await max.patch('/api/admin/call-notes', { on: false })).status, 403);
    assert.equal((await owner.patch('/api/admin/call-notes', { on: false })).status, 200);
    assert.equal((await b.next((m) => m.t === 'call.notes')).notes, null);
    b.json({ t: 'call.notes', channel_id: dm.id, on: true });
    assert.match((await b.next((m) => m.t === 'call.error')).error, /turned call notes off/);
  });

  await t.test('only the person who started them, or an admin, deletes them', async () => {
    assert.equal((await max.delete('/api/calls/notes/' + notesId)).status, 403);
    assert.equal((await owner.delete('/api/calls/notes/' + notesId)).status, 200);
    assert.equal((await max.get('/api/calls/notes/' + notesId)).status, 404);
  });
});
