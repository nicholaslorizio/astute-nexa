'use strict';
// The start page links to the referral program (/referrals) and the partner program (/partners):
// in the banner's logo row on a computer, beside the card's logo on a phone, and in the card's footer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'cloud-web', 'index.html'), 'utf8');

test('start page links to Referrals and Partners in the top row, on phones and in the footer', () => {
  const hero = html.match(/<div class="row auth-logo"[\s\S]*?<\/div>/)[0];
  assert.match(hero, /<a href="\/referrals">Referrals<\/a>/);
  assert.match(hero, /<a href="\/partners">Partners<\/a>/);
  const phoneTop = html.match(/<div class="auth-top">[\s\S]*?<\/div>/)[0];
  assert.match(phoneTop, /class="auth-brand"/);
  assert.match(phoneTop, /<a href="\/referrals">Referrals<\/a>[\s\S]*<a href="\/partners">Partners<\/a>/);
  const foot = [...html.matchAll(/<p class="auth-foot">[^\n]*Privacy[^\n]*<\/p>/g)].pop()[0];
  assert.match(foot, /<a href="\/referrals">Referrals<\/a> · <a href="\/partners">Partners<\/a>/);
  assert.doesNotMatch(html, /[Rr]eseller/);
});

test('the phone-only top row is hidden on a computer and shown on a phone (shared styles in nexa.css)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'nexa.css'), 'utf8');
  assert.match(css, /\.auth-top\s*\{\s*display:\s*none;\s*\}/);
  const phone = css.slice(css.indexOf('@media (max-width: 600px) {\n  html:has(.auth)'));
  assert.match(phone.slice(0, phone.indexOf('\n}')), /\.auth-top\s*\{[^}]*display:\s*flex/);
});

test('the workspace sign-in screens link to Referrals and Partners on the hosted cloud', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'auth.js'), 'utf8');
  assert.match(js, /const programs = \(\) => \(Nexa\.state\.cloud \? h\('nav', \{ class: 'auth-nav'/);
  assert.match(js, /h\('a', \{ href: '\/referrals' \}, 'Referrals'\)/);
  assert.match(js, /h\('a', \{ href: '\/partners' \}, 'Partners'\)/);
  assert.match(js, /'Astute Nexa'\), programs\(\)\)/, 'in the banner logo row');
  assert.match(js, /class: 'auth-top' \}[^\n]*programs\(\)\)/, 'beside the card logo on a phone');
  assert.match(js, /'Contact'\), ' · ', h\('a', \{ href: '\/referrals' \}, 'Referrals'\), ' · ', h\('a', \{ href: '\/partners' \}, 'Partners'\)/, 'in the footer');
});
