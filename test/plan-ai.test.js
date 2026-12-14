'use strict';
// Writing help turns on for a Pro workspace when the server has a key, or when an add-on says this workspace has its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlan } = require('../server/plan');

function planWith(aiReady, plan = 'pro') {
  const meta = { plan };
  return createPlan({ getMeta: (k) => meta[k], setMeta: (k, v) => { meta[k] = v; }, enforced: true, proFeatures: ['ai'], aiReady });
}

test('aiReady can be a flag or a function checked each time', () => {
  assert.equal(planWith(true).features().ai, true);
  assert.equal(planWith(false).features().ai, false);
  let own = false;
  const p = planWith(() => own);
  assert.equal(p.features().ai, false);
  own = true;
  assert.equal(p.features().ai, true, 'a workspace that adds its own key gets writing help without a restart');
  assert.equal(p.features().aiReady, true);
  assert.equal(planWith(() => true, 'free').features().ai, false, 'writing help stays on Pro');
});

test('chat and event notes ask the add-on for an AI button, and the plain build has none', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const pro = read('public/js/pro.js');
  assert.match(pro, /function aiButton\(\) \{ return null; \}/);
  assert.match(pro, /function aiBox\(ta\) \{ return ta; \}/);
  assert.match(read('public/js/huddle.js'), /Nexa\.pro\.aiButton\(ta, /);
  assert.match(read('public/js/cadence.js'), /Nexa\.pro\.aiBox\(desc, /);
});
