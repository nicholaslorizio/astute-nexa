'use strict';
// The app shell: every script, style and font the pages and the service worker name is shipped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.join(__dirname, '..', 'public');
const shipped = (p) => fs.existsSync(path.join(p.startsWith('/shared/') ? path.join(__dirname, '..') : pub, p));

test('index.html and the service worker only name files that exist', () => {
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="(\/(?:js|css|shared)\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.includes('/js/pro.js') && refs.includes('/shared/fonts.js') && refs.includes('/css/fonts.css'));
  for (const r of refs) assert.ok(shipped(r), r);
  const sw = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8');
  const names = /\.\.\.\[([^\]]+)\]\.map/.exec(sw)[1].match(/'([\w-]+)'/g).map((s) => `/js/${s.slice(1, -1)}.js`);
  for (const n of names) assert.ok(shipped(n), n);
  // pro.js comes right after core.js, before the apps that use it
  assert.ok(refs.indexOf('/js/pro.js') === refs.indexOf('/js/core.js') + 1);
});

test('every font in fonts.css is shipped with its license', () => {
  const css = fs.readFileSync(path.join(pub, 'css', 'fonts.css'), 'utf8');
  const files = [...css.matchAll(/url\('(\/fonts\/[^']+)'\)/g)].map((m) => m[1]);
  assert.ok(files.length >= 11);
  for (const f of files) assert.ok(fs.existsSync(path.join(pub, f)), f);
  const { FONTS } = require('../shared/fonts');
  for (const f of FONTS) assert.match(css, new RegExp(`font-family: '${f.name}'`), f.name);
  assert.ok(fs.readdirSync(path.join(pub, 'fonts', 'licenses')).length >= 1);
});
