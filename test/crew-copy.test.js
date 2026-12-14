'use strict';
// Home and sign-up copy call a group of members a crew, not a team (see server/crews.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('home and sign-up copy say crew, not team', () => {
  const files = ['public/js/shell.js', 'public/js/auth.js', 'public/js/core.js', 'public/js/admin.js', 'server/app.js', 'server/seed.js', 'server/plan.js'];
  for (const f of files) {
    const s = read(f);
    for (const w of [/bring your team/i, /team link/i, /team chat/i, /’s team'/, /your team needs/i, /invite your team/i, /a teammate/i]) assert.doesNotMatch(s, w, `${f}: ${w}`);
  }
  assert.match(read('public/js/shell.js'), /'Bring your crew'/);
  assert.match(read('public/js/auth.js'), /’s crew'/);
});
