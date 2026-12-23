'use strict';
// Cloud host: many workspaces on one server, opened from a link.
// Each workspace is a normal Nexa server with its own database file at <data>/workspaces/<name>/nexa.db.
// A browser picks its workspace with the nexa_ws cookie; /w/<name> sets it, and /w/<name>/<path> serves
// share links and WebDAV for that workspace without the cookie.
// Google and Apple sign-in stay off until their keys are set (see deploy/README.md).
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { createServer } = require('./app');
const A = require('./auth');
const { normalizeInbound } = require('./inbound-format');
const { createSignupCodes } = require('./signup-code');
const { workspaceContacts } = require('./marketing');

const WS_COOKIE = 'nexa_ws';
const SSO_COOKIE = 'nexa_sso';
const RESERVED = new Set(['api', 'app', 'admin', 'cloud', 'dav', 'help', 'login', 'nexa', 'root', 'shared', 'sso', 'static', 'support', 'www']);
const validName = (s) => typeof s === 'string' && /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(s) && !s.includes('--') && !RESERVED.has(s);

const PROVIDERS = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    scope: 'openid email profile',
  },
  apple: {
    authorize: 'https://appleid.apple.com/auth/authorize',
    token: 'https://appleid.apple.com/auth/token',
    issuers: ['https://appleid.apple.com'],
    scope: 'name email',
  },
};

/** Reads Google and Apple settings from the environment. A provider is on only when all its values are set. */
function providersFromEnv(env = process.env) {
  const out = {};
  if (env.NEXA_GOOGLE_CLIENT_ID && env.NEXA_GOOGLE_CLIENT_SECRET) {
    out.google = { clientId: env.NEXA_GOOGLE_CLIENT_ID, clientSecret: env.NEXA_GOOGLE_CLIENT_SECRET };
  }
  if (env.NEXA_APPLE_CLIENT_ID && env.NEXA_APPLE_TEAM_ID && env.NEXA_APPLE_KEY_ID && (env.NEXA_APPLE_PRIVATE_KEY || env.NEXA_APPLE_PRIVATE_KEY_FILE)) {
    const key = env.NEXA_APPLE_PRIVATE_KEY ? env.NEXA_APPLE_PRIVATE_KEY.replace(/\\n/g, '\n') : fs.readFileSync(env.NEXA_APPLE_PRIVATE_KEY_FILE, 'utf8');
    out.apple = { clientId: env.NEXA_APPLE_CLIENT_ID, teamId: env.NEXA_APPLE_TEAM_ID, keyId: env.NEXA_APPLE_KEY_ID, privateKey: key };
  }
  return out;
}

