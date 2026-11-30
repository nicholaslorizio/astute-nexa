'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CN = require('../shared/callnet');
const { cleanDiag } = require('../server/huddle');

const peer = (sid, remoteSid = null) => ({ sid, remoteSid });

test('each connection gets its own id', () => {
  const a = CN.newSid(), b = CN.newSid();
  assert.match(a, /^[a-z0-9]+$/);
  assert.notEqual(a, b);
});

test('signals say which connection they are from and, once known, which they are for', () => {
  assert.deepEqual(CN.wrap(peer('A'), { candidate: 'c' }), { candidate: 'c', sid: 'A' });
  assert.deepEqual(CN.wrap(peer('A', 'X'), { candidate: 'c' }), { candidate: 'c', sid: 'A', to_sid: 'X' });
});

test('signals from an older browser tab without ids are handled as before', () => {
  assert.equal(CN.classify(peer('A', 'X'), { candidate: 'c' }), 'ok');
  assert.equal(CN.classify(peer('A'), null), 'ok');
});

test('an answer meant for a connection this side already replaced is dropped', () => {
  // the bug: this answer, applied to the new connection, pointed it at the other side's dead one
  assert.equal(CN.classify(peer('A2'), { sid: 'X', to_sid: 'A1', description: { type: 'answer' } }), 'stale');
  assert.equal(CN.classify(peer('A2'), { sid: 'X', to_sid: 'A1', candidate: 'c' }), 'stale');
});

test('candidates from a connection the other side replaced are dropped', () => {
  assert.equal(CN.classify(peer('A', 'X2'), { sid: 'X1', candidate: 'c' }), 'stale');
  assert.equal(CN.classify(peer('A', 'X2'), { sid: 'X1', description: { type: 'answer' } }), 'stale');
});

test('a fresh offer from the other side after a first connection means start this side over', () => {
  assert.equal(CN.classify(peer('A', 'X1'), { sid: 'X2', description: { type: 'offer' } }), 'rebuild');
});

test('the first offer, its answer and candidates, and later offers on the same connection go through', () => {
  assert.equal(CN.classify(peer('A'), { sid: 'X', description: { type: 'offer' } }), 'ok');
  assert.equal(CN.classify(peer('A'), { sid: 'X', to_sid: 'A', description: { type: 'answer' } }), 'ok');
  assert.equal(CN.classify(peer('A', 'X'), { sid: 'X', to_sid: 'A', candidate: 'c' }), 'ok');
  assert.equal(CN.classify(peer('A', 'X'), { sid: 'X', to_sid: 'A', description: { type: 'offer' } }), 'ok');
  assert.equal(CN.classify(peer('A', 'X'), { sid: 'X', to_sid: 'A', restart: true }), 'ok');
});

const stats = (local, remote, pairs = []) => [
  ...local.map((t, i) => ({ type: 'local-candidate', id: 'l' + i, candidateType: t, address: '10.0.0.1', relayProtocol: t === 'relay' ? 'tls' : undefined })),
  ...remote.map((t, i) => ({ type: 'remote-candidate', id: 'r' + i, candidateType: t, address: '10.0.0.2' })),
  ...pairs.map((st, i) => ({ type: 'candidate-pair', id: 'p' + i, state: st })),
];

test('the stats are counted by kind', () => {
  const s = CN.summarize(new Map(stats(['host', 'srflx', 'relay'], ['host', 'host'], ['failed', 'in-progress', 'succeeded']).map((r) => [r.id, r])));
  assert.deepEqual(s.local, { host: 1, srflx: 1, prflx: 0, relay: 1 });
  assert.deepEqual(s.remote, { host: 2, srflx: 0, prflx: 0, relay: 0 });
  assert.equal(s.pairs, 3); assert.equal(s.succeeded, 1); assert.equal(s.failed, 1); assert.equal(s.relayTcp, 1);
});

test('the reason says what failed, in words a person can act on', () => {
  const name = 'Anthony';
  assert.equal(CN.explain(null, { signaling: false }).code, 'offline');
  const none = CN.explain(CN.summarize(stats(['host', 'relay'], [])), { name, relay: true });
  assert.equal(none.code, 'no-remote');
  assert.match(none.text, /Anthony's browser/);
  assert.equal(CN.explain(CN.summarize(stats(['host', 'srflx'], ['host'])), { name, relay: true }).code, 'relay-blocked');
  assert.equal(CN.explain(CN.summarize(stats(['host', 'srflx'], ['host'])), { name, relay: false }).code, 'no-relay');
  assert.equal(CN.explain(CN.summarize(stats(['host', 'relay'], ['host', 'relay'])), { name, relay: true }).code, 'blocked');
  for (const t of [none.text, CN.explain(null).text]) assert.doesNotMatch(t, /\bphone\b/i);
});

test('the log line has counts only, never addresses', () => {
  const s = CN.summarize(stats(['host', 'relay'], ['srflx'], ['failed']));
  const d = CN.diag(s, 'blocked', 'guest');
  assert.deepEqual(d, { side: 'guest', code: 'blocked', local: 'host=1,srflx=0,prflx=0,relay=1', remote: 'host=0,srflx=1,prflx=0,relay=0', relay_tcp: 1, pairs: 1, succeeded: 0, failed: 1 });
  assert.doesNotMatch(JSON.stringify(d), /10\.0\.0/);
});

test('the server keeps only the known fields and shapes of a failure report', () => {
  const good = CN.diag(CN.summarize(stats(['relay'], ['host'])), 'blocked', 'member');
  assert.deepEqual(cleanDiag({ ...good, attempt: 2 }), { ...good, attempt: 2 });
  assert.equal(cleanDiag({ side: 'guest' }), null);
  assert.equal(cleanDiag('x'), null);
  const bad = cleanDiag({ side: 'guest', code: 'blocked', local: 'host=1,addr=10.0.0.1', remote: '<script>', pairs: -1, failed: 1e9, extra: 'secret' });
  assert.deepEqual(bad, { side: 'guest', code: 'blocked' });
});

test('both call pages load the connection helper and tag every signal', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('public/call.html'), /src="\.\.\/shared\/callnet\.js"/);
  assert.match(read('public/index.html'), /src="\/shared\/callnet\.js"/);
  assert.match(read('public/sw.js'), /'\/shared\/callnet\.js'/);
  for (const f of ['public/js/huddle.js', 'public/js/guest-call.js']) {
    const src = read(f);
    assert.match(src, /data: CN\.wrap\(p, data\)/, f);
    assert.match(src, /CN\.classify\(p, data\)/, f);
    assert.match(src, /p\.remoteSid = data\.sid/, f);
    assert.match(src, /t: 'call\.diag'/, f);
  }
});
