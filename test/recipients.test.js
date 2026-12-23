'use strict';
// Relay's address boxes suggest the workspace's members and crews (shared/recipients.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../shared/recipients');

const users = [
  { id: 'u1', name: 'Nick Lorizio', email: 'nick@astutenexa.pro', title: 'Founder', status: 'active' },
  { id: 'u2', name: 'Craig Smith', email: 'craig@firm.com', title: 'Partner', status: 'active' },
  { id: 'u3', name: 'Ana Núñez', email: 'ana@firm.com', title: 'Paralegal', status: 'active' },
  { id: 'u4', name: 'Old Timer', email: 'old@firm.com', title: '', status: 'disabled' },
  { id: 'u5', name: 'Bea Craigson', email: 'bea@firm.com', title: '', status: 'active' },
];
const crews = [{ id: 'c1', name: 'Design', handle: 'design', color: 'blue', member_ids: ['u1', 'u2'] }];
const names = (list) => list.map((o) => (o.kind === 'person' ? o.user.name : '@' + o.crew.handle));

test('an empty box lists everyone who is active, by name, and no crews', () => {
  assert.deepEqual(names(R.suggest(users, crews, '')), ['Ana Núñez', 'Bea Craigson', 'Craig Smith', 'Nick Lorizio']);
});

test('typing a first name, a last name, accents left off, a title or part of an address narrows it', () => {
  assert.deepEqual(names(R.suggest(users, crews, 'lor')), ['Nick Lorizio']);
  assert.deepEqual(names(R.suggest(users, crews, 'nick l')), ['Nick Lorizio']);
  assert.deepEqual(names(R.suggest(users, crews, 'nunez')), ['Ana Núñez']);
  assert.deepEqual(names(R.suggest(users, crews, 'partner')), ['Craig Smith']);
  assert.deepEqual(names(R.suggest(users, crews, 'firm.com')), ['Ana Núñez', 'Bea Craigson', 'Craig Smith']);
});

test('a name that starts with what was typed comes before one that only contains it', () => {
  assert.deepEqual(names(R.suggest(users, crews, 'craig')), ['Craig Smith', 'Bea Craigson']);
});

test('people already in the box are not suggested again', () => {
  assert.deepEqual(names(R.suggest(users, crews, 'craig@firm.com, ')), ['Ana Núñez', 'Bea Craigson', 'Nick Lorizio']);
  assert.deepEqual(names(R.suggest(users, crews, 'craig@firm.com, cra')), ['Bea Craigson']);
});

test('crews come up by @handle or name, and pick as @handle', () => {
  const s = R.suggest(users, crews, '@des');
  assert.deepEqual(names(s), ['@design']);
  assert.equal(s[0].value, '@design');
  assert.ok(names(R.suggest(users, crews, 'desi')).includes('@design'));
  assert.ok(!names(R.suggest(users, crews, '@design, ')).includes('@design'));
});

test('picking one puts its address in place of what was typed', () => {
  assert.equal(R.choose('ana@firm.com, cra', 'craig@firm.com'), 'ana@firm.com, craig@firm.com, ');
  assert.equal(R.choose('', 'nick@astutenexa.pro'), 'nick@astutenexa.pro, ');
  assert.deepEqual(R.split('a@x.com; b@y.com, '), ['a@x.com', 'b@y.com']);
});

test('at most eight suggestions', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ id: 'm' + i, name: 'Person ' + i, email: `p${i}@x.com`, status: 'active' }));
  assert.equal(R.suggest(many, [], '').length, 8);
});

test('Relay uses it, and the page and offline copy load it', () => {
  const relay = fs.readFileSync(path.join(__dirname, '..', 'public/js/relay.js'), 'utf8');
  assert.match(relay, /NexaRecipients\.suggest\(/);
  assert.match(relay, /addEventListener\('focus'/, 'lists people on click');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8'), /\/shared\/recipients\.js/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public/sw.js'), 'utf8'), /'\/shared\/recipients\.js'/);
});

test('an address typed in full (a reply, say) brings up nothing', () => {
  assert.deepEqual(R.suggest(users, crews, 'craig@firm.com'), []);
  assert.deepEqual(R.suggest(users, crews, '@design'), []);
});

test('contacts saved in Helm come up as you type, after members, never twice', () => {
  const R = require('../shared/recipients');
  const users = [{ id: 'u1', name: 'Nora Park', email: 'nora@team.example', status: 'active' }];
  const contacts = [
    { name: 'Nate Ortiz', email: 'nate@client.example', account: 'Bluefin Dental' },
    { name: 'Nora Park', email: 'NORA@team.example', account: 'Ours' }, // a member already
    { name: 'Nate Ortiz', email: 'nate@client.example', account: 'Bluefin Dental' }, // listed twice
  ];
  assert.deepEqual(R.suggest(users, [], '', undefined, contacts).map((o) => o.kind), ['person']); // empty box: members only
  const got = R.suggest(users, [], 'n', undefined, contacts);
  assert.deepEqual(got.map((o) => o.value), ['nora@team.example', 'nate@client.example']);
  assert.equal(got[1].kind, 'contact');
  assert.equal(R.suggest(users, [], 'bluefin', undefined, contacts)[0].value, 'nate@client.example'); // by account name
  assert.deepEqual(R.suggest(users, [], 'nate@client.example, n', undefined, contacts).map((o) => o.value), ['nora@team.example']); // in the box already
});
