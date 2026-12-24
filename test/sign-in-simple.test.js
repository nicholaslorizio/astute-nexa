'use strict';
// The second step at sign-in is as simple as we can make it: when email works for this account, Nexa emails the code
// as soon as the screen opens, the screen says where it went and what to do if it doesn't arrive, and backup codes are
// folded away and explained, so nobody waits for a "backup code" that is never sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const auth = fs.readFileSync(path.join(__dirname, '..', 'public/js/auth.js'), 'utf8');
const twoStep = auth.slice(auth.indexOf('twoStep(ticket, methods) {'), auth.indexOf('    forgot(email) {'));

test('the emailed code is sent when the screen opens, with no button to find first', () => {
  assert.match(twoStep, /if \(m\.email\) emailCode\(\);/);
  assert.match(twoStep, /'Check your email'/);
  assert.match(twoStep, /We emailed a 6-digit code to /);
});

test('the screen says what to do when the email does not come', () => {
  assert.match(twoStep, /Check your spam or junk folder/);
  assert.match(twoStep, /'Send a new code'/);
});

test('backup codes are explained and folded away while a code is emailed', () => {
  assert.match(twoStep, /They are never emailed or texted/);
  assert.match(twoStep, /display: m\.email \? 'none' : ''/);
  assert.match(twoStep, /'Use a backup code'/);
});

test('a phone approval stays available as a second choice', () => {
  assert.match(twoStep, /'Approve on my phone instead'/);
});
