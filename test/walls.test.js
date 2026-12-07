'use strict';
// An add-on can wall a person off from a folder and everything in it (the hook in filePerm).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, setupOwner, addUser } = require('./helpers');

test('a walled person loses a folder and everything in it, even what they own or had shared', async (t) => {
  const walls = new Set();
  const addon = { attach: () => ({ walled: (user, fileId) => walls.has(`${user.id}:${fileId}`) }) };
  const srv = await startServer({ addon });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const max = await addUser(srv, owner, 'max@test.example');
  const maxId = srv.store.one("SELECT id FROM users WHERE email = 'max@test.example'").id;
  const folder = (await owner.post('/api/files', { kind: 'folder', title: 'Acquisition' })).body.file;
  const doc = (await owner.post('/api/files', { kind: 'doc', title: 'Term sheet', parent_id: folder.id })).body.file;
  assert.equal((await owner.patch('/api/files/' + folder.id, { workspace_perm: 'edit' })).status, 200);
  // Max's own document inside the folder
  const mine = (await max.post('/api/files', { kind: 'doc', title: 'My notes', parent_id: folder.id })).body.file;
  assert.equal((await max.get('/api/files/' + doc.id)).status, 200);
  assert.equal((await max.get('/api/search?q=term')).body.files.length, 1);

  walls.add(`${maxId}:${folder.id}`);
  for (const id of [folder.id, doc.id, mine.id]) assert.equal((await max.get('/api/files/' + id)).status, 404);
  assert.equal((await max.get('/api/search?q=term')).body.files.length, 0);
  assert.equal((await max.get('/api/files?view=shared')).body.files.length, 0);
  // the wall is for Max alone
  assert.equal((await owner.get('/api/files/' + doc.id)).status, 200);

  walls.clear();
  assert.equal((await max.get('/api/files/' + doc.id)).status, 200);
});
