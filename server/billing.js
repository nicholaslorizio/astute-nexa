'use strict';
// Card payments for the Pro plan, through Stripe Checkout (https://stripe.com/docs/payments/checkout).
// Billing is off until both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are set in the environment.
// Keys are read from the environment only and are never written to disk, logs or the browser.
// Stripe's REST API is called with fetch, so no extra package is needed.
const crypto = require('node:crypto');
const { proStorageBytes, enterpriseStorageBytes } = require('./plan');

const STRIPE_API = 'https://api.stripe.com';
const TOLERANCE_S = 300; // Stripe's default: reject webhook signatures older than 5 minutes

/** Reads billing settings from the environment. Returns null when billing is off. */
function billingFromEnv(env = process.env) {
  const secretKey = String(env.STRIPE_SECRET_KEY || '').trim();
  const webhookSecret = String(env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!secretKey || !webhookSecret) return null;
  const usd = env.NEXA_PRO_PRICE_USD !== undefined && env.NEXA_PRO_PRICE_USD !== '' ? +env.NEXA_PRO_PRICE_USD : 10;
  const interval = env.NEXA_PRO_INTERVAL === 'year' ? 'year' : 'month';
  return {
    secretKey,
    webhookSecret,
    testMode: secretKey.startsWith('sk_test_') || secretKey.startsWith('rk_test_'),
    priceId: String(env.NEXA_PRO_PRICE_ID || '').trim() || null,
    priceCents: Number.isFinite(usd) && usd > 0 ? Math.round(usd * 100) : 1000,
    interval,
    planName: String(env.NEXA_PRO_NAME || '').trim() || 'Astute Nexa Pro',
    proWorkspaceBytes: proStorageBytes(env), // 100 GB unless NEXA_PRO_WORKSPACE_GB says otherwise
    // Enterprise: the same per-seat checkout, at the Pro price unless NEXA_ENTERPRISE_PRICE_ID names another Stripe price
    enterprisePriceId: String(env.NEXA_ENTERPRISE_PRICE_ID || '').trim() || null,
    enterpriseMinSeats: Number.isInteger(+env.NEXA_ENTERPRISE_MIN_SEATS) && +env.NEXA_ENTERPRISE_MIN_SEATS > 0 ? +env.NEXA_ENTERPRISE_MIN_SEATS : 25,
    enterpriseName: String(env.NEXA_ENTERPRISE_NAME || '').trim() || 'Astute Nexa Enterprise',
    enterpriseWorkspaceBytes: enterpriseStorageBytes(env), // 1,000 GB unless NEXA_ENTERPRISE_WORKSPACE_GB says otherwise
    publicUrl: String(env.NEXA_PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, ''),
  };
}

/** What the browser may see about billing: never a key. */
function publicInfo(cfg) {
  if (!cfg) return { enabled: false };
  return { enabled: true, testMode: cfg.testMode, name: cfg.planName, interval: cfg.interval, priceCents: cfg.priceId ? null : cfg.priceCents, proStorageBytes: cfg.proWorkspaceBytes || 0,
    enterprise: { name: cfg.enterpriseName || 'Astute Nexa Enterprise', minSeats: cfg.enterpriseMinSeats || 25,
      priceCents: cfg.enterprisePriceId || cfg.priceId ? null : cfg.priceCents, storageBytes: cfg.enterpriseWorkspaceBytes || 0 } };
}

