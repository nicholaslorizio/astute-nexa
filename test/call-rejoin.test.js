'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CM = require('../shared/callmedia');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const track = (kind) => ({ kind, stop() { this.stopped = true; } });
const err = (name) => Object.assign(new Error(name), { name });

test('joining again right after leaving waits for a microphone and camera that are still being let go', async () => {
  let calls = 0;
  const md = { async getUserMedia(c) {
    calls++;
    if (calls <= 2) throw err('NotReadableError'); // both devices still held by the call just left
    const t = [];
    if (c.audio) t.push(track('audio'));
    if (c.video) t.push(track('video'));
    return { getTracks: () => t, getAudioTracks: () => t.filter((x) => x.kind === 'audio'), getVideoTracks: () => t.filter((x) => x.kind === 'video') };
  } };
  const r = await CM.acquire(md, { video: true, sleep: async () => {} });
  assert.ok(r.audio, 'microphone');
  assert.ok(r.video, 'camera');
  assert.equal(r.notice, '');
});

test('a microphone that stays busy still lets you join, listening only', async () => {
  const md = { async getUserMedia() { throw err('NotReadableError'); } };
  const r = await CM.acquire(md, { video: false, sleep: async () => {} });
  assert.equal(r.audio, null);
  assert.match(r.notice, /listening only/);
});

test('the in-app call uses the shared device helper and joins without a microphone', () => {
  const src = read('public/js/huddle.js');
  assert.match(src, /CM\.acquire\(navigator\.mediaDevices/);
  assert.match(src, /CM\.receiveSlots\(pc, C\.stream\)/);
  const idx = read('public/index.html');
  assert.ok(idx.indexOf('/shared/callmedia.js') > 0 && idx.indexOf('/shared/callmedia.js') < idx.indexOf('/js/huddle.js'), 'callmedia.js loads before huddle.js');
  assert.match(read('public/sw.js'), /'\/shared\/callmedia\.js'/);
});

test('leaving always clears the call, so a failed step never blocks joining again', () => {
  const src = read('public/js/huddle.js');
  const leave = src.slice(src.indexOf('    async leave() {'), src.indexOf('\n    },', src.indexOf('    async leave() {')));
  assert.match(leave, /const step = \(f\) => \{ try \{/);
  assert.match(leave, /if \(C === c\) C = null;/);
  assert.doesNotMatch(leave, /C\.offs\.forEach\(\(f\) => f\(\)\); C\.el\.remove\(\); C = null;/);
  // a call view that is gone is not treated as the call you are in
  assert.match(src, /if \(C && C\.cid === cid && C\.el && C\.el\.isConnected\)/);
});

test('a channel with a call you are not in shows a Join call button', () => {
  const src = read('public/js/huddle.js');
  assert.match(src, /'data-joincall': ''/);
  assert.match(src, /current\(\) \{ return C && C\.el && C\.el\.isConnected \? C\.cid : null; \}/);
});
