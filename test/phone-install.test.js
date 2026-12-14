'use strict';
// Phones: Nexa installs from the browser to the home screen, and the service worker never stores anyone's data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the manifest names Nexa, opens full screen and lists icons that exist', () => {
  const m = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(m.short_name, 'Nexa');
  assert.equal(m.display, 'standalone');
  assert.equal(m.id, '/');
  assert.ok(m.start_url.startsWith('/'));
  const sizes = m.icons.map((i) => i.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  for (const i of m.icons) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', i.src)), i.src);
});

test('the app and the start page carry the home screen tags for iPhone and Android', () => {
  for (const f of ['public/index.html', 'cloud-web/index.html']) {
    const html = read(f);
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/, f);
    assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/, f);
    assert.match(html, /name="mobile-web-app-capable" content="yes"/, f);
    assert.match(html, /rel="apple-touch-icon"[^>]*href="\/icons\/icon-192\.png"/, f);
  }
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'offline.html')));
});

test('the service worker caches only the shared app files, never pages, data or sign-in', () => {
  const sw = read('public/sw.js');
  const shell = /const SHELL = \[([^\]]+)\]/.exec(sw)[1];
  assert.doesNotMatch(shell, /'\/'/); // the bare address can redirect to the start page, so it is never stored
  assert.doesNotMatch(shell, /\/api|\/dav|\/s\/|\/w\/|\/sso|\/cloud/);
  assert.match(sw, /\/\^\\\/\(api\|dav\|s\|ws\|w\|sso\|cloud\|call\)/);
  assert.match(sw, /mode === 'navigate'.*caches\.match\(OFFLINE\)/); // pages come live; offline shows the plain page
  assert.match(sw, /if \(!SHELL\.includes\(u\.pathname\)\) return;/);
  assert.match(sw, /!r\.redirected/);
  // the offline page holds no workspace data and loads no app scripts
  const off = read('public/offline.html');
  assert.doesNotMatch(off, /<script|onclick=|\/api\//); // the app's security rules block inline scripts
});

test('the home screen hint shows on phones only, with steps for iPhone and Android', () => {
  const js = read('public/js/shell.js');
  assert.match(js, /onPhone\(\) && !standalone\(\) && !sessionStorageGet\('hide-install'\)/);
  assert.match(js, /Add to Home Screen/);
  assert.match(js, /Install app/);
  assert.doesNotMatch(js, /dock/i);
});
