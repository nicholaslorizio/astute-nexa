'use strict';
// Huddle calls: changing the microphone, camera and speaker; a call shown beside a remote screen; and
// calling someone by hovering over their name. The server side of ringing is in calls.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const js = read('public/js/huddle.js');
const body = (name) => js.slice(js.indexOf(`    ${name}`), js.indexOf('\n    },', js.indexOf(`    ${name}`)));

test('the call bar and the channel menu open the microphone, camera and speaker picker', () => {
  assert.match(js, /shareB, btn\('settings', 'Microphone, camera and speaker', \(\) => this\.devices\(\)\)/);
  assert.match(js, /\{ label: 'Microphone, camera and speaker', icon: 'settings', onClick: \(\) => Nexa\.call\.devices\(\) \}/);
});

test('the devices you picked are used when you join, and kept on this device', () => {
  assert.match(js, /CM\.acquire\(navigator\.mediaDevices, \{ video: !!video, micId: d\.mic, camId: d\.cam \}\)/);
  assert.match(js, /const DEV_KEY = 'nexa\.callDevices';/);
});

test('changing the microphone in a call swaps the track everyone hears, without calling again', () => {
  const f = body('async switchMic(');
  assert.match(f, /p\.pc\.getSenders\(\)\.find\(\(x\) => x\.track === old\)/);
  assert.match(f, /snd\.replaceTrack\(t\)/);
  assert.match(f, /t\.enabled = !c\.muted;/, 'a muted call stays muted');
  assert.match(f, /old\.stop\(\)/);
});

test('changing the camera while sharing your screen keeps showing the screen', () => {
  const f = body('async switchCam(');
  assert.match(f, /if \(!c\.screen\) for \(const p of c\.peers\.values\(\)\)/);
  assert.match(f, /t\.enabled = c\.video;/, 'a camera that is off stays off');
});

test('an unplugged headset falls back to the default device, and comes back when plugged in again', () => {
  assert.match(js, /t\.addEventListener\('ended'/);
  assert.match(js, /navigator\.mediaDevices\.addEventListener\('devicechange', onDev\)/);
});

test('a call can sit inside another window, and tells it when it changes', () => {
  const f = body('dock(');
  assert.match(f, /C\.el\.classList\.add\('docked'\); target\.append\(C\.el\)/);
  assert.match(js, /new CustomEvent\('nexa:call', \{ detail: this\.info\(\) \}\)/);
  assert.match(read('public/css/nexa.css'), /\.call\.docked \{ position: relative;/);
});

test('a person\'s picture and name carry their id, so hovering offers a call', () => {
  assert.match(read('public/js/core.js'), /'data-uid': user\.id && user\.id !== 'nexa' && !user\.agent \? user\.id : null/);
  assert.match(js, /h\('span', \{ class: 'who', 'data-uid'/);
  assert.match(read('public/js/shell.js'), /onclick: \(\) => Nexa\.call\.to\(u\.id, false\) \}, icon\('phone', 14\), 'Call'\)/);
  assert.match(js, /matchMedia\('\(hover: hover\) and \(pointer: fine\)'\)/, 'only where there is a mouse');
  assert.match(js, /Nexa\.call\.to\(u\.id, true\)/);
});

test('being rung stops on answer, decline, another device, the caller hanging up, or after 30 seconds', () => {
  assert.match(js, /const RING_MS = 30000;/);
  assert.match(js, /Nexa\.rt\.on\('call\.here', \(m\) => ringStop\(m\.channel_id\)\)/);
  assert.match(js, /Nexa\.rt\.send\(\{ t: 'call\.decline', channel_id: cid \}\)/);
  assert.match(js, /Notification\.permission === 'granted'/, 'never asks for notification permission itself');
  assert.doesNotMatch(js, /Notification\.requestPermission/);
});
