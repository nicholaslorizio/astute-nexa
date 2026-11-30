'use strict';
// The Pro plan: Stripe Checkout, the billing page and the webhook that turns Pro on and off.
// A small fake of Stripe's API stands in for the real one, so no key or network is needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const B = require('../server/billing');
const { createCloud } = require('../server/cloud');
const { startServer, setupOwner, addUser, PW } = require('./helpers');

const WHSEC = 'whsec_test_only_not_a_real_secret';

async function fakeStripe() {
  const calls = [];
  const subs = {}; // subscription id -> quantity
  const fake = { calls, subs, down: false };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const params = Object.fromEntries(new URLSearchParams(body));
      calls.push({ method: req.method, path: req.url, auth: req.headers.authorization, params });
      res.setHeader('Content-Type', 'application/json');
      if (fake.down) { res.statusCode = 500; return res.end(JSON.stringify({ error: { message: 'Stripe is down' } })); }
      if (req.url === '/v1/checkout/sessions') return res.end(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.test/c/cs_test_1' }));
      if (req.url === '/v1/billing_portal/sessions') return res.end(JSON.stringify({ url: 'https://billing.stripe.test/p/1' }));
      const m = req.url.match(/^\/v1\/subscriptions\/([\w-]+)$/);
      if (m && subs[m[1]] !== undefined) {
        if (req.method === 'POST') {
          assert.equal(params['items[0][id]'], 'si_' + m[1]);
          assert.equal(params.proration_behavior, 'create_prorations');
          subs[m[1]] = +params['items[0][quantity]'];
        }
        return res.end(JSON.stringify({ id: m[1], items: { data: [{ id: 'si_' + m[1], quantity: subs[m[1]] }] } }));
      }
      res.statusCode = 404; res.end(JSON.stringify({ error: { message: 'No such route' } }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return Object.assign(fake, { base: 'http://127.0.0.1:' + srv.address().port, stop: () => srv.close() });
}

const config = (stripe, extra = {}) => ({ ...B.billingFromEnv({ STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, ...extra }), apiBase: stripe.base });
function event(type, object) { return JSON.stringify({ id: 'evt_' + Math.random().toString(36).slice(2), type, data: { object } }); }
const completed = (workspace, sub = 'sub_1', extra = {}) => event('checkout.session.completed', { mode: 'subscription', payment_status: 'paid', customer: 'cus_1', subscription: sub, client_reference_id: workspace, metadata: { workspace, ...extra } });
const subEvent = (type, workspace, sub, status, extra = {}, quantity) => event(type, { id: sub, customer: 'cus_1', status, metadata: { workspace, ...extra },
  ...(quantity ? { items: { data: [{ id: 'si_' + sub, quantity }] } } : {}) });
const post = (base, p, body, sig) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(sig ? { 'stripe-signature': sig } : {}) }, body });