const b64u = (b) => Buffer.from(b).toString('base64url');
function appleClientSecret(cfg) {
  const now = Math.floor(Date.now() / 1000);
  const input = b64u(JSON.stringify({ alg: 'ES256', kid: cfg.keyId })) + '.' +
    b64u(JSON.stringify({ iss: cfg.teamId, iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: cfg.clientId }));
  return input + '.' + crypto.sign('sha256', Buffer.from(input), { key: cfg.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

function createCloud(opts = {}) {
  const dataDir = opts.dataDir;
  const wsRoot = path.join(dataDir, 'workspaces');
  fs.mkdirSync(wsRoot, { recursive: true });
  const secure = !!opts.secureCookies;
  const publicUrl = String(opts.publicUrl || '').replace(/\/$/, '');
  const maxWorkspaces = opts.maxWorkspaces || 100;
  const minFreeBytes = opts.minFreeBytes ?? 2 * 1024 ** 3;
  const sso = {};
  for (const [p, cfg] of Object.entries(opts.providers || {})) sso[p] = { ...PROVIDERS[p], ...(opts.endpoints && opts.endpoints[p]), ...cfg };
  const ssoList = publicUrl ? Object.keys(sso) : [];
  const createLimit = A.rateLimiter(opts.createsPerIpPerDay || 3, 24 * 3600 * 1000);
  const ssoLimit = A.rateLimiter(30, 15 * 60 * 1000);
  // With verifyEmail and a way to send mail, a sign-up with email and password gets a code by email first
  // (server/signup-code.js). Google and Apple sign-ups already come with a confirmed address.
  let signupCodes = null;
  if (opts.verifyEmail && (opts.mailTransport || opts.smtpUrl)) {
    const transport = opts.mailTransport || require('nodemailer').createTransport(opts.smtpUrl);
    let host = 'localhost';
    try { if (publicUrl) host = new URL(publicUrl).hostname; } catch { /* keep localhost */ }
    signupCodes = createSignupCodes({ transport, from: opts.smtpFrom || 'no-reply@' + host, ...(opts.signupCodes || {}) });
  }

  // The start page's Contact form (cloud-web/contact.html) sends its message here, by the same mail setup.
  const contactTo = opts.contactEmail || 'nick@astutenexa.pro';
  let contactMail = null;
  if (opts.mailTransport || opts.smtpUrl) {
    const transport = opts.mailTransport || require('nodemailer').createTransport(opts.smtpUrl);
    let host = 'localhost';
    try { if (publicUrl) host = new URL(publicUrl).hostname; } catch { /* keep localhost */ }
    contactMail = { transport, from: opts.smtpFrom || 'no-reply@' + host };
  }
  const contactLimit = A.rateLimiter(5, 3600 * 1000);

  // A secret for signing the short-lived sign-in cookie, made once and kept with the data.
  const secretFile = path.join(dataDir, 'cloud-secret');
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const secret = fs.readFileSync(secretFile, 'utf8').trim();
  const sign = (s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');

  const tenants = new Map();
  const dbFile = (name) => path.join(wsRoot, name, 'nexa.db');
  const exists = (name) => validName(name) && fs.existsSync(dbFile(name));
  const count = () => fs.readdirSync(wsRoot).filter((n) => fs.existsSync(dbFile(n))).length;
  function load(name) {
    let t = tenants.get(name);
    if (t) return t;
    fs.mkdirSync(path.join(wsRoot, name), { recursive: true });
    t = createServer({
      dbPath: dbFile(name), cookieName: 'nexa_sid_' + name.replace(/-/g, '_'), linkBase: '/w/' + name,
      secureCookies: secure, trustProxy: opts.trustProxy, maxUpload: opts.maxUpload || 25 * 1024 * 1024,
      workspaceQuotaBytes: opts.workspaceQuotaBytes ?? 1024 ** 3, ssoProviders: ssoList, cloud: { name },
      setupGate: (req) => req.nexaCloudCreate === true, quiet: opts.quiet,
      smtpUrl: opts.smtpUrl || null, smtpFrom: opts.smtpFrom || null, mailTransport: opts.mailTransport || null, inbound: opts.inbound || null,
      ai: opts.ai || null, stock: opts.stock || {}, planLimits: opts.planLimits,
      // an add-on (server/addon.js) and its own settings, from its fromEnv
      addon: opts.addon || null, ...(opts.addonOptions || {}),
      publicUrl: publicUrl || null, secretKey: opts.secretKey || null, oidcFetch: opts.oidcFetch || null, oidcInsecure: !!opts.oidcInsecure,
      // the owner deleted the workspace: remove it once the answer has gone out, and forget it in this browser
      deleteWorkspace: (res) => { res.on('finish', () => setImmediate(() => remove(name))); return wsCookie('', 0); },
    });
    tenants.set(name, t);
    return t;
  }
  function remove(name) {
    const t = tenants.get(name);
    if (t) { try { t.close(); } catch { /* already closed */ } tenants.delete(name); }
    fs.rmSync(path.join(wsRoot, name), { recursive: true, force: true });
  }
  function canCreate(name, ip, consume = true) {
    if (!validName(name)) return 'Use 3 to 32 lowercase letters, numbers or dashes.';
    if (exists(name)) return 'That address is taken. Try another.';
    if (count() >= maxWorkspaces) return 'This server is full for now. Try again later.';
    try { const st = fs.statfsSync(dataDir); if (st.bavail * st.bsize < minFreeBytes) return 'This server is full for now. Try again later.'; } catch { /* statfs unsupported */ }
    if (consume && !createLimit(ip)) return 'Too many new workspaces from here today. Try again tomorrow.';
    return null;
  }

  // Each proxy adds the address it got the request from to the end of X-Forwarded-For, and earlier entries
  // can be made up by the visitor. With N proxies in front, the visitor is the Nth entry from the end.
  const hops = opts.trustProxy ? (Number.isInteger(opts.trustProxy) ? opts.trustProxy : 1) : 0;
  const clientIp = (req) => {
    if (hops) { const f = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean); if (f.length) return f[Math.max(0, f.length - hops)]; }
    return req.socket.remoteAddress || '';
  };
  const cookies = (req) => A.parseCookies(req.headers.cookie);
  const wsCookie = (name, maxAge) => `${WS_COOKIE}=${name}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const headers = (res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function page(res, status, title, msg) {
    headers(res);
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Astute Nexa</title><link rel="stylesheet" href="/css/nexa.css"></head>
<body><div class="auth"><div class="auth-card"><h2>${esc(title)}</h2><p class="muted">${esc(msg)}</p><a class="btn" href="/cloud/">Go to the start page</a></div></div></body></html>`);
  }
  const redirect = (res, to, setCookies) => { if (setCookies) res.setHeader('Set-Cookie', setCookies); res.writeHead(302, { Location: to }); res.end(); };

  // ---------- the start page, workspace checks and Google/Apple sign-in ----------
  const web = express();
  web.disable('x-powered-by');
  web.use((req, res, next) => { headers(res); next(); });
  web.get('/cloud/config', (req, res) => {
    // the workspace this browser opened last, so the start page can offer to sign back in to it
    const last = cookies(req)[WS_COOKIE];
    res.setHeader('Cache-Control', 'no-store');
    res.json({ sso: ssoList, full: count() >= maxWorkspaces, workspaceBytes: opts.workspaceQuotaBytes ?? 1024 ** 3, current: exists(last) ? last : null, emailCode: !!signupCodes });
  });
  // Shows a visitor the address the server sees for them (theirs alone), to check the proxy setting.
  web.get('/cloud/ip', (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ ip: clientIp(req), proxies: hops }); });
  web.get('/cloud/check', (req, res) => {
    const n = String(req.query.name || '');
    res.json({ ok: validName(n) && !exists(n), exists: exists(n), reason: !validName(n) ? 'Use 3 to 32 lowercase letters, numbers or dashes.' : exists(n) ? 'That address is taken. Try another.' : null });
  });
  // The start page, with this site's full address in its link-preview tags: LinkedIn, X, Facebook and Slack
  // only show the preview picture when its address is a full one. NEXA_PUBLIC_URL when it's set, else the Host.
  const startFile = path.join(__dirname, '..', 'cloud-web', 'index.html');
  web.get(['/cloud/', '/cloud/index.html'], (req, res) => {
    const host = String(req.headers.host || '');
    const origin = publicUrl || (/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) ? `${secure ? 'https' : 'http'}://${host}` : '');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    const html = fs.readFileSync(startFile, 'utf8').replaceAll('{{origin}}', origin);
    // The start page alone runs Impact.com's tracking snippet: allowed by its exact hash, and its loader only from Impact's CDN.
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
    if (inline.length) res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' ${inline.join(' ')} https://utt.impactcdn.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`);
    res.end(html);
  });
  web.use('/cloud', express.static(path.join(__dirname, '..', 'cloud-web'), { index: 'index.html', maxAge: 0 }));

  web.get('/sso/:p/start', (req, res) => {
    const p = req.params.p, cfg = sso[p];
    if (!cfg || !publicUrl) return page(res, 404, 'Sign-in is not switched on', 'Use your email and password instead.');
    if (!ssoLimit(clientIp(req))) return page(res, 429, 'Too many tries', 'Wait 15 minutes, then try again.');
    const q = req.query;
    const create = q.create ? String(q.create) : null;
    const name = create || cookies(req)[WS_COOKIE];
    if (create) { const why = canCreate(create, null, false); if (why) return page(res, 400, 'That address can’t be used', why); }
    else if (!exists(name)) return page(res, 404, 'Open your workspace first', 'Go to the start page and open your workspace, then sign in.');
    const st = {
      p, state: b64u(crypto.randomBytes(18)), nonce: b64u(crypto.randomBytes(18)), verifier: b64u(crypto.randomBytes(32)),
      name, create: !!create, workspace: q.workspace ? String(q.workspace).slice(0, 80) : null,
      invite: q.invite ? String(q.invite).slice(0, 100) : null, join: q.join ? String(q.join).slice(0, 100) : null,
      // the start page's box: ticked means no news and offers from Astute Nexa
      marketingOptOut: create ? String(q.optout || '') === '1' : null,
      exp: Date.now() + 10 * 60 * 1000,
    };
    const v = b64u(JSON.stringify(st));
    // Apple posts the answer back from its own site, so its cookie must be allowed on that cross-site POST.
    const same = p === 'apple' && secure ? 'None' : 'Lax';
    res.setHeader('Set-Cookie', `${SSO_COOKIE}=${v}.${sign(v)}; Path=/sso/; HttpOnly; SameSite=${same}; Max-Age=600${secure ? '; Secure' : ''}`);
    const u = new URL(cfg.authorize);
    u.searchParams.set('client_id', cfg.clientId);
    u.searchParams.set('redirect_uri', `${publicUrl}/sso/${p}/callback`);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', cfg.scope);
    u.searchParams.set('state', st.state);
    u.searchParams.set('nonce', st.nonce);
    if (p === 'apple') u.searchParams.set('response_mode', 'form_post');
    else { u.searchParams.set('code_challenge', b64u(crypto.createHash('sha256').update(st.verifier).digest())); u.searchParams.set('code_challenge_method', 'S256'); u.searchParams.set('prompt', 'select_account'); }
    res.redirect(302, u.toString());
  });

  async function callback(req, res) {
    const p = req.params.p, cfg = sso[p];
    const clear = `${SSO_COOKIE}=; Path=/sso/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
    const fail = (msg) => { res.setHeader('Set-Cookie', clear); page(res, 400, 'Sign-in didn’t finish', msg); };
    if (!cfg || !publicUrl) return page(res, 404, 'Sign-in is not switched on', 'Use your email and password instead.');
    const q = req.method === 'POST' ? (req.body || {}) : req.query;
    if (q.error) return fail(q.error === 'access_denied' || q.error === 'user_cancelled_authorize' ? 'You cancelled the sign-in.' : 'The sign-in service sent back an error.');
    const raw = cookies(req)[SSO_COOKIE] || '';
    const [v, sig] = raw.split('.');
    let st = null;
    try { if (v && sig && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(v)))) st = JSON.parse(Buffer.from(v, 'base64url').toString()); } catch { st = null; }
    if (!st || st.p !== p || st.exp < Date.now() || !q.state || q.state !== st.state || !q.code) return fail('The sign-in took too long or came from somewhere else. Try again.');
    let claims;
    try {
      const body = new URLSearchParams({ grant_type: 'authorization_code', code: String(q.code), redirect_uri: `${publicUrl}/sso/${p}/callback`, client_id: cfg.clientId,
        client_secret: p === 'apple' ? appleClientSecret(cfg) : cfg.clientSecret });
      if (p !== 'apple') body.set('code_verifier', st.verifier);
      const r = await fetch(cfg.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body, signal: AbortSignal.timeout(10000) });
      const j = await r.json();
      if (!r.ok || !j.id_token) throw new Error('no id_token');
      // The ID token came straight from the provider's token endpoint over HTTPS, so its issuer is the provider
      // (OpenID Connect Core 3.1.3.7). We still check who it is for, when it expires and that it answers this sign-in.
      claims = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString());
    } catch { return fail('Could not confirm the sign-in with the provider. Try again.'); }
    const now = Math.floor(Date.now() / 1000);
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!cfg.issuers.includes(claims.iss) || !aud.includes(cfg.clientId) || !(claims.exp > now) || claims.nonce !== st.nonce) return fail('The sign-in answer did not check out. Try again.');
    if (!claims.email || !(claims.email_verified === true || claims.email_verified === 'true')) return fail('That account has no confirmed email address.');
    let name = claims.name || '';
    if (p === 'apple' && q.user) { try { const n = JSON.parse(q.user).name || {}; name = [n.firstName, n.lastName].filter(Boolean).join(' '); } catch { /* no name sent */ } }

    const ip = clientIp(req), ua = req.headers['user-agent'];
    let t, made = false;
    if (st.create) {
      const why = canCreate(st.name, ip);
      if (why) return fail(why);
      t = load(st.name); made = true;
    } else {
      if (!exists(st.name)) return fail('That workspace is gone.');
      t = load(st.name);
    }
    let session;
    try {
      session = t.ssoSignIn({ email: claims.email, name, invite: st.invite, join: st.join, setup: st.create ? { workspace: st.workspace, marketingOptOut: st.marketingOptOut === true } : null, ip, ua });
    } catch (e) {
      if (made) remove(st.name);
      return fail(e.status && e.status < 500 ? e.message : 'Something went wrong on the server.');
    }
    res.setHeader('Set-Cookie', [clear, session, wsCookie(st.name, 365 * 86400)]);
    res.writeHead(302, { Location: t.ssoWaitsOnTwoStep && t.ssoWaitsOnTwoStep(session) ? '/#/two-step' : '/#/home' });
    res.end();
  }
  web.get('/sso/:p/callback', (req, res, next) => callback(req, res).catch(next));
  web.post('/sso/:p/callback', express.urlencoded({ extended: false, limit: '64kb' }), (req, res, next) => callback(req, res).catch(next));

  // Files the start page and share pages need (styles, icons) come from the normal web folder.
  web.use(express.static(path.join(__dirname, '..', 'public'), { index: false, maxAge: 0 }));
  web.use('/api', (req, res) => res.status(404).json({ error: 'Open your workspace first.' }));
  web.use((req, res) => page(res, 404, 'Not found', 'There is nothing at this address.'));
  // eslint-disable-next-line no-unused-vars
  web.use((err, req, res, next) => { if (!opts.quiet) console.error(err); page(res, 500, 'Something went wrong', 'Try again in a moment.'); });

  // ---------- mail from outside: Postmark's or CloudMailin's inbound webhook (server/relay-cadence.js) ----------
  // The address after "+" is "<workspace>.<person>", so one inbound address serves every workspace.
  function inboundMail(req, res, given) {
    const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const want = String((opts.inbound && opts.inbound.secret) || '');
    const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
    if (want.length < 16 || !crypto.timingSafeEqual(h(given), h(want))) return reply(403, { error: 'Not allowed.' });
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 40 * 1024 * 1024) { reply(413, { error: 'Too large.' }); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (res.writableEnded) return;
      let p;
      try { p = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(400, { error: 'Not JSON.' }); }
      p = normalizeInbound(p, opts.inbound && opts.inbound.address);
      if (!p) return reply(400, { error: 'Not a message Nexa can read. Use Postmark JSON or CloudMailin JSON (Normalized).' });
      const hash = String((p && p.MailboxHash) || '').toLowerCase();
      const ws = hash.split('.')[0];
      if (!exists(ws)) return reply(200, { ok: true, dropped: 'no such workspace' });
      try { reply(200, load(ws).receiveMail(p, hash)); } catch (e) { if (!opts.quiet) console.error(e); reply(500, { error: 'Could not save the message.' }); }
    });
  }

  // ---------- making a workspace with email and password ----------
  const json = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  // the new workspace's own setup (server/app.js /api/setup) makes the owner and signs them in
  function setup(req, res, name) {
    const t = load(name);
    res.on('finish', () => { if (res.statusCode >= 400) remove(name); });
    req.url = '/api/setup';
    req.nexaCloudCreate = true;
    return t.app(req, res);
  }
  function readJson(req, limit = 64 * 1024) {
    return new Promise((resolve) => {
      const chunks = []; let size = 0, over = false;
      req.on('data', (c) => { size += c.length; if (size > limit) over = true; else chunks.push(c); });
      req.on('end', () => { if (over) return resolve(null); try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : null); } catch { resolve(null); } });
      req.on('error', () => resolve(null));
    });
  }
  async function contact(req, res) {
    const body = await readJson(req, 16 * 1024);
    if (!body) return json(res, 400, { error: 'Send the message as JSON.' });
    const clean = (v, n) => String(v || '').replace(/[\r\n]+/g, ' ').trim().slice(0, n);
    const name = clean(body.name, 100), email = clean(body.email, 254).toLowerCase();
    const message = String(body.message || '').trim().slice(0, 5000);
    if (!name) return json(res, 400, { error: 'Enter your name.' });
    if (!A.validEmail(email)) return json(res, 400, { error: 'Enter a valid email so we can reply.' });
    if (message.length < 2) return json(res, 400, { error: 'Write a short message.' });
    if (body.website) return json(res, 200, { ok: true }); // a field people never see: filled in by bots only
    if (!contactMail) return json(res, 503, { error: `Email ${contactTo} instead.`, email: contactTo });
    if (!contactLimit(clientIp(req))) return json(res, 429, { error: 'Too many messages from here. Try again in an hour.' });
    try {
      await contactMail.transport.sendMail({
        from: `"Astute Nexa contact form" <${contactMail.from}>`, to: contactTo, replyTo: `"${name.replace(/"/g, '')}" <${email}>`,
        subject: `Nexa contact: ${name}`, text: `From: ${name} <${email}>\n\n${message}`,
      });
    } catch (e) {
      if (!opts.quiet) console.error(e);
      return json(res, 502, { error: `We couldn’t send that just now. Email ${contactTo} instead.`, email: contactTo });
    }
    return json(res, 200, { ok: true });
  }

  // First call (no code): checks the details and emails a code. Second call: the same details with the ticket
  // and the code, and the workspace is made. /cloud/create/resend sends a new code for a ticket.
  async function createWithCode(req, res, p, name) {
    const body = await readJson(req);
    if (!body) return json(res, 400, { error: 'Send the sign-up details as JSON.' });
    const ip = clientIp(req);
    try {
      if (p === '/cloud/create/resend') return json(res, 200, await signupCodes.resend({ ticket: body.ticket, ip }));
      const why = canCreate(name, ip, false);
      if (why) return json(res, 400, { error: why });
      if (body.code === undefined) {
        if (!A.validEmail(String(body.email || '').trim())) return json(res, 400, { error: 'Enter a valid email.' });
        const pw = A.passwordProblem(body.password); if (pw) return json(res, 400, { error: pw });
        if (!body.name || !String(body.name).trim()) return json(res, 400, { error: 'Enter your name.' });
        const { ticket } = await signupCodes.start({ name, email: body.email, ip });
        return json(res, 200, { verify: true, ticket, email: String(body.email).trim() });
      }
      signupCodes.check({ ticket: body.ticket, name, email: body.email, code: body.code });
    } catch (e) {
      return json(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server.' });
    }
    const why = canCreate(name, ip);
    if (why) return json(res, 400, { error: why });
    // the body is read already: the setup route takes it from here (body-parser skips a finished request)
    const { ticket, code, ...details } = body; // eslint-disable-line no-unused-vars
    req.body = details;
    return setup(req, res, name);
  }

  // ---------- routing between the start page and workspaces ----------
  function handle(req, res) {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    // an add-on can answer requests that belong to no one workspace, such as a payment provider's webhook
    if (opts.addon && opts.addon.cloud && opts.addon.cloud({ req, res, path: p, exists, load, opts, contacts })) return;
    const mi = p.match(/^\/mail\/inbound\/([^/]{1,200})$/);
    if (mi && req.method === 'POST') { let s = ''; try { s = decodeURIComponent(mi[1]); } catch { /* bad address */ } return inboundMail(req, res, s); }
    // The bare address shows the start page itself (200, not a redirect), so site checks that read only
    // this one response, such as an affiliate network's verification tag, find what the start page holds.
    if (p === '/' && !exists(cookies(req)[WS_COOKIE])) { req.url = '/cloud/' + u.search; return web(req, res); }
    if (p === '/w' || p === '/w/') return redirect(res, '/cloud/', wsCookie('', 0));
    if (p === '/cloud/contact' && req.method === 'POST') {
      if (req.headers['x-nexa-csrf'] !== '1') return json(res, 403, { error: 'Missing request header.' });
      try { if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw 0; } catch { return json(res, 403, { error: 'Cross-site request blocked.' }); }
      contact(req, res).catch((e) => { if (!opts.quiet) console.error(e); if (!res.headersSent) json(res, 500, { error: 'Something went wrong on the server.' }); });
      return;
    }
    if ((p === '/cloud/create' || p === '/cloud/create/resend') && req.method === 'POST') {
      if (req.headers['x-nexa-csrf'] !== '1') { res.writeHead(403, { 'Content-Type': 'application/json' }); return res.end('{"error":"Missing request header."}'); }
      try { if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw 0; } catch { res.writeHead(403, { 'Content-Type': 'application/json' }); return res.end('{"error":"Cross-site request blocked."}'); }
      const name = u.searchParams.get('name') || '';
      if (signupCodes) { createWithCode(req, res, p, name).catch((e) => { if (!opts.quiet) console.error(e); if (!res.headersSent) json(res, 500, { error: 'Something went wrong on the server.' }); }); return; }
      if (p !== '/cloud/create') { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"Not found."}'); }
      const why = canCreate(name, clientIp(req));
      if (why) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: why })); }
      return setup(req, res, name);
    }
    if (p.startsWith('/cloud/') || p === '/cloud' || p.startsWith('/sso/')) return web(req, res);
    // Claude and other MCP clients look for sign-in details here, with the workspace's address after it (RFC 8414 and 9728)
    const wk = p.match(/^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)\/w\/([^/]+)(\/mcp)?$/);
    if (wk) {
      if (!exists(wk[2])) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"No workspace at this address."}'); }
      req.url = `/.well-known/${wk[1]}${wk[3] || ''}`;
      return load(wk[2]).app(req, res);
    }
    const m = p.match(/^\/w\/([^/]+)(\/.*)?$/);
    if (m) {
      if (!exists(m[1])) return page(res, 404, 'No workspace at this address', 'Check the link, or make a new workspace.');
      if (!m[2] || m[2] === '/') return redirect(res, '/' + u.search, wsCookie(m[1], 365 * 86400));
      req.url = m[2] + u.search;
      return load(m[1]).app(req, res);
    }
    const name = cookies(req)[WS_COOKIE];
    if (exists(name)) return load(name).app(req, res);
    return web(req, res);
  }

  const server = http.createServer(handle);
  server.on('upgrade', (req, socket, head) => {
    // a guest who opened a call link has no workspace cookie: the address names the workspace
    const g = req.url.match(/^\/w\/([^/?]+)(\/ws\/guest(?:\?.*)?)$/);
    if (g) {
      if (!exists(g[1])) return socket.destroy();
      req.url = g[2];
      return load(g[1]).server.emit('upgrade', req, socket, head);
    }
    const name = cookies(req)[WS_COOKIE];
    if (!exists(name)) return socket.destroy();
    load(name).server.emit('upgrade', req, socket, head);
  });
  // Every workspace's owners with their email and their choice about news and offers (server/marketing.js),
  // for updates about the service, and for the Marketing app.
  const contacts = (o) => workspaceContacts(wsRoot, o);
  // Closes a workspace that is open, so a newer copy of its file can be put in place. It opens again on the next visit.
  function release(name) {
    const t = tenants.get(name);
    if (t) { try { t.close(); } catch { /* already closed */ } tenants.delete(name); }
    return true;
  }
  return { server, handle, tenants, release, contacts, close: () => { for (const t of tenants.values()) t.close(); tenants.clear(); server.close(); } };
}

module.exports = { createCloud, providersFromEnv, validName, appleClientSecret };
