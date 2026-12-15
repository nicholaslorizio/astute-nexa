'use strict';
// Joining a call when the microphone or camera won't start (shared/callmedia.js, used by public/js/guest-call.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CM = require('../shared/callmedia');

const err = (name) => Object.assign(new Error(name), { name });
let ids = 0;
function track(kind, label = kind) { return { id: `t${++ids}`, kind, label, stopped: false, stop() { this.stopped = true; } }; }
function stream(tracks) {
  return { getTracks: () => tracks.slice(), getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'), getVideoTracks: () => tracks.filter((t) => t.kind === 'video') };
}
// A fake device list. Each entry says how getUserMedia answers for that device: 'ok' or an error name,
// or a list of answers in order (to show a device that frees up on the second try).
function devices({ audio = 'ok', video = 'ok' } = {}) {
  const left = { audio: [].concat(audio), video: [].concat(video) };
  const next = (k) => (left[k].length > 1 ? left[k].shift() : left[k][0]);
  const calls = [];
  const live = [];
  return {
    calls, live,
    async getUserMedia(c) {
      calls.push(c);
      const kinds = ['audio', 'video'].filter((k) => c[k]);
      const answers = kinds.map((k) => [k, next(k)]);
      const bad = answers.find(([, a]) => a !== 'ok');
      if (bad) throw err(bad[1]);
      const ts = kinds.map((k) => track(k));
      live.push(...ts);
      return stream(ts);
    },
    async enumerateDevices() {
      return [{ kind: 'audioinput', deviceId: 'default', label: '' }, { kind: 'audioinput', deviceId: 'usb', label: 'USB headset' }, { kind: 'videoinput', deviceId: 'cam', label: 'Camera' }, { kind: 'audiooutput', deviceId: 'spk', label: 'Speakers' }];
    },
  };
}
const quick = { sleep: async () => {} };

test('error names map to what went wrong', () => {
  assert.equal(CM.kindOf(err('NotReadableError')), 'busy');
  assert.equal(CM.kindOf(err('AbortError')), 'busy');
  assert.equal(CM.kindOf(err('NotAllowedError')), 'blocked');
  assert.equal(CM.kindOf(err('SecurityError')), 'blocked');
  assert.equal(CM.kindOf(err('NotFoundError')), 'missing');
  assert.equal(CM.kindOf(err('OverconstrainedError')), 'missing');
  assert.equal(CM.kindOf(err('TypeError')), 'other');
  assert.equal(CM.kindOf(null), 'other');
});

test('messages fit any device and say what to do', () => {
  for (const kind of ['busy', 'blocked', 'missing', 'other']) {
    for (const d of ['microphone', 'camera']) {
      const m = CM.message(kind, d);
      assert.doesNotMatch(m, /\bphone's\b|your phone|\bphone could\b/i, `${kind} ${d}: ${m}`);
      assert.match(m, new RegExp(d));
    }
  }
  assert.equal(CM.message('busy', 'microphone'), 'Your microphone is being used by another app. Close it and try again.');
});

test('everything works: one request for both devices', async () => {
  const md = devices();
  const r = await CM.acquire(md, { video: true, ...quick });
  assert.ok(r.audio && r.video);
  assert.equal(r.notice, '');
  assert.equal(md.calls.length, 1);
});

test('a laptop whose camera is busy in another app joins with sound only', async () => {
  const md = devices({ video: 'NotReadableError' });
  const r = await CM.acquire(md, { video: true, ...quick });
  assert.ok(r.audio);
  assert.equal(r.video, null);
  assert.equal(r.camKind, 'busy');
  assert.match(r.notice, /camera is being used by another app/);
  assert.match(r.notice, /sound only/);
  assert.doesNotMatch(r.notice, /microphone/, 'the microphone is fine, so it is not blamed');
});

test('a busy microphone no longer stops the call: camera only, and the message names the microphone', async () => {
  const md = devices({ audio: 'NotReadableError' });
  const r = await CM.acquire(md, { video: true, ...quick });
  assert.equal(r.audio, null);
  assert.ok(r.video);
  assert.equal(r.micKind, 'busy');
  assert.match(r.notice, /^Your microphone is being used by another app\. Close it and try again\./);
  assert.match(r.notice, /camera only/);
  assert.doesNotMatch(r.notice, /\bphone\b/i);
});

test('a microphone that frees up a moment later is picked up on the one retry', async () => {
  const md = devices({ audio: ['NotReadableError', 'ok'] });
  const waits = [];
  const r = await CM.acquire(md, { video: false, sleep: async (ms) => { waits.push(ms); } });
  assert.ok(r.audio);
  assert.equal(r.notice, '');
  assert.equal(waits.length, 1, 'waited once before trying again');
});

test('it retries a busy device once, not forever', async () => {
  const md = devices({ audio: 'NotReadableError' });
  const r = await CM.acquire(md, { video: false, ...quick });
  assert.equal(r.audio, null);
  assert.equal(md.calls.length, 2);
});

test('a blocked microphone is not retried, and the person still joins listening only', async () => {
  const md = devices({ audio: 'NotAllowedError', video: 'NotAllowedError' });
  const r = await CM.acquire(md, { video: true, ...quick });
  assert.equal(r.audio, null);
  assert.equal(r.video, null);
  assert.equal(md.calls.length, 3, 'both together, then the microphone once and the camera once');
  assert.match(r.notice, /blocked the microphone/);
  assert.match(r.notice, /listening only/);
});

test('no camera at all: sound only, without a scary camera message', async () => {
  const md = devices({ video: 'NotFoundError' });
  const r = await CM.acquire(md, { video: true, ...quick });
  assert.equal(r.notice, 'No camera was found, so you joined with sound only.');
});

test('"Join with sound only" never asks for the camera', async () => {
  const md = devices();
  const r = await CM.acquire(md, { video: false, ...quick });
  assert.ok(r.audio);
  assert.equal(r.video, null);
  assert.ok(md.calls.every((c) => !c.video));
});

test('a chosen microphone is asked for by its device id', async () => {
  const md = devices();
  await CM.acquire(md, { video: false, micId: 'usb', ...quick });
  assert.deepEqual(md.calls[0].audio.deviceId, { exact: 'usb' });
  assert.equal(md.calls[0].audio.echoCancellation, true);
});

test('getTrack keeps only the track asked for and stops any other', async () => {
  const md = {
    async getUserMedia() { this.extra = track('video'); return stream([this.extra, track('audio')]); },
  };
  const r = await CM.getTrack(md, 'audio', true, quick);
  assert.equal(r.track.kind, 'audio');
  assert.equal(md.extra.stopped, true);
});

test('microphones lists audio inputs only, with a name even before permission', async () => {
  const list = await CM.microphones(devices());
  assert.deepEqual(list, [{ id: 'default', label: 'Microphone 1' }, { id: 'usb', label: 'USB headset' }]);
  assert.deepEqual(await CM.microphones({ enumerateDevices: async () => { throw err('NotSupportedError'); } }), []);
});

test('cameras and speakers list their own kind, with a name even before permission', async () => {
  assert.deepEqual(await CM.cameras(devices()), [{ id: 'cam', label: 'Camera' }]);
  assert.deepEqual(await CM.speakers(devices()), [{ id: 'spk', label: 'Speakers' }]);
  const blank = { enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'a', label: '' }, { kind: 'videoinput', deviceId: 'b', label: '' }] };
  assert.deepEqual(await CM.cameras(blank), [{ id: 'a', label: 'Camera 1' }, { id: 'b', label: 'Camera 2' }]);
});

