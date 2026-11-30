'use strict';
// Chat inside a call: everyone in the call, guests from a call link too, can send and see messages without leaving it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');
const CC = require('../shared/callchat');
const { startServer, setupOwner, addUser } = require('./helpers');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('the chat text is cleaned before it is sent', () => {
  assert.equal(CC.clean('  hi there \n'), 'hi there');
  assert.equal(CC.clean('a\u0000b\u0007c'), 'abc');
  assert.equal(CC.clean('line one\nline two'), 'line one\nline two', 'new lines stay');
  assert.equal(CC.clean('   '), '');
  assert.equal(CC.clean(null), '');
  assert.equal(CC.clean('x'.repeat(5000)).length, CC.MAX_LEN);
});

test('messages are kept once each, in time order, newest kept', () => {
  const list = [];
  assert.equal(CC.add(list, { id: 'b', text: 'two', at: 2 }).length, 1);
  assert.equal(CC.add(list, [{ id: 'a', text: 'one', at: 1 }, { id: 'b', text: 'two', at: 2 }]).length, 1, 'a reconnect brings the same message again');
  assert.deepEqual(list.map((m) => m.id), ['a', 'b']);
  assert.equal(CC.add(list, [null, { id: 'c' }, { text: 'no id' }]).length, 0, 'nothing malformed gets in');
  for (let i = 0; i < CC.KEEP + 5; i++) CC.add(list, { id: 'm' + i, text: String(i), at: 10 + i });
  assert.equal(list.length, CC.KEEP);
  assert.equal(list[list.length - 1].id, 'm' + (CC.KEEP + 4));
});