test('billing settings come only from the environment', () => {
  assert.equal(B.billingFromEnv({}), null);
  assert.equal(B.billingFromEnv({ STRIPE_SECRET_KEY: 'sk_test_x' }), null, 'needs the webhook secret too');
  const c = B.billingFromEnv({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x', NEXA_PRO_PRICE_USD: '12.5', NEXA_PRO_INTERVAL: 'year' });
  assert.equal(c.testMode, true);
  assert.equal(c.priceCents, 1250);
  assert.equal(c.interval, 'year');
  assert.equal(B.billingFromEnv({ STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' }).testMode, false);
  const shown = JSON.stringify(B.publicInfo(c));
  assert.ok(!shown.includes('sk_test_x') && !shown.includes('whsec_x'), 'keys never reach the browser');
});

test('webhook signatures are checked like Stripe does', () => {
  const cfg = { webhookSecret: WHSEC };
  const body = completed('acme');
  assert.equal(B.verifyWebhook(cfg, body, B.signForTest(WHSEC, body)).type, 'checkout.session.completed');
  assert.throws(() => B.verifyWebhook(cfg, body, B.signForTest('whsec_wrong', body)), /does not match/);
  assert.throws(() => B.verifyWebhook(cfg, body + ' ', B.signForTest(WHSEC, body)), /does not match/);
  assert.throws(() => B.verifyWebhook(cfg, body, B.signForTest(WHSEC, body, Math.floor(Date.now() / 1000) - 3600)), /too old/);
  assert.throws(() => B.verifyWebhook(cfg, body, ''), /Missing/);
});

test('events map to plan changes', () => {
  const ch = (s) => B.planChange(JSON.parse(s));
  assert.deepEqual(ch(completed('acme')), { workspace: 'acme', plan: 'pro', customer: 'cus_1', subscription: 'sub_1', status: 'active', perSeat: false, quantity: null });
  assert.equal(ch(completed('acme', 'sub_1', { per_seat: '1' })).perSeat, true);
  const upd = ch(subEvent('customer.subscription.updated', 'acme', 'sub_1', 'active', { per_seat: '1' }, 4));
  assert.equal(upd.perSeat, true);
  assert.equal(upd.quantity, 4);
  assert.equal(ch(subEvent('customer.subscription.updated', 'acme', 'sub_1', 'past_due')).plan, 'pro');
  assert.equal(ch(subEvent('customer.subscription.updated', 'acme', 'sub_1', 'unpaid')).plan, 'free');
  assert.equal(ch(subEvent('customer.subscription.deleted', 'acme', 'sub_1', 'canceled')).plan, 'free');
  assert.equal(ch(event('invoice.paid', { metadata: { workspace: 'acme' } })), null);
  assert.equal(ch(event('checkout.session.completed', { mode: 'payment', metadata: { workspace: 'acme' } })), null);
});

test('one server: an owner upgrades to Pro and Stripe confirms it', async (t) => {
  const stripe = await fakeStripe();
  const srv = await startServer({ billing: config(stripe) });
  t.after(() => { srv.stop(); stripe.stop(); });
  const owner = await setupOwner(srv);
  const member = await addUser(srv, owner, 'max@test.example');

  let s = (await owner.get('/api/settings')).body;
  assert.equal(s.plan, 'free');
  assert.equal(s.billing.enabled, true);
  assert.equal(s.billing.testMode, true);

  assert.equal((await member.post('/api/billing/checkout', {})).status, 403, 'only an owner can pay');
  const r = await owner.post('/api/billing/checkout', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.url, 'https://checkout.stripe.test/c/cs_test_1');
  const call = stripe.calls.at(-1);
  assert.equal(call.auth, 'Bearer sk_test_fake');
  assert.equal(call.params.mode, 'subscription');
  assert.equal(call.params['line_items[0][price_data][unit_amount]'], '1000');
  assert.equal(call.params['line_items[0][price_data][recurring][interval]'], 'month');
  assert.equal(call.params.customer_email, 'olive@test.example');
  const ref = call.params['metadata[workspace]'];
  assert.ok(ref && ref === call.params['subscription_data[metadata][workspace]'] && ref === call.params.client_reference_id);
  assert.match(call.params.success_url, /\/#\/people\?billing=done$/);

  // a forged webhook changes nothing
  const forged = completed(ref);
  assert.equal((await post(srv.base, '/billing/stripe-webhook', forged, B.signForTest('whsec_wrong', forged))).status, 400);
  assert.equal((await owner.get('/api/settings')).body.plan, 'free');
  // a payment for some other workspace changes nothing either
  const other = completed('nexa-someone-else');
  assert.equal((await post(srv.base, '/billing/stripe-webhook', other, B.signForTest(WHSEC, other))).status, 200);
  assert.equal((await owner.get('/api/settings')).body.plan, 'free');

  const good = completed(ref);
  assert.equal((await post(srv.base, '/billing/stripe-webhook', good, B.signForTest(WHSEC, good))).status, 200);
  s = (await owner.get('/api/settings')).body;
  assert.equal(s.plan, 'pro');
  assert.equal(s.billing.can_manage, true);
  assert.equal((await owner.post('/api/billing/checkout', {})).status, 409, 'no second subscription');

  const portal = await owner.post('/api/billing/portal', {});
  assert.equal(portal.body.url, 'https://billing.stripe.test/p/1');
  assert.equal(stripe.calls.at(-1).params.customer, 'cus_1');

  // an old subscription ending does not undo the current one
  const old = subEvent('customer.subscription.deleted', ref, 'sub_old', 'canceled');
  await post(srv.base, '/billing/stripe-webhook', old, B.signForTest(WHSEC, old));
  assert.equal((await owner.get('/api/settings')).body.plan, 'pro');
  // the current one ending turns Pro off
  const gone = subEvent('customer.subscription.deleted', ref, 'sub_1', 'canceled');
  await post(srv.base, '/billing/stripe-webhook', gone, B.signForTest(WHSEC, gone));
  assert.equal((await owner.get('/api/settings')).body.plan, 'free');
});

test('with no Stripe keys, billing stays off', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv);
  assert.equal((await owner.get('/api/settings')).body.billing.enabled, false);
  assert.equal((await owner.post('/api/billing/checkout', {})).status, 404);
  const body = completed('x');
  assert.equal((await post(srv.base, '/billing/stripe-webhook', body, B.signForTest(WHSEC, body))).status, 404);
});

test('online version: the webhook finds the workspace that paid, and Pro can raise storage', async (t) => {
  const stripe = await fakeStripe();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-billing-'));
  const cloud = createCloud({ dataDir, quiet: true, minFreeBytes: 0, workspaceQuotaBytes: 1500, billing: config(stripe, { NEXA_PRO_WORKSPACE_GB: '1' }) });
  await new Promise((r) => cloud.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + cloud.server.address().port;
  t.after(() => { cloud.close(); stripe.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const browser = async (name, email) => {
    let cookie = '';
    const req = async (method, p, body, headers = {}) => {
      const raw = Buffer.isBuffer(body);
      const r = await fetch(base + p, { method, redirect: 'manual', headers: { origin: base, 'x-nexa-csrf': '1', cookie, ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
      const jar = new Map(cookie ? cookie.split('; ').map((kv) => kv.split('=')) : []);
      for (const sc of r.headers.getSetCookie()) { const kv = sc.split(';')[0]; const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
      cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      let json = null; try { json = await r.json(); } catch { /* not json */ }
      return { status: r.status, body: json };
    };
    assert.equal((await req('POST', '/cloud/create?name=' + name, { workspace: name, name: 'Olive', email, password: PW, sampleContent: false })).status, 200);
    await req('GET', '/w/' + name);
    return req;
  };
  const acme = await browser('acme', 'a@acme.example');
  const beta = await browser('beta', 'b@beta.example');

  assert.equal((await acme('POST', '/api/billing/checkout', {})).status, 200);
  assert.equal(stripe.calls.at(-1).params['metadata[workspace]'], 'acme');
  assert.match(stripe.calls.at(-1).params.success_url, /\/w\/acme\/#\/people\?billing=done$/);

  const up = (b) => b('POST', '/api/upload', Buffer.alloc(1000, 1), { 'x-filename': 'a.bin', 'content-type': 'application/octet-stream' });
  assert.ok((await up(acme)).status < 300);
  assert.equal((await up(acme)).status, 507, 'free plan keeps the small limit');

  const good = completed('acme');
  assert.equal((await post(base, '/billing/stripe-webhook', good, B.signForTest(WHSEC, good))).status, 200);
  assert.equal((await acme('GET', '/api/settings')).body.plan, 'pro');
  assert.equal((await beta('GET', '/api/settings')).body.plan, 'free', 'only the workspace that paid');
  assert.ok((await up(acme)).status < 300, 'Pro has the bigger limit');

  const missing = completed('nobody-here');
  assert.equal((await post(base, '/billing/stripe-webhook', missing, B.signForTest(WHSEC, missing))).status, 200);
  assert.equal((await post(base, '/billing/stripe-webhook', good, 't=1,v1=00')).status, 400);
});

// Waits for the seat count to reach Stripe: the server updates it after the request that changed it has answered.
async function settle(srv) { await new Promise((r) => setTimeout(r, 30)); await srv.syncSeats(); }
const seatCalls = (stripe) => stripe.calls.filter((c) => c.path.startsWith('/v1/subscriptions/'));

test('per-seat Pro: each person and Claude connection is a seat, and Stripe follows the count', async (t) => {
  const stripe = await fakeStripe();
  const srv = await startServer({ billing: config(stripe) });
  t.after(() => { srv.stop(); stripe.stop(); });
  const owner = await setupOwner(srv);
  await addUser(srv, owner, 'max@test.example');
  await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');

  // before paying, the owner sees what Pro would count: two people, and the guest is free
  let s = (await owner.get('/api/settings')).body;
  assert.deepEqual(s.billing.seats, { people: 2, claude: 0, total: 2 });
  assert.equal(s.billing.per_seat, false);

  const r = await owner.post('/api/billing/checkout', {});
  assert.equal(r.status, 200);
  const call = stripe.calls.at(-1);
  assert.equal(call.params['line_items[0][quantity]'], '2', 'one seat per person');
  assert.equal(call.params['line_items[0][price_data][unit_amount]'], '1000', '$10 a seat');
  assert.equal(call.params['metadata[per_seat]'], '1');
  assert.equal(call.params['subscription_data[metadata][per_seat]'], '1');
  const ref = call.params['metadata[workspace]'];

  // Stripe confirms the payment
  stripe.subs.sub_9 = 2;
  const good = completed(ref, 'sub_9', { per_seat: '1' });
  assert.equal((await post(srv.base, '/billing/stripe-webhook', good, B.signForTest(WHSEC, good))).status, 200);
  await settle(srv);
  s = (await owner.get('/api/settings')).body;
  assert.equal(s.plan, 'pro');
  assert.equal(s.billing.per_seat, true);
  assert.equal(s.billing.billed, 2);
  assert.equal(seatCalls(stripe).filter((c) => c.method === 'POST').length, 0, 'the count already matched');

  // a new member adds a seat, prorated
  const ann = await addUser(srv, owner, 'ann@test.example', 'member', 'Ann Member');
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 3);
  // a guest adds nothing
  const before = seatCalls(stripe).length;
  await addUser(srv, owner, 'gia@test.example', 'guest', 'Gia Guest');
  await settle(srv);
  assert.equal(seatCalls(stripe).length, before, 'guests are free, so Stripe is not called');
  assert.equal(stripe.subs.sub_9, 3);

  // a Claude key is a seat, and disconnecting it gives the seat back
  const key = await ann.post('/api/claude/keys', { name: 'Claude Code' });
  assert.equal(key.status, 201, JSON.stringify(key.body));
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 4);
  assert.deepEqual((await owner.get('/api/settings')).body.billing.seats, { people: 3, claude: 1, total: 4 });
  const info = (await ann.get('/api/claude')).body;
  assert.deepEqual(info.seat_price, { cents: 1000, interval: 'month' }, 'the Claude page can say what a connection adds');
  await ann.delete('/api/claude/connections/' + info.connections[0].id);
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 3);

  // turning someone off, or making them a guest, gives the seat back
  const people = (await owner.get('/api/users')).body.users;
  const annId = people.find((u) => u.email === 'ann@test.example').id;
  await owner.patch('/api/users/' + annId, { role: 'guest' });
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 2);
  // making a guest a member adds a seat, so the admin sees the new count and total and confirms first
  let ask = await owner.patch('/api/users/' + annId, { role: 'member' });
  assert.equal(ask.status, 409);
  assert.deepEqual(ask.body.seat_confirm, { seats: 3, cents: 1000, total_cents: 3000, interval: 'month' });
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 2, 'nothing changes until it is confirmed');
  assert.equal((await owner.get('/api/users')).body.users.find((u) => u.id === annId).role, 'guest');
  assert.equal((await owner.patch('/api/users/' + annId, { role: 'member', confirm_seat: true })).status, 200);
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 3);
  // a change that adds no seat needs no confirming
  assert.equal((await owner.patch('/api/users/' + annId, { role: 'admin' })).status, 200);
  assert.equal((await owner.patch('/api/users/' + annId, { status: 'disabled' })).status, 200);
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 2);
  // turning an account back on adds a seat too
  ask = await owner.patch('/api/users/' + annId, { status: 'active' });
  assert.equal(ask.status, 409);
  assert.equal(ask.body.seat_confirm.seats, 3);
  assert.equal((await owner.patch('/api/users/' + annId, { status: 'active', confirm_seat: true })).status, 200);
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 3);
  assert.equal((await owner.patch('/api/users/' + annId, { status: 'disabled' })).status, 200);
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 2);

  // if Stripe can't be reached, nothing breaks, and the next change catches up
  stripe.down = true;
  await addUser(srv, owner, 'bo@test.example', 'member', 'Bo Member');
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 2);
  assert.equal((await owner.get('/api/settings')).body.billing.billed, 2);
  stripe.down = false;
  await addUser(srv, owner, 'cy@test.example', 'member', 'Cy Member');
  await settle(srv);
  assert.equal(stripe.subs.sub_9, 4);

  // Stripe's own note about the quantity is kept, and the count is checked against it
  const upd = subEvent('customer.subscription.updated', ref, 'sub_9', 'active', { per_seat: '1' }, 4);
  await post(srv.base, '/billing/stripe-webhook', upd, B.signForTest(WHSEC, upd));
  assert.equal((await owner.get('/api/settings')).body.billing.billed, 4);

  // when Pro ends, nothing is counted any more
  const gone = subEvent('customer.subscription.deleted', ref, 'sub_9', 'canceled', { per_seat: '1' });
  await post(srv.base, '/billing/stripe-webhook', gone, B.signForTest(WHSEC, gone));
  const n = seatCalls(stripe).length;
  await addUser(srv, owner, 'dee@test.example', 'member', 'Dee Member');
  await settle(srv);
  assert.equal(seatCalls(stripe).length, n);
  s = (await owner.get('/api/settings')).body;
  assert.equal(s.billing.per_seat, false);
  assert.equal(s.billing.billed, null);
});

test('a workspace already on the flat Pro price keeps it', async (t) => {
  const stripe = await fakeStripe();
  const srv = await startServer({ billing: config(stripe) });
  t.after(() => { srv.stop(); stripe.stop(); });
  const owner = await setupOwner(srv);
  await owner.post('/api/billing/checkout', {});
  const ref = stripe.calls.at(-1).params['metadata[workspace]'];
  // a subscription from before per-seat billing has no per_seat mark
  stripe.subs.sub_old = 1;
  const good = completed(ref, 'sub_old');
  await post(srv.base, '/billing/stripe-webhook', good, B.signForTest(WHSEC, good));
  await addUser(srv, owner, 'max@test.example');
  await addUser(srv, owner, 'ann@test.example', 'admin', 'Ann Admin');
  await addUser(srv, owner, 'gus@test.example', 'guest', 'Gus Guest');
  const gus = (await owner.get('/api/users')).body.users.find((u) => u.email === 'gus@test.example');
  assert.equal((await owner.patch('/api/users/' + gus.id, { role: 'member' })).status, 200, 'no seat to confirm on the flat price');
  await settle(srv);
  const s = (await owner.get('/api/settings')).body;
  assert.equal(s.plan, 'pro');
  assert.equal(s.billing.per_seat, false);
  assert.equal(seatCalls(stripe).length, 0, 'Stripe is never asked to change the flat subscription');
  assert.equal(stripe.subs.sub_old, 1);
});
