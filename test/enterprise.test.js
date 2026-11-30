'use strict';
// Enterprise: per-seat checkout for a seat count the owner picks, a setup alert to the person who runs the server,
// Pro limits until the server marks the workspace set up, then Enterprise limits.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const B = require('../server/billing');
const { readyListFrom, isReadyHere, salesEmailFrom } = require('../server/enterprise');
const { servicesFromEnv } = require('../server/index');
const { startServer, setupOwner, addUser } = require('./helpers');

const WHSEC = 'whsec_test_only_not_a_real_secret';

async function fakeStripe() {
  const calls = [];
  const subs = {};
  const s = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const params = Object.fromEntries(new URLSearchParams(body));
      calls.push({ method: req.method, path: req.url, params });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/checkout/sessions') return res.end(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.test/c/cs_test_1' }));
      const m = req.url.match(/^\/v1\/subscriptions\/([\w-]+)$/);
      if (m && subs[m[1]] !== undefined) {
        if (req.method === 'POST') subs[m[1]] = +params['items[0][quantity]'];
        return res.end(JSON.stringify({ id: m[1], items: { data: [{ id: 'si_' + m[1], quantity: subs[m[1]] }] } }));
      }
      res.statusCode = 404; res.end(JSON.stringify({ error: { message: 'No such route' } }));
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { calls, subs, base: 'http://127.0.0.1:' + s.address().port, stop: () => s.close() };
}
const config = (stripe, extra = {}) => ({ ...B.billingFromEnv({ STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, NEXA_ENTERPRISE_MIN_SEATS: '5', ...extra }), apiBase: stripe.base });
const event = (type, object) => JSON.stringify({ id: 'evt_' + Math.random().toString(36).slice(2), type, data: { object } });
const hook = (base, body) => fetch(base + '/billing/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': B.signForTest(WHSEC, body) }, body });
function fakeTransport() {
  const sent = [];
  return { sent, async sendMail(m) { sent.push(m); return { messageId: 'x' }; } };
}
const until = async (f) => { for (let i = 0; i < 50 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };

test('Enterprise settings and helpers', () => {
  const c = B.billingFromEnv({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
  assert.equal(c.enterpriseMinSeats, 25);
  assert.equal(c.enterprisePriceId, null);
  assert.equal(B.publicInfo(c).enterprise.priceCents, 1000, 'the Pro rate when no Enterprise price is set');
  const p = B.billingFromEnv({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x', NEXA_ENTERPRISE_PRICE_ID: 'price_ent', NEXA_ENTERPRISE_MIN_SEATS: '50' });
  assert.equal(p.enterprisePriceId, 'price_ent');
  assert.equal(p.enterpriseMinSeats, 50);
  assert.equal(B.publicInfo(p).enterprise.priceCents, null);
  assert.deepEqual(readyListFrom(' Acme, big-co  '), ['acme', 'big-co']);
  assert.equal(isReadyHere(['acme'], 'acme'), true);
  assert.equal(isReadyHere(['acme'], 'other'), false);
  assert.equal(isReadyHere(['1'], null), true);
  assert.equal(isReadyHere([], null), false);
  assert.equal(salesEmailFrom('a@b.example, c@d.example'), null);
  const svc = servicesFromEnv({ NEXA_SALES_EMAIL: ' sales@nexa.example ', NEXA_ENTERPRISE_READY: 'acme' });
  assert.equal(svc.salesEmail, 'sales@nexa.example');
  assert.deepEqual(svc.enterpriseReady, ['acme']);
  const ch = B.planChange(JSON.parse(event('checkout.session.completed', { mode: 'subscription', payment_status: 'paid', customer: 'cus_1', subscription: 'sub_1',
    metadata: { workspace: 'acme', per_seat: '1', enterprise: '1', committed_seats: '40' } })));
  assert.equal(ch.enterprise, true);
  assert.equal(ch.committed, 40);
});

test('Enterprise is offered only with card payments and a sales address', async (t) => {
  const stripe = await fakeStripe();
  t.after(() => stripe.stop());
  for (const [opts, offered] of [[{ billing: config(stripe) }, false], [{ salesEmail: 'sales@nexa.example' }, false], [{ billing: config(stripe), salesEmail: 'sales@nexa.example' }, true]]) {
    const srv = await startServer(opts);
    const owner = await setupOwner(srv);
    assert.equal((await owner.get('/api/settings')).body.enterprise.offered, offered);
    if (!offered && opts.billing) assert.equal((await owner.post('/api/billing/enterprise-checkout', { seats: 10 })).status, 404);
    await srv.stop();
  }
});

test('an owner buys Enterprise; it sets up, alerts, holds the seats and waits for the server to mark it ready', async (t) => {
  const stripe = await fakeStripe();
  const tr = fakeTransport();
  const srv = await startServer({ billing: config(stripe), salesEmail: 'sales@nexa.example', mailTransport: tr, smtpFrom: 'team@x.example' });
  t.after(() => { srv.stop(); stripe.stop(); });
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example');

  let s = (await owner.get('/api/settings')).body;
  assert.equal(s.enterprise.offered, true);
  assert.equal(s.enterprise.contact, 'sales@nexa.example');
  assert.equal(s.enterprise.status, null);
  assert.equal(s.enterprise.minSeats, 5);

  assert.equal((await member.post('/api/billing/enterprise-checkout', { seats: 10 })).status, 403, 'only an owner can pay');
  assert.equal((await owner.post('/api/billing/enterprise-checkout', { seats: 3 })).status, 400, 'below the minimum');
  assert.equal((await owner.post('/api/billing/enterprise-checkout', { seats: 7.5 })).status, 400);
  const r = await owner.post('/api/billing/enterprise-checkout', { seats: 12 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const call = stripe.calls.at(-1);
  assert.equal(call.params['line_items[0][quantity]'], '12');
  assert.equal(call.params['line_items[0][price_data][unit_amount]'], '1000');
  assert.equal(call.params['line_items[0][price_data][product_data][name]'], 'Astute Nexa Enterprise');
  assert.equal(call.params['subscription_data[metadata][enterprise]'], '1');
  assert.equal(call.params['subscription_data[metadata][committed_seats]'], '12');
  assert.match(call.params.success_url, /billing=done&enterprise=1$/);
  const ref = call.params['metadata[workspace]'];

  stripe.subs.sub_e = 12;
  const paid = event('checkout.session.completed', { mode: 'subscription', payment_status: 'paid', customer: 'cus_1', subscription: 'sub_e', client_reference_id: ref,
    metadata: { workspace: ref, per_seat: '1', enterprise: '1', committed_seats: '12' } });
  assert.equal((await hook(srv.base, paid)).status, 200);
  await until(() => tr.sent.length);
  s = (await owner.get('/api/settings')).body;
  assert.equal(s.plan, 'pro');
  assert.equal(s.enterprise.status, 'setting_up');
  assert.equal(s.enterprise.seats, 12);
  assert.equal(s.features.limits.callPeople, 16, 'Pro limits until it is marked set up');

  // the alert reaches the sales address once, with what to do next
  assert.equal(tr.sent.length, 1);
  assert.deepEqual(tr.sent[0].to, ['sales@nexa.example']);
  assert.equal(tr.sent[0].replyTo, 'olive@test.example');
  assert.match(tr.sent[0].subject, /^\[Test\] Enterprise workspace paid: Test Co, 12 seats$/);
  assert.match(tr.sent[0].html, /NEXA_ENTERPRISE_READY/);
  await hook(srv.base, paid);
  await hook(srv.base, event('customer.subscription.updated', { id: 'sub_e', customer: 'cus_1', status: 'active', metadata: { workspace: ref, per_seat: '1', enterprise: '1', committed_seats: '12' }, items: { data: [{ id: 'si_sub_e', quantity: 12 }] } }));
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(tr.sent.length, 1, 'one alert per subscription');

  // the bill holds at the seats bought, and adding people up to that needs no seat confirm
  await srv.syncSeats();
  assert.equal(stripe.subs.sub_e, 12);
  const g = await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
  assert.ok(g);
  const gus = (await owner.get('/api/users')).body.users.find((u) => u.email === 'gus@test.example');
  assert.equal((await owner.patch('/api/users/' + gus.id, { role: 'member' })).status, 200, 'within the seats bought');

  assert.equal((await owner.post('/api/billing/enterprise-checkout', { seats: 20 })).status, 409, 'no second subscription');

  // ending the subscription ends Enterprise too
  await hook(srv.base, event('customer.subscription.deleted', { id: 'sub_e', customer: 'cus_1', status: 'canceled', metadata: { workspace: ref, per_seat: '1', enterprise: '1', committed_seats: '12' } }));
  s = (await owner.get('/api/settings')).body;
  assert.equal(s.plan, 'free');
  assert.equal(s.enterprise.status, null);
});

test('once the server marks the workspace set up, Enterprise limits turn on', async (t) => {
  const stripe = await fakeStripe();
  const srv = await startServer({ billing: config(stripe, { NEXA_ENTERPRISE_WORKSPACE_GB: '500' }), salesEmail: 'sales@nexa.example', enterpriseReady: ['1'] });
  t.after(() => { srv.stop(); stripe.stop(); });
  const owner = await setupOwner(srv);
  await owner.post('/api/billing/enterprise-checkout', { seats: 6 });
  const ref = stripe.calls.at(-1).params['metadata[workspace]'];
  stripe.subs.sub_r = 6;
  await hook(srv.base, event('checkout.session.completed', { mode: 'subscription', payment_status: 'paid', customer: 'cus_1', subscription: 'sub_r', client_reference_id: ref,
    metadata: { workspace: ref, per_seat: '1', enterprise: '1', committed_seats: '6' } }));
  const s = (await owner.get('/api/settings')).body;
  assert.equal(s.enterprise.status, 'ready');
  assert.equal(s.enterprise.storageBytes, 500 * 1024 ** 3);
  assert.equal(s.features.limits.callPeople, 50);
  assert.equal(s.features.limits.mailPerDay, 2000);
});

test('a plain Pro workspace is not Enterprise, even on a server that marks workspaces ready', async (t) => {
  const stripe = await fakeStripe();
  const srv = await startServer({ billing: config(stripe), salesEmail: 'sales@nexa.example', enterpriseReady: ['1'] });
  t.after(() => { srv.stop(); stripe.stop(); });
  const owner = await setupOwner(srv);
  await owner.post('/api/billing/checkout', {});
  const ref = stripe.calls.at(-1).params['metadata[workspace]'];
  await hook(srv.base, event('checkout.session.completed', { mode: 'subscription', payment_status: 'paid', customer: 'cus_1', subscription: 'sub_p', client_reference_id: ref, metadata: { workspace: ref, per_seat: '1' } }));
  const s = (await owner.get('/api/settings')).body;
  assert.equal(s.plan, 'pro');
  assert.equal(s.enterprise.status, null);
  assert.equal(s.features.limits.callPeople, 16);
  assert.equal((await owner.post('/api/billing/enterprise-checkout', { seats: 10 })).status, 409, 'Pro moves to Enterprise by contacting sales');
});