// Stripe takes form bodies with nested keys written as a[b][c]=v.
function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripeCall(cfg, method, path, params) {
  const r = await fetch((cfg.apiBase || STRIPE_API) + path, {
    method,
    headers: { Authorization: `Bearer ${cfg.secretKey}`, 'Stripe-Version': '2024-06-20', ...(params ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body: params ? form(params) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  let j = null; try { j = await r.json(); } catch { /* not json */ }
  if (!r.ok) {
    const e = new Error((j && j.error && j.error.message) || `Stripe answered ${r.status}.`);
    e.status = 502;
    throw e;
  }
  return j;
}
const stripePost = (cfg, path, params) => stripeCall(cfg, 'POST', path, params);
const stripeGet = (cfg, path) => stripeCall(cfg, 'GET', path);

/**
 * Starts a Stripe Checkout page for the Pro plan. Returns { id, url }.
 * seats is how many people and AI assistant connections the workspace has: the price is per seat, so it is the quantity.
 */
async function createCheckout(cfg, { workspace, email, customer, successUrl, cancelUrl, seats = 1, enterprise = false }) {
  const quantity = Math.max(1, Math.floor(+seats) || 1);
  const priceId = enterprise ? cfg.enterprisePriceId || cfg.priceId : cfg.priceId;
  const name = enterprise ? cfg.enterpriseName || 'Astute Nexa Enterprise' : cfg.planName;
  const item = priceId
    ? { price: priceId, quantity }
    : { price_data: { currency: 'usd', unit_amount: cfg.priceCents, recurring: { interval: cfg.interval }, product_data: { name, unit_label: 'seat' } }, quantity };
  // per_seat marks a subscription whose quantity follows the seat count; older subscriptions without it stay at one.
  // enterprise marks an Enterprise subscription, and committed_seats is the seat count bought, which the bill never drops below.
  const metadata = { workspace, per_seat: '1', ...(enterprise ? { enterprise: '1', committed_seats: String(quantity) } : {}) };
  const s = await stripePost(cfg, '/v1/checkout/sessions', {
    mode: 'subscription',
    line_items: { 0: item },
    success_url: successUrl,
    cancel_url: cancelUrl,
    client_reference_id: workspace,
    metadata,
    subscription_data: { metadata },
    ...(customer ? { customer } : email ? { customer_email: email } : {}),
  });
  return { id: s.id, url: s.url };
}

/** Changes how many seats a per-seat subscription pays for. Stripe charges or credits the difference on the next invoice. */
async function setSeatQuantity(cfg, { subscription, item, quantity }) {
  return stripePost(cfg, '/v1/subscriptions/' + encodeURIComponent(subscription), {
    items: { 0: { id: item, quantity: Math.max(1, quantity) } },
    proration_behavior: 'create_prorations',
  });
}

/** Opens Stripe's billing page, where the owner can change the card or cancel. Returns { url }. */
async function createPortal(cfg, { customer, returnUrl }) {
  const s = await stripePost(cfg, '/v1/billing_portal/sessions', { customer, return_url: returnUrl });
  return { url: s.url };
}

/**
 * Checks the Stripe-Signature header against the raw body and returns the parsed event.
 * Throws with status 400 when the signature is missing, wrong or too old.
 */
function verifyWebhook(cfg, rawBody, header, nowS = Math.floor(Date.now() / 1000)) {
  const fail = (m) => { const e = new Error(m); e.status = 400; return e; };
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const parts = String(header || '').split(',').map((p) => p.trim().split('='));
  const t = (parts.find(([k]) => k === 't') || [])[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v).filter(Boolean);
  if (!t || !/^\d+$/.test(t) || !sigs.length) throw fail('Missing Stripe signature.');
  if (Math.abs(nowS - +t) > TOLERANCE_S) throw fail('Stripe signature is too old.');
  const want = Buffer.from(crypto.createHmac('sha256', cfg.webhookSecret).update(`${t}.${body}`).digest('hex'));
  const ok = sigs.some((s) => { const got = Buffer.from(s); return got.length === want.length && crypto.timingSafeEqual(got, want); });
  if (!ok) throw fail('Stripe signature does not match.');
  try { return JSON.parse(body); } catch { throw fail('Webhook body is not JSON.'); }
}

/** Signs a body the way Stripe does. Used by the tests. */
function signForTest(secret, body, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

// Subscription states that keep Pro on. past_due keeps it on while Stripe retries the card.
const ACTIVE = new Set(['active', 'trialing', 'past_due']);

/**
 * Turns a Stripe event into a plan change for one workspace, or null when the event is not about Pro.
 * { workspace, plan: 'pro' | 'free', customer, subscription, status, perSeat, quantity, enterprise?, committed? }
 * perSeat is true for subscriptions started with per-seat checkout; quantity is the seats Stripe bills, when the event says.
 */
function planChange(event) {
  const o = event && event.data && event.data.object;
  if (!o || typeof o !== 'object') return null;
  const workspace = (o.metadata && o.metadata.workspace) || o.client_reference_id || null;
  if (!workspace) return null;
  const customer = typeof o.customer === 'string' ? o.customer : (o.customer && o.customer.id) || null;
  const perSeat = !!(o.metadata && o.metadata.per_seat === '1');
  const item = o.items && Array.isArray(o.items.data) ? o.items.data[0] : null;
  const quantity = item && Number.isInteger(item.quantity) ? item.quantity : null;
  const enterprise = !!(o.metadata && o.metadata.enterprise === '1');
  const committed = enterprise && Number.isInteger(+o.metadata.committed_seats) && +o.metadata.committed_seats > 0 ? +o.metadata.committed_seats : null;
  const more = enterprise ? { enterprise, committed } : {};
  switch (event.type) {
    case 'checkout.session.completed':
      if (o.mode !== 'subscription' || !o.subscription) return null;
      if (o.payment_status && !['paid', 'no_payment_required'].includes(o.payment_status)) return null;
      return { workspace, plan: 'pro', customer, subscription: typeof o.subscription === 'string' ? o.subscription : o.subscription.id, status: 'active', perSeat, quantity: null, ...more };
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
      return { workspace, plan: ACTIVE.has(o.status) ? 'pro' : 'free', customer, subscription: o.id, status: o.status, perSeat, quantity, ...more };
    case 'customer.subscription.deleted':
      return { workspace, plan: 'free', customer, subscription: o.id, status: 'canceled', perSeat, quantity, ...more };
    default:
      return null;
  }
}

module.exports = { billingFromEnv, publicInfo, createCheckout, createPortal, setSeatQuantity, stripeGet, verifyWebhook, planChange, signForTest, form };
