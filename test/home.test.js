'use strict';
// Home: what needs you across Nexa on the page you land on, and the cards an add-on's apps add to it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../shared/home');
const { loadAddon } = require('../server/addon');
const { startServer, setupOwner, addUser } = require('./helpers');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const FAKE = path.join(__dirname, 'fixtures', 'fake-addon');

test('an add-on\'s sections are checked: only words, counts and links inside the app', () => {
  const out = H.cleanSections([
    { id: 'Tasks', title: '  Tasks\nfor you ', icon: 'sparkle', color: 'var(--helm, #1D4ED8)', href: '#/tasks', needs: 3.7, items: [
      { label: 'Call back', sub: 'today', href: '#/tasks/1', tone: 'bad' },
      { label: 'Other site', href: 'https://example.com' },
      { label: 'Protocol relative', href: '//example.com' },
      { label: 'Script', href: 'javascript:alert(1)' },
      { label: '', href: '#/x' },
      { label: 'Odd tone', tone: 'purple' },
      null, 'text'] },
    { id: 'tasks', title: 'Same id again' },
    { id: 'no title' },
    { id: 'x', title: 'Bad bits', icon: '<svg>', color: 'red; background:url(x)', href: 'javascript:x', needs: -2 },
  ]);
  assert.equal(out.length, 2);
  const [a, b] = out;
  assert.equal(a.id, 'tasks');
  assert.equal(a.title, 'Tasks for you');
  assert.equal(a.needs, 3);
  assert.equal(a.needs_label, '3 in Tasks for you', 'a count with no words of its own gets a plain label');
  assert.equal(a.color, 'var(--helm, #1D4ED8)');
  assert.deepEqual(a.items.map((i) => [i.label, i.href, i.tone]), [['Call back', '#/tasks/1', 'bad'], ['Other site', null, ''], ['Protocol relative', null, ''],
    ['Script', null, ''], ['Odd tone', null, '']]);
  assert.deepEqual([b.icon, b.color, b.href, b.needs, b.needs_label], ['file', null, null, 0, '']);
  assert.deepEqual(H.cleanSections('nope'), []);
  assert.deepEqual(H.cleanSections(null), []);
});

test('sections and their items are capped', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ id: 's' + i, title: 'S' + i, items: Array.from({ length: 20 }, (__, j) => ({ label: 'item ' + j })) }));
  const out = H.cleanSections(many);
  assert.equal(out.length, H.MAX_SECTIONS);
  assert.equal(out[0].items.length, H.MAX_ITEMS);
  assert.equal(H.cleanSections([{ id: 'a', title: 'x'.repeat(500), items: [{ label: 'y'.repeat(900) }] }])[0].items[0].label.length, 200);
});

test('the "Needs you" row: each app that wants you, then invites, mail and chat, with plain counts', () => {
  assert.deepEqual(H.needs({}), [], 'nothing waiting');
  const sections = H.cleanSections([{ id: 'desk', title: 'Desk', href: '#/desk', needs: 1, needs_label: '1 signal for you' }, { id: 'quiet', title: 'Quiet', needs: 0 }]);
  const out = H.needs({ mail: 1, invites: 2, chat: 12, sections });
  assert.deepEqual(out.map((n) => [n.id, n.label, n.href]), [
    ['desk', '1 signal for you', '#/desk'],
    ['invites', '2 invites to answer', '#/cadence'],
    ['mail', '1 unread email', '#/relay'],
    ['chat', '12 unread messages', '#/huddle']]);
  assert.equal(H.needs({ mail: 3 })[0].label, '3 unread emails');
  assert.equal(H.needs({ invites: 1 })[0].label, '1 invite to answer');
});

test('coming up: the rest of today, then tomorrow, in order', () => {
  const now = new Date(2026, 11, 7, 13, 0).getTime(); // 1 PM local time
  const at = (d, hr, min = 0) => new Date(2026, 11, d, hr, min).getTime();
  const events = [
    { id: 'tomorrow', start_at: at(8, 9), end_at: at(8, 10) },
    { id: 'over', start_at: at(7, 9), end_at: at(7, 10) },
    { id: 'now', start_at: at(7, 12, 30), end_at: at(7, 13, 30) },
    { id: 'allday', all_day: true, start_at: at(7, 0), end_at: at(8, 0) },
    { id: 'later', start_at: at(7, 16), end_at: at(7, 17) },
    { id: 'next week', start_at: at(14, 9), end_at: at(14, 10) },
    { id: 'day after', start_at: at(9, 0, 5), end_at: at(9, 1) },
  ];
  assert.deepEqual(H.comingUp(events, now).map((x) => [x.event.id, x.day]), [['allday', 'Today'], ['now', 'Today'], ['later', 'Today'], ['tomorrow', 'Tomorrow']]);
  assert.equal(H.comingUp(events, now, 2).length, 2);
  assert.deepEqual(H.comingUp(null, now), []);
});

test('unread mail: the newest unread conversations', () => {
  const t = [{ id: 1, is_read: true, created_at: 5 }, { id: 2, is_read: false, created_at: 1 }, { id: 3, is_read: false, created_at: 9 }];
  assert.deepEqual(H.unreadMail(t).map((x) => x.id), [3, 2]);
  assert.equal(H.unreadMail(Array.from({ length: 9 }, (_, i) => ({ id: i, is_read: false, created_at: i }))).length, 5);
  assert.deepEqual(H.unreadMail(undefined), []);
});

test('without an add-on, Home has no extra cards; it needs a sign-in', async (t) => {
  const srv = await startServer({ addon: null });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  assert.equal((await srv.client().get('/api/home')).status, 401);
  assert.deepEqual((await owner.get('/api/home')).body, { sections: [] });
});

test('an add-on\'s Home cards are checked before they reach the page, and a failing add-on can\'t break Home', async (t) => {
  const addon = loadAddon({ NEXA_ADDON: FAKE });
  const srv = await startServer({ addon, ...addon.fromEnv({}) });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const r = (await member.get('/api/home')).body;
  assert.equal(r.sections.length, 1, 'a section with a bad id is dropped');
  const s = r.sections[0];
  assert.equal(s.needs_label, '2 fake things for Max Member', 'each person gets their own');
  assert.deepEqual(s.items.map((i) => i.href), ['#/fake/1', null, null], 'links to other sites and scripts are dropped');

  const broken = await startServer({ addon, ...addon.fromEnv({ FAKE_SETTING: 'broken-home' }) });
  t.after(() => broken.stop());
  const o2 = await setupOwner(broken);
  const b = await o2.get('/api/home');
  assert.equal(b.status, 200);
  assert.deepEqual(b.body, { sections: [] });
});

test('the app loads Home\'s shared file before the page code, and keeps it for offline use', () => {
  const index = read('public/index.html');
  assert.ok(index.indexOf('/shared/home.js') > 0 && index.indexOf('/shared/home.js') < index.indexOf('/js/shell.js'));
  assert.match(read('public/sw.js'), /'\/shared\/home\.js'/);
  const shell = read('public/js/shell.js');
  assert.match(shell, /api\.get\('\/api\/home'\)/, 'Home asks for the add-on\'s cards');
  assert.match(shell, /NexaHome\.needs\(/, 'Home builds the "Needs you" row');
});
