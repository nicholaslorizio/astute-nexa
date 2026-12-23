'use strict';
// The start page and the sign-in screens on a phone: the Astute Nexa logo and name sit at the top of the card,
// the page scrolls as a whole (not inside a fixed box the browser's toolbars cover), fields use 16px text so
// iPhones don't zoom in on a tap, and the two plans stack. Desktop keeps its two-column layout.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
// the body of the first @media block whose condition matches
function media(css, cond) {
  css = noComments(css);
  const at = css.indexOf(cond);
  assert.ok(at >= 0, `has a ${cond} block`);
  const open = css.indexOf('{', at);
  let depth = 1, j = open + 1;
  while (depth) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++; }
  return css.slice(open + 1, j - 1);
}

test('phones get the logo at the top, page scrolling and 16px fields', () => {
  const css = read('public/css/nexa.css');
  assert.match(noComments(css), /\.auth-brand\s*\{\s*display:\s*none;/, 'the top logo is hidden on desktop, where the banner shows it');
  const phone = media(css, '@media (max-width: 600px) {\n  html:has(.auth)');
  assert.match(phone, /\.auth-brand\s*\{[^}]*display:\s*flex/);
  assert.match(phone, /\.auth\s*\{[^}]*position:\s*static/);
  assert.match(phone, /body:has\(\.auth\)\s*\{[^}]*overflow:\s*auto/);
  assert.match(phone, /\.auth \.input[^{]*\{[^}]*font-size:\s*16px/);
  assert.match(phone, /\.auth-card\s*\{[^}]*order:\s*-1/);
});

test('the start page and the in-app sign-in both carry the top logo', () => {
  const html = read('cloud-web/index.html');
  const card = html.indexOf('<div class="auth-card">');
  assert.ok(card > 0);
  assert.match(html.slice(card, card + 300), /class="auth-brand"[^>]*><img src="\/icons\/icon\.svg"/);
  assert.match(media(html, '@media (max-width: 600px)'), /\.plans\s*\{\s*grid-template-columns:\s*1fr;/);
  assert.match(read('public/js/auth.js'), /class: 'auth-brand' \}, logo\(/);
});