test('a chosen camera is asked for by its device id, and no camera means the front one', () => {
  assert.equal(CM.videoConstraints(null), CM.CAMERA);
  const c = CM.videoConstraints('usbcam');
  assert.deepEqual(c.deviceId, { exact: 'usbcam' });
  assert.equal(c.facingMode, undefined);
  assert.deepEqual(c.width, CM.CAMERA.width);
});

test('a chosen camera or microphone that was unplugged falls back to the default one', async () => {
  const calls = [];
  const md = {
    async getUserMedia(c) {
      calls.push(c);
      for (const k of ['audio', 'video']) if (c[k] && c[k].deviceId) throw err('OverconstrainedError');
      return stream(['audio', 'video'].filter((k) => c[k]).map((k) => track(k)));
    },
  };
  const r = await CM.acquire(md, { video: true, micId: 'gone-mic', camId: 'gone-cam', ...quick });
  assert.ok(r.audio && r.video);
  assert.equal(r.notice, '');
  assert.equal(calls.at(-1).video, CM.CAMERA);
});

function fakePc() {
  const trs = [];
  return {
    trs,
    addTransceiver(kind, init) {
      const tr = { direction: init.direction, stopped: false, receiver: { track: { kind } }, sender: { track: null, async replaceTrack(t) { this.track = t; } } };
      trs.push(tr); return tr;
    },
    getTransceivers() { return trs; },
    addTrack(t) { const tr = this.addTransceiver(t.kind, { direction: 'sendrecv' }); tr.sender.track = t; tr.added = true; return tr.sender; },
  };
}

test('someone listening only still receives sound and video from the others', () => {
  const pc = fakePc();
  CM.receiveSlots(pc, stream([]));
  assert.deepEqual(pc.trs.map((t) => [t.receiver.track.kind, t.direction]), [['audio', 'recvonly'], ['video', 'recvonly']]);
  const pc2 = fakePc();
  CM.receiveSlots(pc2, stream([track('audio')]));
  assert.deepEqual(pc2.trs.map((t) => t.receiver.track.kind), ['video'], 'sound only still asks to see the others');
});

test('turning the microphone on later reuses the receive-only slot', async () => {
  const pc = fakePc();
  CM.receiveSlots(pc, stream([]));
  const mic = track('audio');
  await CM.attachTrack(pc, mic, stream([mic]));
  assert.equal(pc.trs.length, 2, 'no extra slot');
  const a = pc.trs.find((t) => t.receiver.track.kind === 'audio');
  assert.equal(a.direction, 'sendrecv');
  assert.equal(a.sender.track, mic);
});

test('with no free slot, attachTrack adds the track', async () => {
  const pc = fakePc();
  const cam = track('video');
  await CM.attachTrack(pc, cam, stream([cam]));
  assert.equal(pc.trs.length, 1);
  assert.equal(pc.trs[0].added, true);
});

test('the guest call page says nothing about a phone when a laptop has the problem', () => {
  const pub = path.join(__dirname, '..', 'public');
  const js = fs.readFileSync(path.join(pub, 'js', 'guest-call.js'), 'utf8');
  const html = fs.readFileSync(path.join(pub, 'call.html'), 'utf8');
  assert.doesNotMatch(js, /Your phone (could|would) not/);
  assert.doesNotMatch(html, /Your phone will ask/);
  assert.ok(html.indexOf('callmedia.js') < html.indexOf('guest-call.js'), 'the helper loads before the page script');
  assert.match(html, /id="c-mics"/);
});
