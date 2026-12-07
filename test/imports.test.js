'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { startServer, setupOwner } = require('./helpers');
const { placeFor, placeFromGmail, splitMbox } = require('../server/mail-import');

const Y2019 = Date.UTC(2019, 2, 4, 9, 30);
const Y2021 = Date.UTC(2021, 5, 1, 12, 0);

async function withDates(docx, created, modified) {
  const zip = await JSZip.loadAsync(docx);
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dcterms:created xsi:type="dcterms:W3CDTF">${new Date(created).toISOString()}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${new Date(modified).toISOString()}</dcterms:modified></cp:coreProperties>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('a library of Word files comes over with its folders and dates', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const d = (await owner.post('/api/files', { kind: 'doc', title: 'x' })).body.file;
  await owner.put('/api/files/' + d.id, { baseVersion: 1, content: { html: '<p>Engagement letter for Smith</p>' } });
  const plain = (await owner.get(`/api/files/${d.id}/export?format=docx`)).buf;
  const docx = await withDates(plain, Y2019, Y2021);
  const imp = (name, buf, dir, modified) => owner.post('/api/import', buf, { 'x-filename': encodeURIComponent(name), 'content-type': 'application/octet-stream',
    ...(dir ? { 'x-path': encodeURIComponent(dir) } : {}), ...(modified ? { 'x-modified': String(modified) } : {}) });
  const folders = async () => (await owner.get('/api/files')).body.files.filter((f) => f.kind === 'folder');

  await t.test('a file from a chosen folder lands in the same folders, made once, with Word\'s own dates', async () => {
    const a = await imp('Letter.docx', docx, 'Clients/Smith');
    assert.equal(a.status, 201);
    const b = await imp('Notes.csv', Buffer.from('a,b\n1,2'), 'Clients/Jones', Y2021);
    assert.equal(b.status, 201);
    const all = (await owner.get('/api/files?view=recent')).body.files;
    const letter = all.find((f) => f.title === 'Letter');
    assert.equal(letter.created_at, Y2019);
    assert.equal(letter.updated_at, Y2021);
    assert.equal(all.find((f) => f.title === 'Notes').updated_at, Y2021); // no Office dates: the computer's date
    const top = (await folders());
    assert.equal(top.filter((f) => f.title === 'Clients').length, 1);
    const clients = top.find((f) => f.title === 'Clients');
    const inside = (await owner.get('/api/files?parent=' + clients.id)).body.files.map((f) => f.title).sort();
    assert.deepEqual(inside, ['Jones', 'Smith']);
  });

  await t.test('an older .doc is turned away with what to do', async () => {
    const r = await imp('Old.doc', Buffer.from('not really'), 'Clients');
    assert.equal(r.status, 400);
    assert.match(r.body.error, /save it as \.docx/);
  });

  await t.test('a zipped folder brings every Office file with its folders and leaves the rest', async () => {
    const zip = new JSZip();
    zip.file('Matters/Acme/Contract.docx', plain, { date: new Date(Y2019) });
    zip.file('Matters/Readme.txt', 'hello', { date: new Date(Y2021) });
    zip.file('Matters/Acme/~$Contract.docx', 'lock');
    zip.file('Matters/Acme/Scan.pdf', 'pdf');
    zip.file('__MACOSX/._Contract.docx', 'junk');
    const r = await imp('Matters.zip', await zip.generateAsync({ type: 'nodebuffer' }));
    assert.equal(r.status, 201);
    assert.deepEqual(r.body.files.map((f) => f.title).sort(), ['Contract', 'Readme']);
    assert.equal(r.body.skipped.length, 2);
    const contract = r.body.files.find((f) => f.title === 'Contract');
    const acme = (await owner.get('/api/files/' + contract.parent_id)).body;
    assert.equal((acme.file || acme).title, 'Acme');
    assert.ok(Math.abs(r.body.files.find((f) => f.title === 'Readme').updated_at - Y2021) < 3000); // zip keeps 2-second times
  });
});