test('web links in a message can be opened, and nothing else becomes a link', () => {
  assert.deepEqual(CC.parts('see https://example.com/a?b=1.'), [{ text: 'see ' }, { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' }, { text: '.' }]);
  assert.deepEqual(CC.parts('(http://x.example)'), [{ text: '(' }, { text: 'http://x.example', href: 'http://x.example' }, { text: ')' }]);
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', '<a href="https://x">', 'ftp://x.example']) {
    for (const p of CC.parts(bad)) if (p.href) assert.match(p.href, /^https?:\/\/[^\s<>"']+$/, bad);
  }
  assert.deepEqual(CC.parts('plain words'), [{ text: 'plain words' }]);
});

function sock(url, headers) {
  const ws = new WebSocket(url, { headers });
  const inbox = [], waiters = [];
  ws.on('message', (d) => { const m = JSON.parse(d); const i = waiters.findIndex((w) => w.pred(m)); if (i >= 0) waiters.splice(i, 1)[0].resolve(m); else inbox.push(m); });
  ws.next = (pred, ms = 3000) => {
    const i = inbox.findIndex(pred);
    if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
    return new Promise((resolve, reject) => { waiters.push({ pred, resolve }); setTimeout(() => reject(new Error('timed out waiting for message')), ms); });
  };
  ws.none = async (pred, ms = 400) => { await new Promise((r) => setTimeout(r, ms)); return !inbox.some(pred); };
  ws.opened = new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
  ws.json = (m) => ws.send(JSON.stringify(m));
  return ws;
}

test('chat inside a call', async (t) => {
  const srv = await startServer({ callLinks: { graceMs: 80 } });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const max = await addUser(srv, owner, 'max@test.example');
  const zed = await addUser(srv, owner, 'zed@test.example', 'member', 'Zed Member');
  const ownerId = (await owner.get('/api/state')).body.user.id;
  const maxId = (await max.get('/api/state')).body.user.id;
  const zedId = (await zed.get('/api/state')).body.user.id;
  const ch = (await owner.post('/api/channels', { name: 'team-sync', member_ids: [maxId, zedId] })).body.channel;
  const other = (await owner.post('/api/channels', { name: 'elsewhere' })).body.channel;
  const token = (await owner.post(`/api/channels/${ch.id}/call-link`, {})).body.path.split('/').pop();
  const wsBase = srv.base.replace('http', 'ws');
  const open = [];
  t.after(() => open.forEach((w) => w.terminate()));
  const member = async (c) => { const w = sock(wsBase + '/ws', { cookie: c.cookie, origin: srv.base }); open.push(w); await w.opened; await w.next((m) => m.t === 'hello'); return w; };
  const guest = async (name) => { const w = sock(`${wsBase}/ws/guest?t=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`, { origin: srv.base }); open.push(w); await w.opened; const hi = await w.next((m) => m.t === 'hello'); w.id = hi.user_id; return w; };
  const join = async (w) => { w.json({ t: 'call.join', channel_id: ch.id }); return w.next((m) => m.t === 'call.joined'); };

  const a = await member(owner);
  const z = await member(zed); // in the channel, not in the call
  const j0 = await join(a);
  assert.deepEqual(j0.chat, [], 'a new call starts with no chat');
  const g = await guest('Anthony');
  await join(g);

  await t.test('a member and a guest message each other', async () => {
    a.json({ t: 'call.chat', channel_id: ch.id, text: '  Can you hear me?  ' });
    const toGuest = await g.next((m) => m.t === 'call.chat');
    assert.equal(toGuest.channel_id, ch.id);
    assert.equal(toGuest.message.text, 'Can you hear me?');
    assert.equal(toGuest.message.user_id, ownerId);
    assert.equal(toGuest.message.guest, false);
    const echo = await a.next((m) => m.t === 'call.chat');
    assert.equal(echo.message.id, toGuest.message.id, 'the sender sees their own message from the server');
    g.json({ t: 'call.chat', channel_id: ch.id, text: 'Yes! Here is the deck https://example.com/deck' });
    const fromGuest = await a.next((m) => m.t === 'call.chat');
    assert.equal(fromGuest.message.name, 'Anthony (guest)');
    assert.equal(fromGuest.message.guest, true);
    assert.equal(fromGuest.message.user_id, g.id);
    await g.next((m) => m.t === 'call.chat');
  });

  await t.test('people in the channel who are not in the call do not get its chat', async () => {
    assert.ok(await z.none((m) => m.t === 'call.chat'));
    z.json({ t: 'call.chat', channel_id: ch.id, text: 'sneaking in' });
    assert.ok(await a.none((m) => m.t === 'call.chat'), 'someone outside the call cannot send to it');
  });

  await t.test('empty messages are dropped and long ones are cut', async () => {
    a.json({ t: 'call.chat', channel_id: ch.id, text: '   \n ' });
    a.json({ t: 'call.chat', channel_id: ch.id, text: 42 });
    assert.ok(await g.none((m) => m.t === 'call.chat'));
    a.json({ t: 'call.chat', channel_id: ch.id, text: 'y'.repeat(5000) });
    assert.equal((await g.next((m) => m.t === 'call.chat')).message.text.length, 2000);
    await a.next((m) => m.t === 'call.chat');
  });

  await t.test('a guest can only chat in their own call', async () => {
    g.json({ t: 'call.chat', channel_id: other.id, text: 'wrong room' });
    assert.ok(await a.none((m) => m.t === 'call.chat'));
  });

  await t.test('someone who joins late or reconnects sees what was said', async () => {
    const m = await member(max);
    const j = await join(m);
    assert.deepEqual(j.chat.map((x) => x.text.slice(0, 16)), ['Can you hear me?', 'Yes! Here is the', 'y'.repeat(16)]);
    await a.next((x) => x.t === 'call.peer');
    await g.next((x) => x.t === 'call.peer');
    const g2 = await guest('Anthony');
    assert.equal((await join(g2)).chat.length, 3);
    m.json({ t: 'call.leave', channel_id: ch.id });
    g2.json({ t: 'call.leave', channel_id: ch.id });
  });

  await t.test('the chat is gone once the call ends', async () => {
    g.json({ t: 'call.leave', channel_id: ch.id });
    a.json({ t: 'call.leave', channel_id: ch.id });
    await new Promise((r) => setTimeout(r, 150));
    const again = await member(owner);
    assert.deepEqual((await join(again)).chat, []);
    again.json({ t: 'call.leave', channel_id: ch.id });
  });
});

test('both call pages load the chat and show it', () => {
  const index = read('public/index.html');
  assert.ok(index.indexOf('/shared/callchat.js') > 0 && index.indexOf('/shared/callchat.js') < index.indexOf('/js/huddle.js'), 'the app loads the chat before the call code');
  const page = read('public/call.html');
  assert.ok(page.indexOf('shared/callchat.js') > 0 && page.indexOf('shared/callchat.js') < page.indexOf('js/guest-call.js'), 'the guest page loads the chat before its call code');
  assert.match(page, /id="c-chat"/, 'the guest page has a Chat button');
  assert.match(read('public/sw.js'), /'\/shared\/callchat\.js'/, 'the app works offline with the chat file');
  const huddle = read('public/js/huddle.js');
  assert.match(huddle, /CC\.mount\(document/);
  assert.match(huddle, /Nexa\.rt\.on\('call\.chat'/);
  assert.match(huddle, /C\.chat\.add\(m\.chat \|\| \[\]\)/, 'the app shows what was said before you joined');
  const g = read('public/js/guest-call.js');
  assert.match(g, /NexaCallChat\.mount\(document/);
  assert.match(g, /m\.t === 'call\.chat'/);
  assert.match(g, /chat\.add\(m\.chat \|\| \[\]\)/, 'a guest sees what was said before they joined');
  assert.match(read('public/js/core.js'), /chat: 'M21 12/, 'the Chat button has its icon');
  // the panel puts text in with textContent and text nodes only, never as markup
  const src = read('shared/callchat.js');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
});

// a tiny stand-in for the browser's document, enough for the chat panel
function fakeDoc() {
  const mk = (tag) => {
    const el = { tagName: tag.toUpperCase(), className: '', attrs: {}, children: [], hidden: false, value: '', style: {}, listeners: {}, scrollTop: 0, scrollHeight: 100, clientHeight: 100, textContent: '' };
    el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
    el.getAttribute = (k) => el.attrs[k];
    el.append = (...xs) => { for (const x of xs) { const n = typeof x === 'string' ? { text: x } : x; n.parent = el; el.children.push(n); } };
    el.remove = () => { if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1); };
    el.addEventListener = (ev, f) => { (el.listeners[ev] = el.listeners[ev] || []).push(f); };
    el.fire = (ev, e = {}) => { for (const f of el.listeners[ev] || []) f({ preventDefault() {}, ...e }); };
    el.focus = () => {};
    el.all = () => el.children.flatMap((c) => (c.tagName ? [c, ...c.all()] : []));
    el.querySelectorAll = (sel) => el.all().filter((c) => c.className.split(' ').includes(sel.slice(1)));
    el.text = () => (el.textContent || '') + el.children.map((c) => (c.tagName ? c.text() : c.text)).join('');
    return el;
  };
  return { createElement: mk, createTextNode: (text) => ({ text }) };
}

test('the chat panel counts new messages, sends, and keeps text it could not send', () => {
  const sent = [], unread = [];
  let online = true;
  const c = CC.mount(fakeDoc(), { me: () => 'me', send: (t) => { if (!online) return false; sent.push(t); return true; }, onUnread: (n) => unread.push(n) });
  assert.equal(c.el.hidden, true, 'closed until opened');
  c.add([{ id: '1', user_id: 'x', name: 'Anthony (guest)', text: 'hi https://example.com/a', at: 1 }, { id: '2', user_id: 'me', name: 'Nick', text: 'hey', at: 2 }]);
  assert.deepEqual(unread, [1], 'only messages from others count as new');
  const rows = c.el.querySelectorAll('.cc-msg');
  assert.equal(rows.length, 2);
  assert.match(rows[0].text(), /Anthony \(guest\)/);
  assert.match(rows[1].text(), /^You/);
  const link = rows[0].all().find((e) => e.tagName === 'A');
  assert.equal(link.attrs.href, 'https://example.com/a');
  assert.equal(link.attrs.rel, 'noopener noreferrer nofollow');
  c.add({ id: '1', user_id: 'x', text: 'hi https://example.com/a', at: 1 });
  assert.equal(c.el.querySelectorAll('.cc-msg').length, 2, 'the same message twice shows once');
  c.open();
  assert.equal(c.el.hidden, false);
  assert.equal(unread[unread.length - 1], 0, 'opening the chat clears the count');
  c.add({ id: '3', user_id: 'x', text: 'seen', at: 3 });
  assert.equal(unread[unread.length - 1], 0, 'nothing counts as new while the chat is open');
  const form = c.el.querySelectorAll('.cc-form')[0], input = c.el.querySelectorAll('.cc-input')[0];
  input.value = '  on my way  ';
  form.fire('submit');
  assert.deepEqual(sent, ['on my way']);
  assert.equal(input.value, '', 'the box empties once sent');
  online = false;
  input.value = 'when offline';
  input.fire('keydown', { key: 'Enter' });
  assert.equal(input.value, 'when offline', 'text that could not go stays in the box');
  online = true;
  input.value = 'two\nlines';
  input.fire('keydown', { key: 'Enter', shiftKey: true });
  assert.deepEqual(sent, ['on my way'], 'Shift+Enter is a new line, not send');
  c.close();
  c.reset();
  assert.equal(c.el.querySelectorAll('.cc-msg').length, 0);
});
