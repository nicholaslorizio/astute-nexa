'use strict';
// The startup log names mail settings that are half set or misspelled.
const test = require('node:test');
const assert = require('node:assert/strict');
const { settingWarnings, servicesFromEnv } = require('../server/index');

test('a misspelled inbound secret is named, and receiving stays off', () => {
  const env = { NEXA_INBOUND_ADDRESS: 'abc@cloudmailin.net', NEXA_INBOUND_SECRE: 'x'.repeat(20) };
  assert.equal(servicesFromEnv(env).inbound, null);
  assert.deepEqual(settingWarnings(env), [
    'Outside email: receiving stays off because NEXA_INBOUND_SECRET is missing or empty.',
    "Setting NEXA_INBOUND_SECRE isn't one Nexa reads. Did you mean NEXA_INBOUND_SECRET?",
  ]);
});

test('correct settings give no warnings', () => {
  assert.deepEqual(settingWarnings({ NEXA_INBOUND_ADDRESS: 'abc@cloudmailin.net', NEXA_INBOUND_SECRET: 'x'.repeat(20), NEXA_MAIL_FROM: 'a@b.c', NEXA_BREVO_API_KEY: 'k', NEXA_INBOUND_PER_DAY: '50' }), []);
  assert.deepEqual(settingWarnings({}), []);
});

test('other near misses are caught', () => {
  assert.match(settingWarnings({ NEXA_MAIL_FORM: 'a@b.c' })[0], /Did you mean NEXA_MAIL_FROM/);
  assert.match(settingWarnings({ NEXA_INBOUND_ADRESS: 'a@b.c', NEXA_INBOUND_SECRET: 'x'.repeat(20) }).join(' '), /NEXA_INBOUND_ADDRESS is missing.*Did you mean NEXA_INBOUND_ADDRESS/);
});
