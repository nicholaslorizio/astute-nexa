'use strict';
// Huddle calls: End call and every other button stay in view in any window size, and backgrounds (blur or a photo).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const js = fs.readFileSync(path.join(__dirname, '../public/js/huddle.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../public/css/nexa.css'), 'utf8');
const bgJs = fs.readFileSync(path.join(__dirname, '../shared/callbg.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const rule = (sel) => { const m = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}')); return m ? m[1] : ''; };

test('the call has a red End call button with words, in the bar with every other control', () => {
  assert.match(js, /class: 'btn leave', title: 'End the call for you', 'aria-label': 'End call'[^\n]*icon\('hangup', 18\), 'End call'\)/);
  assert.doesNotMatch(js, /icon\('phone', 18\), 'Leave'\)/);
  assert.match(rule('.call-bar .btn.leave'), /background: var\(--bad\)/);
});

test('a big picture can never push the buttons out of sight', () => {
  assert.match(rule('.call'), /overflow: hidden/);
  assert.match(css, /\.call > \.row, \.call > \.notes-bar, \.call-bar \{ flex: none; \}/, 'the top line and the bar never shrink');
  const grid = rule('.call-grid');
  assert.match(grid, /min-height: 0/, 'the pictures shrink to fit');
  assert.match(grid, /overflow-y: auto/, 'many pictures scroll instead of covering the bar');
  assert.match(grid, /align-content: safe center/);
  assert.match(rule('.call-grid .tile'), /100dvh - var\(--top\)/, 'one picture alone fits the window height');
});

test('every control stays when minimized and on phones, as icons, and End call keeps its words on a phone', () => {
  assert.doesNotMatch(css, /aria-label="Raise hand"\] \{ display: none/);
  assert.match(rule('.call.mini .call-bar .btn'), /font-size: 0/);
  assert.match(css, /\.call-bar \.btn:not\(\.leave\) \{ font-size: 0;/);
  assert.doesNotMatch(css, /\.call\.mini (?!\.cc)[^{]*\{[^}]*display: none/, 'nothing in the call is hidden when it is small, apart from the chat');
});

test('the Minimize button turns into Maximize, so you can always get the full call back', () => {
  assert.match(js, /C\.minB\.textContent = on \? 'Maximize' : 'Minimize'/);
  assert.match(js, /onclick: \(\) => this\.mini\(!C\.el\.classList\.contains\('mini'\)\)/);
});

test('backgrounds: none, blur and three photos, kept short', () => {
  const bg = require('../shared/callbg.js');
  assert.deepStrictEqual(bg.CHOICES.map((c) => c.id), ['none', 'blur', 'ski-chalet', 'beach', 'sahara']);
  for (const c of bg.CHOICES.filter((x) => x.image)) {
    const file = path.join(__dirname, '../public', c.image);
    assert.ok(fs.existsSync(file), `${c.image} is in the repo`);
    assert.ok(fs.statSync(file).size < 600 * 1024, `${c.image} is small enough to load fast`);
  }
  assert.strictEqual(bg.find('nope').id, 'none');
  assert.match(js, /C\.bgB = h\('button', \{ class: 'btn bg-btn'[^\n]*'Background'\)\)/, 'a Background button in the call bar');
  assert.match(js, /if \(BG && BG\.saved\(\) !== 'none'\) this\.setBackground\(BG\.saved\(\), true\);/, 'your last background comes back on the next call');
  assert.match(page, /<script src="\/shared\/callbg\.js"><\/script>/);
  assert.match(bgJs, /const VENDOR = '\/vendor\/mediapipe';/, 'the model is served from Nexa itself, not another site');
  assert.doesNotMatch(bgJs, /https?:\/\//, 'nothing is loaded from another site');
});

test('the server hands out the background model files, and the page may run them', async () => {
  const srv = await require('./helpers').startServer();
  const get = (p) => fetch(srv.base + p).then(async (r) => { await r.arrayBuffer(); return { statusCode: r.status, headers: Object.fromEntries(r.headers) }; });
  try {
    const wasm = await get('/vendor/mediapipe/wasm/vision_wasm_internal.wasm');
    assert.strictEqual(wasm.statusCode, 200);
    assert.match(wasm.headers['content-type'], /application\/wasm/);
    assert.match(wasm.headers['content-security-policy'], /script-src 'self' 'wasm-unsafe-eval'/);
    assert.strictEqual((await get('/vendor/mediapipe/vision_bundle.mjs')).statusCode, 200);
    assert.strictEqual((await get('/vendor/mediapipe/selfie_segmenter.tflite')).statusCode, 200);
    assert.notStrictEqual((await get('/vendor/mediapipe/package.json')).statusCode, 200, 'only the files the call needs');
    assert.notStrictEqual((await get('/vendor/mediapipe/wasm/..%2f..%2fpackage.json')).statusCode, 200);
  } finally { await srv.stop(); }
});
