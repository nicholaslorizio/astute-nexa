'use strict';
// Share screen in a Huddle call: a labeled button everyone can find, and an Invite button that says what it does.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const js = fs.readFileSync(path.join(__dirname, '../public/js/huddle.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../public/css/nexa.css'), 'utf8');

test('the call bar has a Share screen button with words, and it says Stop sharing while sharing', () => {
  assert.match(js, /class: 'btn share-screen'[^\n]*'Share screen'\)\)/, 'the button shows the words Share screen');
  assert.match(js, /h\('div', \{ class: 'call-bar' \}, micB, camB, shareB,/, 'always in the bar, not only when the browser can share');
  assert.match(js, /C\.shareL\.textContent = 'Stop sharing'/);
  assert.match(js, /C\.shareL\.textContent = 'Share screen'/);
  assert.match(js, /works from Nexa in a computer browser/, 'a phone gets a reason instead of a missing button');
});

test('the invite button is called Invite, so it is not mixed up with sharing a screen', () => {
  assert.match(js, /class: 'btn invite'[^\n]*'Invite'\)/);
  assert.doesNotMatch(js, /icon\('share', 18\), 'Share'\)/);
});

test('buttons that are on look on in the call bar', () => {
  assert.match(css, /\.call-bar \.btn\.on \{[^}]*background: var\(--brand\)/);
  assert.match(css, /\.call-bar \.btn\.share-screen \{ padding: 0 16px; gap: 6px; \}/);
});
