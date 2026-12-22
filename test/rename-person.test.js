'use strict';
// Owners and admins fix someone's name or job title on the People page; members can't; every rename is logged.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser } = require('./helpers');

const idOf = (srv, email) => srv.store.one('SELECT id FROM users WHERE email = ?', email).id;
const nameOf = (srv, id) => ({ ...srv.store.one('SELECT name, title FROM users WHERE id = ?', id) });

test('owners rename anyone, admins rename members and guests, members rename no one, and the log keeps old and new names', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const ada = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  await addUser(srv, owner, 'ann@test.example', 'admin', 'Ann Admin');
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Tommy Parker');
  await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
  const tom = idOf(srv, 'max@test.example');
  const ann = idOf(srv, 'ann@test.example');
  const gus = idOf(srv, 'gus@test.example');
  const ownerId = srv.store.one("SELECT id FROM users WHERE role = 'owner'").id;

  // an admin renames a member, and their email and sign-in stay the same
  assert.equal((await ada.patch('/api/users/' + tom, { name: 'Sam Farfaglia', title: 'Field tech' })).status, 200);
  assert.deepEqual(nameOf(srv, tom), { name: 'Sam Farfaglia', title: 'Field tech' });
  assert.equal(srv.store.one('SELECT email FROM users WHERE id = ?', tom).email, 'max@test.example');
  assert.equal((await ada.patch('/api/users/' + gus, { name: 'Gus G' })).status, 200);
  // an admin can't rename another admin or an owner; an owner can
  assert.equal((await ada.patch('/api/users/' + ann, { name: 'Nope' })).status, 403);
  assert.equal((await ada.patch('/api/users/' + ownerId, { name: 'Nope' })).status, 403);
  assert.equal(nameOf(srv, ann).name, 'Ann Admin');
  assert.equal((await owner.patch('/api/users/' + ann, { name: 'Ann Lee' })).status, 200);
  assert.equal(nameOf(srv, ann).name, 'Ann Lee');
  // a member can't rename anyone, and a blank name is refused
  assert.equal((await max.patch('/api/users/' + gus, { name: 'Nope' })).status, 403);
  assert.equal((await owner.patch('/api/users/' + tom, { name: '   ' })).status, 400);
  assert.equal(nameOf(srv, tom).name, 'Sam Farfaglia');
  // the People list shows the new name, and the log keeps who it was
  assert.ok((await max.get('/api/users')).body.users.some((u) => u.id === tom && u.name === 'Sam Farfaglia'));
  const ev = (await owner.get('/api/audit')).body.events.find((e) => e.action === 'user.updated' && e.target === tom);
  assert.deepEqual(JSON.parse(ev.detail).renamed, { from: 'Tommy Parker', to: 'Sam Farfaglia' });
});

test('a rename reaches the add-on, so the person\'s other records can follow; no change or a refused one reaches nothing', async (t) => {
  const seen = [];
  const srv = await startServer({ addon: { name: 'Rename watcher', attach: () => ({ renamed: (r) => seen.push(r) }) } });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const max = await addUser(srv, owner, 'max@test.example', 'member', 'Tommy Parker');
  await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
  const tom = idOf(srv, 'max@test.example');
  const gus = idOf(srv, 'gus@test.example');
  assert.equal((await owner.patch('/api/users/' + tom, { name: 'Sam Farfaglia' })).status, 200);
  assert.deepEqual(seen, [{ userId: tom, email: 'max@test.example', from: 'Tommy Parker', to: 'Sam Farfaglia' }]);
  // the same name again, a title alone, or a member's try: nothing to carry
  assert.equal((await owner.patch('/api/users/' + tom, { name: 'Sam Farfaglia', title: 'Field tech' })).status, 200);
  assert.equal((await max.patch('/api/users/' + gus, { name: 'Nope' })).status, 403);
  assert.equal(seen.length, 1);
});

test('an add-on that fails to carry a name doesn\'t undo the rename', async (t) => {
  const srv = await startServer({ addon: { name: 'Broken', attach: () => ({ renamed: () => { throw new Error('boom'); } }) } });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  await addUser(srv, owner, 'max@test.example', 'member', 'Tommy Parker');
  const tom = idOf(srv, 'max@test.example');
  assert.equal((await owner.patch('/api/users/' + tom, { name: 'Sam Farfaglia' })).status, 200);
  assert.equal(nameOf(srv, tom).name, 'Sam Farfaglia');
});

test('the rename box asks for a first and a last name and splits the name it starts from', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const s = fs.readFileSync(path.join(__dirname, '..', 'public/js/shell.js'), 'utf8');
  const box = s.slice(s.indexOf('function editPerson'), s.indexOf('Nexa.editPerson = editPerson'));
  assert.match(box, /'First name'/);
  assert.match(box, /'Last name'/);
  // the same split the page uses: first word, then the rest
  const src = s.slice(s.indexOf('const splitName'), s.indexOf('Nexa.splitName'));
  const splitName = new Function(`${src}; return splitName;`)();
  assert.deepEqual(splitName('Tommy Parker'), { first: 'Tommy', last: 'Parker' });
  assert.deepEqual(splitName('  Mary  Ann van Dyke '), { first: 'Mary', last: 'Ann van Dyke' });
  assert.deepEqual(splitName('Cher'), { first: 'Cher', last: '' });
});
