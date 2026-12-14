'use strict';
// Every member, not only admins, reaches two-step sign-in from their own account menu, and pages that need it
// (Books) can open the QR code or phone setup in place.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the account menu has Two-step sign-in for everyone', () => {
  const s = read('public/js/shell.js');
  const menu = s.slice(s.indexOf('function accountMenu'), s.indexOf('function profile'));
  const item = menu.split('\n').find((l) => l.includes("'Two-step sign-in'"));
  assert.ok(item, 'menu item');
  assert.doesNotMatch(item, /role/, 'not limited by role');
  assert.match(item, /twoStepPanel/);
});

test('pages can open each way of setting it up in place', () => {
  const s = read('public/js/shell.js');
  for (const name of ['twoStepPanel', 'twoStepApp', 'twoStepPhone', 'twoStepOn']) assert.match(s, new RegExp(`Nexa\\.${name} = `), name);
  assert.match(read('public/js/admin.js'), /Nexa\.twoStepPanel\(reload\)/);
});

test('help text points to the account menu, not Your profile', () => {
  for (const f of ['public/js/shell.js', 'server/two-step.js', 'server/sign-in-rules.js']) {
    assert.doesNotMatch(read(f), /(in|from|under) Your profile/, f);
  }
});
