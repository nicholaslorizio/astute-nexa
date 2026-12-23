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

test('the phone-only top row is hidden on a computer and shown on a phone', () => {
  assert.match(html, /\.auth-top\s*\{\s*display:\s*none;\s*\}/);
  const phone = html.slice(html.indexOf('@media (max-width: 600px)'));
  assert.match(phone, /\.auth-top\s*\{[^}]*display:\s*flex/);
});
