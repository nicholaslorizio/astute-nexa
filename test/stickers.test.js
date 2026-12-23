'use strict';
// Spirit animal faces (shared/stickers.js): the set, :bear-happy: in text, each person's animal in their profile, and
// outside mail getting the plain emoji pair.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../shared/stickers');
const { startServer, setupOwner } = require('./helpers');

test('every animal has every mood, drawn as a small SVG of its own', () => {
  assert.ok(S.ANIMALS.length >= 8);
  assert.deepEqual(S.MOODS.map((m) => m.id), ['happy', 'sad', 'angry', 'love', 'laughing', 'surprised']);
  for (const a of S.ANIMALS) for (const m of S.MOODS) {
    const svg = S.svg(a.id, m.id);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 64 64"/);
    assert.doesNotMatch(svg, /<script|on[a-z]+=|href/i);
  }
  assert.notEqual(S.svg('bear', 'happy'), S.svg('bear', 'sad'));
  assert.equal(S.svg('unicorn', 'happy'), '');
  assert.match(S.dataUri('beluga', 'sad'), /^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  assert.equal(S.label('beluga', 'happy'), 'Happy beluga whale');
});

test(':bear-happy: in text splits into faces, and outside mail gets the emoji pair', () => {
  assert.equal(S.token('bear', 'angry'), ':bear-angry:');
  assert.deepEqual(S.split('Hi :bear-happy: and :beluga-sad:!'), ['Hi ', { animal: 'bear', mood: 'happy' }, ' and ', { animal: 'beluga', mood: 'sad' }, '!']);
  assert.deepEqual(S.split('no faces :unicorn-happy:'), ['no faces :unicorn-happy:']);
  assert.equal(S.plain('Deal :bear-happy:'), 'Deal 🐻😄');
  assert.equal(S.list('fox')[0][0], 'fox', 'your own animal first');
  assert.equal(S.list().length, S.ANIMALS.length * S.MOODS.length);
});

test('each person picks their spirit animal in their profile', async (t) => {
  const srv = await startServer({});
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  assert.equal((await owner.get('/api/me')).body.user.animal, '');
  assert.equal((await owner.patch('/api/me', { animal: 'dragon' })).status, 400);
  assert.equal((await owner.patch('/api/me', { animal: 'bear' })).body.user.animal, 'bear');
  assert.equal((await owner.get('/api/state')).body.user.animal, 'bear');
  assert.equal((await owner.patch('/api/me', { animal: '' })).body.user.animal, '');
  const js = await owner.get('/shared/stickers.js');
  assert.equal(js.status, 200);
});

test('mail to outside addresses turns faces into the plain emoji pair', async (t) => {
  const sent = [];
  const srv = await startServer({ mailTransport: { sendMail: async (m) => { sent.push(m); return { messageId: m.messageId }; } }, smtpFrom: 'team@gmail.example' });
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  const r = await owner.post('/api/mail', { to: 'pat@outside.example', subject: 'Signed :bear-happy:', body_html: '<p>We did it :beluga-laughing:</p>' });
  assert.ok(r.status < 300, JSON.stringify(r.body));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, 'Signed 🐻😄');
  assert.match(sent[0].html, /We did it 🐳😂/);
  assert.doesNotMatch(sent[0].html + (sent[0].text || ''), /:beluga-laughing:/);
});