test('mail comes over from .eml and .mbox files into the right folders', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const send = (kind, body, folder) => owner.post('/api/mail/import', Buffer.from(body, 'latin1'), { 'x-kind': kind, 'content-type': 'application/octet-stream', ...(folder !== undefined ? { 'x-folder': encodeURIComponent(folder) } : {}) });
  const box = async (folder) => (await owner.get('/api/mail?folder=' + encodeURIComponent(folder))).body;

  const eml = (id, subject, extra = null) => [
    'From: Pat Client <pat@client.example>', 'To: Olive <olive@test.example>', `Subject: ${subject}`, `Message-ID: <${id}@client.example>`,
    'Date: Tue, 04 Mar 2019 09:30:00 +0000', extra, 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b1"', '',
    '--b1', 'Content-Type: text/plain; charset=utf-8', '', `Body of ${subject}`, 'From the desk of Pat', '',
    '--b1', 'Content-Type: text/plain; name="terms.txt"', 'Content-Disposition: attachment; filename="terms.txt"', '', 'Net 30', '--b1--', '',
  ].filter((l) => l !== null).join('\r\n');

  await t.test('an .eml keeps its date, sender and attachment, and a second copy is skipped', async () => {
    const r = await send('eml', eml('m1', 'Retainer'), 'Inbox');
    assert.equal(r.status, 200);
    assert.equal(r.body.imported, 1);
    const again = await send('eml', eml('m1', 'Retainer'), 'Inbox');
    assert.equal(again.body.duplicates, 1);
    const inbox = await box('inbox');
    const th = inbox.threads.find((x) => x.subject === 'Retainer');
    assert.ok(th);
    const full = (await owner.get('/api/mail/threads/' + th.thread_id)).body;
    const m = full.messages[0];
    assert.equal(m.from_addr, 'pat@client.example');
    assert.equal(m.created_at, Date.UTC(2019, 2, 4, 9, 30));
    assert.equal(m.attachments.length, 1);
  });

  await t.test('a message from one of their own folders lands in Archive under that folder\'s name', async () => {
    await send('eml', eml('m2', 'Deposition'), 'Inbox/Clients/Smith');
    const r = await box('label:Clients/Smith');
    assert.equal(r.threads.length, 1);
  });

  await t.test('a Gmail export goes by its labels, leaves spam, and keeps unread mail unread', async () => {
    const mbox = [
      'From 1234@xxx Mon Jan 01 00:00:00 +0000 2024', 'X-Gmail-Labels: Inbox,Unread,Category Updates', eml('g1', 'Invoice 7').replace(/\r\n/g, '\n'),
      'From 1235@xxx Mon Jan 01 00:00:00 +0000 2024', 'X-Gmail-Labels: Sent', eml('g2', 'Re: Invoice 7').replace(/\r\n/g, '\n'),
      'From 1236@xxx Mon Jan 01 00:00:00 +0000 2024', 'X-Gmail-Labels: Spam', eml('g3', 'You won'),
      'From 1237@xxx Mon Jan 01 00:00:00 +0000 2024', 'X-Gmail-Labels: Opened,Clients', eml('g4', 'Closing docs').replace('Body of Closing docs', '>From the closing table'),
    ].join('\n');
    const r = await send('mbox', mbox, 'All mail');
    assert.equal(r.body.imported, 3);
    assert.equal(r.body.left_out, 1);
    const inbox = await box('inbox');
    assert.equal(inbox.threads.find((x) => x.subject === 'Invoice 7').is_read, false);
    assert.ok((await box('sent')).threads.some((x) => x.subject === 'Re: Invoice 7'));
    const clients = await box('label:Clients');
    assert.equal(clients.threads.length, 1);
    const full = (await owner.get('/api/mail/threads/' + clients.threads[0].thread_id)).body;
    assert.match(full.messages[0].body_html, /From the closing table/);
  });

  await t.test('a Thunderbird mailbox goes by its file name and leaves deleted mail', async () => {
    const mbox = ['From - Mon Jan 01 00:00:00 2024', 'X-Mozilla-Status: 0001', eml('t1', 'Board minutes'),
      'From - Mon Jan 01 00:00:00 2024', 'X-Mozilla-Status: 0009', eml('t2', 'Deleted one')].join('\r\n');
    const r = await send('mbox', mbox, 'Board');
    assert.equal(r.body.imported, 1);
    assert.equal(r.body.left_out, 1);
    assert.equal((await box('label:Board')).threads.length, 1);
  });

  await t.test('a damaged Outlook file is reported, not imported', async () => {
    const s = (await owner.post('/api/mail/import/pst/start?size=20')).body;
    assert.ok(s.upload);
    assert.equal((await owner.post(`/api/mail/import/pst/${s.upload}/chunk?offset=5`, Buffer.from('x'))).status, 409);
    assert.equal((await owner.post(`/api/mail/import/pst/${s.upload}/chunk?offset=0`, Buffer.from('not an outlook file'))).status, 200);
    const { job } = (await owner.post(`/api/mail/import/pst/${s.upload}/finish`)).body;
    let j;
    for (let i = 0; i < 50; i++) { j = (await owner.get('/api/mail/import/jobs/' + job)).body; if (j.state !== 'running') break; await new Promise((r) => setTimeout(r, 50)); }
    assert.equal(j.state, 'failed');
    assert.match(j.error, /Outlook data file|could not be read|can’t be read/);
    const other = srv.client();
    assert.notEqual((await other.get('/api/mail/import/jobs/' + job)).status, 200);
  });
});

test('folders from other mail apps map to Relay folders', () => {
  assert.deepEqual(placeFor('Top of Outlook data file/Inbox'), { folder: 'inbox' });
  assert.deepEqual(placeFor('Top of Personal Folders/Sent Items'), { folder: 'sent' });
  assert.deepEqual(placeFor('[Gmail]/Sent Mail'), { folder: 'sent' });
  assert.deepEqual(placeFor('Deleted Items/Old'), { folder: 'trash' });
  assert.deepEqual(placeFor('Inbox/Clients/Acme'), { folder: 'archive', label: 'Clients/Acme' });
  assert.deepEqual(placeFor('Projects'), { folder: 'archive', label: 'Projects' });
  assert.equal(placeFor('Junk Email'), null);
  assert.equal(placeFor('Calendar'), null);
  assert.deepEqual(placeFromGmail('Inbox,Starred'), { folder: 'inbox', label: null, isRead: true, starred: true });
  assert.equal(placeFromGmail('Chat'), null);
  assert.equal(splitMbox('From a Mon Jan  1 2024\nSubject: one\n\nFrom the desk\nFrom b Tue Jan  2 2024\nSubject: two\n\n>From y\n').length, 2);
});
