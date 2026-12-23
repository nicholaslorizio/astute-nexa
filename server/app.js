'use strict';
const PKG = require('../package.json');
// Link to the source, shown only where NEXA_SOURCE_URL is set.
const SOURCE_URL = process.env.NEXA_SOURCE_URL || null;
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const JSZip = require('jszip');
const { openDb } = require('./db');
const A = require('./auth');
const { sanitizeDocHtml, plainText, htmlText } = require('./sanitize');
const { htmlToDocx, docxToHtml } = require('./convert/docx');
const { gridToXlsx, xlsxToGrid, gridToCsv, csvToGrid } = require('./convert/xlsx');
const { deckToPptx, pptxToDeck } = require('./convert/pptx');
const { attachHuddle } = require('./huddle');
const { attachRelayCadence } = require('./relay-cadence');
const { attachMailImport } = require('./mail-import');
const { attachVault } = require('./vault');
const { attachAccount, isRemoved } = require('./account');
const { attachTwoStep } = require('./two-step');
const { attachSignInRules } = require('./sign-in-rules');
const { parsePhoto, sendPhoto } = require('./photos');
const seed = require('./seed');
const { createPlan, limitsFromEnv, needsPro } = require('./plan');
const { attachAdmin } = require('./admin');
const { attachMcp } = require('./mcp');
const { attachProposals } = require('./proposals');
const { attachCallNotes } = require('./callnotes');
const { attachCrews } = require('./crews');
const { serveAddon } = require('./addon');
const { createAssets } = require('./assets');
const { createMarketing } = require('./marketing');
const NexaHome = require('../shared/home');

const KINDS = ['doc', 'sheet', 'deck', 'folder', 'upload'];
const MAX_CONTENT = 25 * 1024 * 1024; // 25 MB per file
const VERSION_EVERY_MS = 5 * 60 * 1000;
const PERM_RANK = { none: 0, view: 1, edit: 2, owner: 3 };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => new HttpError(400, msg);

function createServer(opts = {}) {
  let vault = null;
  // An optional add-on (server/addon.js) adds paid features. Its hooks start empty and fill in when it attaches below.
  const addon = opts.addon || null;
  const hooks = {};
  const ssoRequired = (email, role) => !!(hooks.ssoRequired && hooks.ssoRequired(email, role));
  const ssoOnly = () => new HttpError(403, `This workspace signs in with ${hooks.ssoLabel()}. Use the Sign in with ${hooks.ssoLabel()} button.`);
  let plan = null; // set once the meta helpers exist, below
  let brand = () => null;
  const maxUpload = opts.maxUpload || 100 * 1024 * 1024; // uploads to Vault, 100 MB unless set
  const store = openDb(opts.dbPath || path.join(__dirname, '..', 'data', 'nexa.db'));
  const { one, all, run, tx } = store;
  const auth = A.createAuth(store, { secureCookies: !!opts.secureCookies, cookieName: opts.cookieName });
  const linkBase = opts.linkBase || ''; // '/w/<name>' when this workspace is one of many on a cloud host
  const loginLimit = A.rateLimiter(10, 15 * 60 * 1000);
  const app = express();
  app.disable('x-powered-by');
  // how many proxies sit in front of the server; on Render it's 2 (Cloudflare, then Render's own), see deploy/RENDER.md
  if (opts.trustProxy) app.set('trust proxy', Number.isInteger(opts.trustProxy) ? opts.trustProxy : 1);

  const audit = (req, action, target, detail) => run('INSERT INTO audit (at, user_id, action, target, detail, ip) VALUES (?,?,?,?,?,?)',
    Date.now(), req.user ? req.user.id : null, action, target || null, detail ? JSON.stringify(detail).slice(0, 2000) : null, req.ip || null);

  // ---------- security headers ----------
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:", "media-src 'self' blob:", "connect-src 'self' ws: wss:",
      "font-src 'self' data:", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
    ].join('; '));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=()');
    if (opts.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  // News and offers from Astute Nexa (server/marketing.js). The unsubscribe link in those emails works without
  // signing in and before any plan check, so it works for everyone, held workspaces too.
  const marketing = createMarketing({ store, linkBase, audit,
    publicUrl: String(opts.publicUrl || (opts.billing && opts.billing.publicUrl) || '').replace(/\/$/, '') });
  marketing.routes(app);

  // ---------- CSRF: mutating API calls need our header and a same-origin Origin ----------
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (req.get('x-nexa-csrf') !== '1') return res.status(403).json({ error: 'Missing request header.' });
    const origin = req.get('origin');
    if (origin) {
      try { if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Cross-site request blocked.' }); } catch { return res.status(403).json({ error: 'Bad origin.' }); }
    }
    next();
  });
  app.use(auth.attach);
  // someone an owner or admin asked for a new password, or who still needs two-step sign-in, can do only that first
  // (server/sign-in-rules.js; set up below, once two-step sign-in is)
  let signIn = null;
  app.use((req, res, next) => (signIn ? signIn.gate(req, res, next) : next()));
  app.use('/api/import', express.raw({ type: () => true, limit: MAX_CONTENT }));
  app.use('/api/mail/import', express.raw({ type: () => true, limit: MAX_CONTENT }));
  app.use('/api/upload', express.raw({ type: () => true, limit: maxUpload }));
  app.use('/api', express.json({ limit: MAX_CONTENT }));
  // An add-on with paid plans can hold a workspace until its owner picks one: hooks.gate(req) answers with the reason,
  // or null. Signing in, the workspace's state and the plan pages stay open, so the owner can pick a plan and pay.
  app.use((req, res, next) => {
    if (!hooks.gate) return next();
    let why = null;
    try { why = hooks.gate(req); } catch { why = null; }
    if (!why) return next();
    res.status(402).json({ error: why, plan_needed: true });
  });
  // An add-on can let owners and admins choose who uses each of its apps: hooks.appAccess(req) answers why this person
  // can't, or null. It runs for signed-in people only (an AI agent acting for its person counts as that person), and
  // a check that fails refuses the request rather than letting it through.
  app.use((req, res, next) => {
    if (!hooks.appAccess || !req.user) return next();
    let why = null;
    try { why = hooks.appAccess(req); } catch { why = 'Nexa could not check your access to this app. Try again in a moment.'; }
    if (!why) return next();
    res.status(403).json({ error: why, app_off: true });
  });
  // After anything that may add or remove a person or an AI assistant connection, an add-on can follow the change.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') res.on('finish', () => {
      if (hooks.afterChange) { try { hooks.afterChange(); } catch (e) { if (!opts.quiet) console.error('The add-on could not follow a change:', e.message); } }
    });
    next();
  });

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const userCount = () => one('SELECT COUNT(*) AS n FROM users').n;
  const workspaceName = () => (one("SELECT v FROM meta WHERE k = 'workspace'") || {}).v || 'Astute Nexa';
  const photoV = (uid) => (one('SELECT v FROM user_photos WHERE user_id = ?', uid) || {}).v || null;
  const publicUser = (u) => u && ({ id: u.id, email: u.email, name: u.name, role: u.role, title: u.title || '', photo_v: photoV(u.id), animal: u.animal || '' });

  const appsOffFor = (u) => { try { const a = hooks.appsOff(u); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; } };

  // ---------- session & setup ----------
  app.get('/api/state', (req, res) => {
    res.json({ setupNeeded: userCount() === 0, workspace: workspaceName(), user: publicUser(req.user), forgotByEmail: !!(account && account.canEmail()), sourceUrl: SOURCE_URL, version: PKG.version,
      linkBase, sso: opts.ssoProviders || [], cloud: opts.cloud || null, onlineCalls: opts.onlineCalls || null,
      plan: req.user ? plan.features() : null, brand: brand(), workspaceSso: hooks.ssoPublicInfo ? hooks.ssoPublicInfo() : null, update: require('./updater').publicStatus(),
      // a workspace waiting on its owner to pick a paid plan (see hooks.gate)
      planNeeded: !!(req.user && hooks.planNeeded && hooks.planNeeded()),
      // the add-on apps this person's owners and admins haven't given them (see hooks.appsOff)
      appsOff: req.user && hooks.appsOff ? appsOffFor(req.user) : [],
      // a step an owner or admin asked this person to do before anything else: 'password' or 'two_step'
      signInStep: req.user && signIn ? signIn.needs(req.user) : null,
      // after a Google or Apple sign-in, the second step this browser still has to finish: { app, phone }
      twoStepPending: req.user ? null : twoStep.pendingFor(req) });
  });

  app.post('/api/setup', wrap(async (req, res) => {
    if (opts.setupGate && !opts.setupGate(req)) throw new HttpError(403, 'Create a workspace from the start page.');
    const { workspace, name, email, password, sampleContent, marketingOptOut } = req.body || {};
    if (!A.validEmail(email)) throw bad('Enter a valid email.');
    const pw = A.passwordProblem(password); if (pw) throw bad(pw);
    if (!name || !String(name).trim()) throw bad('Enter your name.');
    const uid = A.id('u');
    tx(() => {
      if (userCount() > 0) throw new HttpError(409, 'This workspace is already set up.');
      run("INSERT OR REPLACE INTO meta (k, v) VALUES ('workspace', ?)", plainText(workspace || 'Astute Nexa', 80));
      // the owner's email stays with the workspace for account and service mail; the box on the start page says
      // whether they also want news and offers (unticked: they do), and when they chose is kept with it
      run('INSERT INTO users (id, email, name, pass_hash, role, created_at, marketing_opt_out, marketing_changed_at) VALUES (?,?,?,?,?,?,?,?)',
        uid, email.trim(), plainText(name, 80).trim(), A.hashPassword(password), 'owner', Date.now(), marketingOptOut === true ? 1 : 0, typeof marketingOptOut === 'boolean' ? Date.now() : null);
      run("INSERT OR REPLACE INTO meta (k, v) VALUES ('join_token', ?)", require('node:crypto').randomBytes(18).toString('base64url'));
      run("INSERT OR REPLACE INTO meta (k, v) VALUES ('join_enabled', '1')");
      run("INSERT OR REPLACE INTO meta (k, v) VALUES ('plan', 'free')");
      seed.channels(store, uid);
      if (sampleContent !== false) seed.files(store, uid);
    });
    req.user = { id: uid };
    audit(req, 'workspace.setup', uid);
    const token = auth.createSession(uid, req.get('user-agent'));
    res.setHeader('Set-Cookie', auth.cookieFor(token, auth.SESSION_TTL_MS));
    res.json({ ok: true });
  }));

  // two-step sign-in with an authenticator app (server/two-step.js)
  // mail and live updates are set up further down; two-step sign-in reaches them when someone signs in
  const twoStep = attachTwoStep({ store, auth, audit, HttpError, app, wrap, loginLimit, secretKey: opts.secretKey || null,
    mail: () => relay, push: (uid, msg) => { if (huddle) huddle.sendTo(uid, msg); } });
  signIn = attachSignInRules({ store, auth, audit, HttpError, app, twoStep, ssoRequired });

  app.post('/api/login', wrap(async (req, res) => {
    const { email, password } = req.body || {};
    const key = (req.ip || '') + '|' + String(email || '').toLowerCase();
    if (!loginLimit(key)) throw new HttpError(429, 'Too many sign-in attempts. Try again in 15 minutes.');
    const u = one('SELECT * FROM users WHERE email = ?', String(email || '').trim());
    if (!u || u.status !== 'active' || !A.verifyPassword(String(password || ''), u.pass_hash)) {
      req.user = u ? { id: u.id } : null;
      audit(req, 'auth.login_failed', null, { email: String(email || '').slice(0, 120) });
      throw new HttpError(401, 'Email or password is wrong.');
    }
    if (ssoRequired(u.email, u.role)) throw ssoOnly(); // owners keep their password, so a broken setup can't lock everyone out
    const ticket = twoStep.startLogin(u.id);
    if (ticket) return res.json({ twoStep: true, ticket, methods: twoStep.methods(u.id) }); // the password was right; the second step comes next
    const token = auth.createSession(u.id, req.get('user-agent'));
    req.user = u;
    audit(req, 'auth.login', u.id);
    res.setHeader('Set-Cookie', auth.cookieFor(token, auth.SESSION_TTL_MS));
    res.json({ ok: true, user: publicUser(u) });
  }));

  app.post('/api/logout', (req, res) => {
    auth.destroySession(req);
    res.setHeader('Set-Cookie', [auth.cookieFor('', 0), twoStep.clearPending()]); // and a Google sign-in still waiting on its second step
    res.json({ ok: true });
  });

  app.get('/api/me', auth.requireUser, (req, res) => res.json({ user: publicUser(req.user), workspace: workspaceName(),
    hasPassword: one('SELECT pass_hash FROM users WHERE id = ?', req.user.id).pass_hash !== A.SSO_ONLY }));
  app.patch('/api/me', auth.requireUser, wrap(async (req, res) => {
    const { name, title, animal, currentPassword, newPassword } = req.body || {};
    // the spirit animal: one of shared/stickers.js's animals, or '' for none
    if (animal !== undefined) {
      if (animal !== '' && animal !== null && !require('../shared/stickers').isAnimal(animal)) throw bad('Pick your spirit animal from the list.');
      run('UPDATE users SET animal = ? WHERE id = ?', animal || '', req.user.id);
    }
    if (name !== undefined) { if (!String(name).trim()) throw bad('Name cannot be empty.'); run('UPDATE users SET name = ? WHERE id = ?', plainText(name, 80).trim(), req.user.id); }
    if (title !== undefined) run('UPDATE users SET title = ? WHERE id = ?', plainText(title, 80), req.user.id);
    if (newPassword !== undefined) {
      const u = one('SELECT pass_hash FROM users WHERE id = ?', req.user.id);
      if (u.pass_hash !== A.SSO_ONLY && !A.verifyPassword(String(currentPassword || ''), u.pass_hash)) throw new HttpError(403, 'Current password is wrong.');
      const p = A.passwordProblem(newPassword); if (p) throw bad(p);
      if (u.pass_hash !== A.SSO_ONLY && A.verifyPassword(String(newPassword), u.pass_hash)) throw bad('Pick a password that is different from your current one.');
      run('UPDATE users SET pass_hash = ? WHERE id = ?', A.hashPassword(newPassword), req.user.id);
      signIn.passwordChanged(req.user.id);
      auth.destroyUserSessions(req.user.id);
      const token = auth.createSession(req.user.id, req.get('user-agent'));
      res.setHeader('Set-Cookie', auth.cookieFor(token, auth.SESSION_TTL_MS));
      audit(req, 'auth.password_changed', req.user.id);
    }
    res.json({ user: publicUser(one('SELECT * FROM users WHERE id = ?', req.user.id)) });
  }));
  // a profile photo is optional; without one, people show their initials
  app.put('/api/me/photo', auth.requireUser, (req, res) => {
    let p;
    try { p = parsePhoto((req.body || {}).photo); } catch (e) { throw bad(e.message); }
    run('INSERT INTO user_photos (user_id, data, v) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, v = excluded.v', req.user.id, p.data, Date.now());
    audit(req, 'profile.photo_set', req.user.id);
    res.json({ user: publicUser(req.user) });
  });
  app.delete('/api/me/photo', auth.requireUser, (req, res) => {
    run('DELETE FROM user_photos WHERE user_id = ?', req.user.id);
    audit(req, 'profile.photo_removed', req.user.id);
    res.json({ user: publicUser(req.user) });
  });
  app.get('/api/photos/u/:id', auth.requireUser, (req, res) => sendPhoto(res, one('SELECT data FROM user_photos WHERE user_id = ?', req.params.id)));

  // ---------- people & admin ----------
  app.get('/api/users', auth.requireUser, (req, res) => {
    const rows = all('SELECT u.id, u.email, u.name, u.role, u.title, u.status, u.last_login, u.created_at, p.v AS photo_v, (u.totp_secret IS NOT NULL) AS two_step FROM users u LEFT JOIN user_photos p ON p.user_id = u.id ORDER BY u.name COLLATE NOCASE').filter((u) => !isRemoved(u));
    const admin = A.RANK[req.user.role] >= A.RANK.admin;
    res.json({ users: rows.filter((u) => admin || u.status === 'active').map((u) => (admin ? { ...u, two_step: !!u.two_step } : { id: u.id, email: u.email, name: u.name, role: u.role, title: u.title, photo_v: u.photo_v })) });
  });

  app.post('/api/invites', auth.requireUser, (req, res) => {
    if (!plan.allows('invite', req.user)) throw new HttpError(403, 'Your role is not allowed to invite people to this workspace.');
    const { email, role } = req.body || {};
    if (!A.validEmail(email)) throw bad('Enter a valid email.');
    if (!['admin', 'member', 'guest'].includes(role)) throw bad('Pick a role: admin, member or guest.');
    if (role === 'admin' && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can invite admins.');
    if (req.user.role === 'member' && role !== 'member' && role !== 'guest') throw new HttpError(403, 'Members can invite members and guests.');
    if (req.user.role === 'guest' && role !== 'guest') throw new HttpError(403, 'Guests can only invite other guests.');
    if (one('SELECT id FROM users WHERE email = ?', email.trim())) throw new HttpError(409, 'That person already has an account.');
    const token = require('node:crypto').randomBytes(24).toString('base64url');
    run('INSERT INTO invites (token_hash, email, role, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?)',
      A.sha256(token), email.trim(), role, req.user.id, Date.now(), Date.now() + 7 * 86400000);
    audit(req, 'user.invited', email.trim(), { role });
    res.json({ token, path: `${linkBase}/#/invite/${token}`, expiresInDays: 7 });
  });
  app.get('/api/invites/:token', (req, res) => {
    const inv = one('SELECT email, role, expires_at, used_at FROM invites WHERE token_hash = ?', A.sha256(req.params.token));
    if (!inv || inv.used_at || inv.expires_at < Date.now()) return res.status(404).json({ error: 'This invite link is not valid any more.' });
    res.json({ email: inv.email, role: inv.role, workspace: workspaceName() });
  });
  app.post('/api/invites/:token/accept', wrap(async (req, res) => {
    const { name, password } = req.body || {};
    const p = A.passwordProblem(password); if (p) throw bad(p);
    if (!name || !String(name).trim()) throw bad('Enter your name.');
    const th = A.sha256(req.params.token);
    const uid = A.id('u');
    tx(() => {
      const inv = one('SELECT * FROM invites WHERE token_hash = ?', th);
      if (!inv || inv.used_at || inv.expires_at < Date.now()) throw new HttpError(404, 'This invite link is not valid any more.');
      if (one('SELECT id FROM users WHERE email = ?', inv.email)) throw new HttpError(409, 'That person already has an account.');
      if (ssoRequired(inv.email, inv.role)) throw ssoOnly();
      run('INSERT INTO users (id, email, name, pass_hash, role, created_at) VALUES (?,?,?,?,?,?)', uid, inv.email, plainText(name, 80).trim(), A.hashPassword(password), inv.role, Date.now());
      run('UPDATE invites SET used_at = ? WHERE token_hash = ?', Date.now(), th);
      if (inv.role !== 'guest') {
        for (const c of all("SELECT id FROM channels WHERE kind = 'public' AND archived = 0 AND name = 'general'")) {
          run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)', c.id, uid, Date.now());
        }
      }
    });
    req.user = { id: uid };
    audit(req, 'user.joined', uid);
    const token = auth.createSession(uid, req.get('user-agent'));
    res.setHeader('Set-Cookie', auth.cookieFor(token, auth.SESSION_TTL_MS));
    res.json({ ok: true });
  }));

  app.patch('/api/users/:id', auth.requireRole('admin'), (req, res) => {
    const target = one('SELECT * FROM users WHERE id = ?', req.params.id);
    if (!target) throw new HttpError(404, 'No such person.');
    const { role, status, name, title } = req.body || {};
    const owners = one("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND status = 'active'").n;
    if (target.role === 'owner' && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can change another owner.');
    if ((name !== undefined || title !== undefined) && target.role === 'admin' && target.id !== req.user.id && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can change an admin\'s name or title.');
    // An add-on that bills per person can ask for a confirm first when the change adds someone (a guest made a member,
    // or an account turned back on). The screens show it and send confirm_seat; anything else gets the numbers back.
    const allowed = (role === undefined || (A.ROLES.includes(role) && (!['owner', 'admin'].includes(role) || req.user.role === 'owner')))
      && (status === undefined || ['active', 'disabled'].includes(status));
    const held = allowed && hooks.seatConfirm ? hooks.seatConfirm({ target, role, status, confirmed: (req.body || {}).confirm_seat === true }) : null;
    if (held) return res.status(409).json(held);
    if (role !== undefined) {
      if (!A.ROLES.includes(role)) throw bad('Unknown role.');
      if ((role === 'owner' || role === 'admin') && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can grant admin or owner.');
      if (target.role === 'owner' && role !== 'owner' && owners <= 1) throw new HttpError(409, 'The workspace needs at least one owner.');
      run('UPDATE users SET role = ? WHERE id = ?', role, target.id);
    }
    // an admin can fix someone's name or job title (an owner's only by an owner, checked above)
    let renamed = null;
    if (name !== undefined) { const n = plainText(String(name), 80).trim(); if (!n) throw bad('Name cannot be empty.'); if (n !== target.name) renamed = { from: target.name, to: n }; run('UPDATE users SET name = ? WHERE id = ?', n, target.id); }
    if (title !== undefined) run('UPDATE users SET title = ? WHERE id = ?', plainText(String(title), 80).trim(), target.id);
    if (status !== undefined) {
      if (!['active', 'disabled'].includes(status)) throw bad('Unknown status.');
      if (target.id === req.user.id && status === 'disabled') throw bad('You cannot disable yourself.');
      if (target.role === 'owner' && status === 'disabled' && owners <= 1) throw new HttpError(409, 'The workspace needs at least one owner.');
      run('UPDATE users SET status = ? WHERE id = ?', status, target.id);
      if (status === 'disabled') { auth.destroyUserSessions(target.id); huddle.kick(target.id); }
    }
    audit(req, 'user.updated', target.id, { role, status, ...(name !== undefined ? { name: true } : {}), ...(renamed ? { renamed } : {}), ...(title !== undefined ? { title: true } : {}) });
    // the add-on carries a new name to the person's other records (their HR record, Circle profile, contact card)
    if (renamed && hooks.renamed) { try { hooks.renamed({ userId: target.id, email: target.email, ...renamed }); } catch (e) { if (!opts.quiet) console.error('The add-on could not carry a new name:', e.message); } }
    res.json({ ok: true });
  });

  // Pro adds search: by words in the action or target, by person, and by date range, plus a CSV export.
  function auditQuery(q, limit) {
    const where = ['a.at < ?'];
    const args = [+q.before || Date.now() + 1];
    if (plan.isPro()) {
      if (q.q) { where.push("(a.action LIKE ? ESCAPE '\\' OR a.target LIKE ? ESCAPE '\\' OR a.detail LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')"); const w = '%' + String(q.q).slice(0, 100).replace(/[\\%_]/g, (c) => '\\' + c) + '%'; args.push(w, w, w, w); }
      if (q.user) { where.push('a.user_id = ?'); args.push(String(q.user)); }
      if (+q.from) { where.push('a.at >= ?'); args.push(+q.from); }
      if (+q.to) { where.push('a.at <= ?'); args.push(+q.to); }
    }
    return all(`SELECT a.*, u.name AS user_name, CASE WHEN json_valid(a.detail) THEN json_extract(a.detail, '$.agent_name') END AS agent_name FROM audit a LEFT JOIN users u ON u.id = a.user_id
      WHERE ${where.join(' AND ')} ORDER BY a.at DESC LIMIT ${limit}`, ...args);
  }
  // Everyone sees their own lines of the activity log (their sign-ins, failed ones included, and what they and their
  // AI agents changed), and nobody else's. The whole log stays with owners and admins.
  app.get('/api/me/activity', auth.requireUser, (req, res) => {
    const before = +req.query.before || Date.now() + 1;
    const events = all(`SELECT a.at, a.action, a.target, a.ip, CASE WHEN json_valid(a.detail) THEN json_extract(a.detail, '$.agent_name') END AS agent_name
      FROM audit a WHERE a.user_id = ? AND a.at < ? ORDER BY a.at DESC LIMIT 200`, req.user.id, before);
    res.json({ events });
  });
  app.get('/api/audit', auth.requireRole('admin'), (req, res) => {
    if (!plan.isPro() && (req.query.q || req.query.user || req.query.from || req.query.to)) throw needsPro(HttpError, 'Searching the activity log');
    res.json({ events: auditQuery(req.query, 200), searchable: plan.isPro() });
  });
  app.get('/api/audit.csv', auth.requireRole('admin'), (req, res) => {
    if (!plan.isPro()) throw needsPro(HttpError, 'Exporting the activity log');
    const cell = (v) => { let t = v === null || v === undefined ? '' : String(v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const rows = auditQuery(req.query, 50000);
    const lines = [['time (UTC)', 'person', 'action', 'target', 'detail', 'ip'].join(',')];
    for (const r of rows) lines.push([new Date(r.at).toISOString(), r.agent_name ? `${r.agent_name} (agent of ${r.user_name || 'a former member'})` : r.user_name || '', r.action, r.target || '', r.detail || '', r.ip || ''].map(cell).join(','));
    audit(req, 'audit.exported', null, { rows: rows.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="nexa-activity-log.csv"');
    res.end(lines.join('\r\n') + '\r\n');
  });

  // ---------- files ----------
  // A file in the trash, or inside a folder in the trash, is closed to everyone but its owner
  // until the owner puts it back.
  function filePerm(user, file) {
    if (!file || !user) return 'none';
    // an add-on can wall a person off from a folder and everything in it, whatever else they have there
    if (hooks.walled) {
      let w = file;
      for (let depth = 0; w && depth < 32; depth++) {
        if (hooks.walled(user, w.id)) return 'none';
        const pid = w.parent_id !== undefined ? w.parent_id : (one('SELECT parent_id FROM files WHERE id = ?', w.id) || {}).parent_id;
        w = pid ? one('SELECT id, parent_id FROM files WHERE id = ?', pid) : null;
      }
    }
    if (file.owner_id === user.id) return 'owner';
    let best = 'none';
    let cur = file;
    for (let depth = 0; cur && depth < 32; depth++) {
      if (cur.owner_id === user.id) return 'owner';
      const trashed = cur.trashed !== undefined ? cur.trashed : (one('SELECT trashed FROM files WHERE id = ?', cur.id) || {}).trashed;
      if (trashed) return 'none';
      const s = one('SELECT perm FROM file_shares WHERE file_id = ? AND user_id = ?', cur.id, user.id);
      if (s && PERM_RANK[s.perm] > PERM_RANK[best]) best = s.perm;
      if (user.role !== 'guest' && PERM_RANK[cur.workspace_perm] > PERM_RANK[best]) best = cur.workspace_perm;
      cur = cur.parent_id ? one('SELECT id, owner_id, parent_id, workspace_perm, trashed FROM files WHERE id = ?', cur.parent_id) : null;
    }
    return best;
  }
  function loadFile(req, min) {
    const f = one('SELECT * FROM files WHERE id = ?', req.params.id);
    if (!f) throw new HttpError(404, 'File not found.');
    const perm = filePerm(req.user, f);
    if (PERM_RANK[perm] < PERM_RANK[min]) throw new HttpError(perm === 'none' ? 404 : 403, perm === 'none' ? 'File not found.' : 'You can view this file but not change it.');
    return { f, perm };
  }
  const meta = (f, perm, extra = {}) => ({
    id: f.id, kind: f.kind, title: f.title, owner_id: f.owner_id, owner_name: f.owner_name, parent_id: f.parent_id,
    mime: f.mime, size: f.size, version: f.version, starred: !!f.starred, trashed: !!f.trashed,
    workspace_perm: f.workspace_perm, created_at: f.created_at, updated_at: f.updated_at, updated_by: f.updated_by, perm,
    made_by_agent: f.agent_id ? (one('SELECT name FROM agents WHERE id = ?', f.agent_id) || {}).name || null : null, ...extra,
  });
  function cleanContent(kind, content) {
    if (kind === 'doc') {
      const c = typeof content === 'object' && content ? content : { html: String(content || '') };
      return JSON.stringify({ html: sanitizeDocHtml(c.html || '') });
    }
    if (kind === 'sheet' || kind === 'deck') {
      const s = typeof content === 'string' ? content : JSON.stringify(content || {});
      JSON.parse(s);
      if (kind === 'deck') return JSON.stringify(cleanDeck(JSON.parse(s)));
      return s;
    }
    return null;
  }
  const DECK_TYPES = ['text', 'shape', 'image', 'icon', 'chart'];
  const DECK_ANIMS = ['fade', 'rise', 'zoom', 'wipe', 'pop'];
  function cleanChart(c) {
    c = c && typeof c === 'object' ? c : {};
    const labels = (Array.isArray(c.labels) ? c.labels : []).slice(0, 12).map((x) => String(x == null ? '' : x).slice(0, 40));
    return { kind: ['bar', 'line', 'pie', 'donut'].includes(c.kind) ? c.kind : 'bar', labels,
      values: labels.map((_, i) => { const v = +((Array.isArray(c.values) ? c.values : [])[i]); return Number.isFinite(v) ? v : 0; }) };
  }
  function cleanDeck(d) {
    const slides = Array.isArray(d.slides) ? d.slides.slice(0, 500) : [];
    return {
      theme: typeof d.theme === 'string' ? d.theme.slice(0, 30) : 'aurora',
      slides: slides.map((s) => ({
        id: String(s.id || '').slice(0, 40), bg: typeof s.bg === 'string' ? s.bg.slice(0, 80) : undefined, // 80 so a two-color gradient background isn't cut off
        notes: plainText(s.notes, 20000), transition: typeof s.transition === 'string' ? s.transition.slice(0, 20) : undefined,
        elements: (Array.isArray(s.elements) ? s.elements : []).slice(0, 200).map((e) => ({
          id: String(e.id || '').slice(0, 40), type: DECK_TYPES.includes(e.type) ? e.type : 'text',
          x: +e.x || 0, y: +e.y || 0, w: +e.w || 100, h: +e.h || 50, r: +e.r || 0,
          text: e.text !== undefined ? plainText(e.text, 20000) : undefined,
          src: typeof e.src === 'string' && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(e.src) ? e.src : undefined,
          // icons, charts, entrance animations and the brand mark used to be dropped here, so they vanished on save
          name: e.type === 'icon' && typeof e.name === 'string' && /^[a-z0-9-]{1,40}$/i.test(e.name) ? e.name : undefined,
          chart: e.type === 'chart' ? cleanChart(e.chart) : undefined,
          anim: typeof e.anim === 'string' && DECK_ANIMS.includes(e.anim) ? e.anim : undefined,
          brand: e.brand === true ? true : undefined,
          style: e.style && typeof e.style === 'object' ? JSON.parse(JSON.stringify(e.style)) : {},
        })),
      })),
    };
  }
  const defaultContent = (kind) => ({
    doc: JSON.stringify({ html: '<h1>Untitled document</h1><p></p>' }),
    sheet: JSON.stringify({ sheets: [{ name: 'Sheet1', cells: {} }] }),
    deck: JSON.stringify({ theme: 'aurora', slides: [{ id: 's1', elements: [
      { id: 'e1', type: 'text', x: 80, y: 190, w: 800, h: 90, text: 'Your big idea', style: { size: 60, bold: true } },
      { id: 'e2', type: 'text', x: 80, y: 290, w: 800, h: 50, text: 'Click to add a subtitle', style: { size: 26, color: '#9AA3C7' } },
    ] }] }),
  })[kind] ?? null;

  function insertFile(user, { kind, title, parent_id, content, blob, mime, size }) {
    if (!KINDS.includes(kind)) throw bad('Unknown file type.');
    if (user.role === 'guest' && !parent_id) throw new HttpError(403, 'Guests can only add files inside folders shared with them.');
    if (parent_id) {
      const parent = one('SELECT * FROM files WHERE id = ?', parent_id);
      if (!parent || parent.kind !== 'folder' || PERM_RANK[filePerm(user, parent)] < PERM_RANK.edit) throw new HttpError(403, 'You cannot add files to that folder.');
    }
    const fid = A.id('f');
    const now = Date.now();
    const body = content !== undefined && content !== null ? cleanContent(kind, content) : defaultContent(kind);
    run(`INSERT INTO files (id, kind, title, owner_id, parent_id, content, blob, mime, size, created_at, updated_at, updated_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, fid, kind, plainText(title || 'Untitled', 200).trim() || 'Untitled', user.id, parent_id || null,
      body, blob || null, mime || null, size || (body ? Buffer.byteLength(body) : 0), now, now, user.id);
    return one('SELECT * FROM files WHERE id = ?', fid);
  }

  app.get('/api/files', auth.requireUser, (req, res) => {
    const u = req.user;
    const view = req.query.view || 'mine';
    const base = `SELECT f.id, f.kind, f.title, f.owner_id, u.name AS owner_name, f.parent_id, f.mime, f.size, f.version, f.starred,
                  f.trashed, f.workspace_perm, f.created_at, f.updated_at, f.updated_by FROM files f JOIN users u ON u.id = f.owner_id`;
    let rows;
    if (view === 'trash') rows = all(`${base} WHERE f.owner_id = ? AND f.trashed = 1 ORDER BY f.updated_at DESC`, u.id);
    else if (view === 'shared') rows = all(`${base} WHERE f.trashed = 0 AND f.owner_id != ? AND (f.id IN (SELECT file_id FROM file_shares WHERE user_id = ?) OR (f.workspace_perm != 'none' AND ? != 'guest')) ORDER BY f.updated_at DESC`, u.id, u.id, u.role)
      .filter((f) => filePerm(u, f) !== 'none'); // leaves out files inside a folder in the trash
    else if (view === 'recent') rows = all(`${base} WHERE f.trashed = 0 AND f.kind != 'folder' ORDER BY f.updated_at DESC LIMIT 400`).filter((f) => filePerm(u, f) !== 'none').slice(0, 40);
    else if (view === 'starred') rows = all(`${base} WHERE f.trashed = 0 AND f.starred = 1 AND f.owner_id = ? ORDER BY f.updated_at DESC`, u.id);
    else if (req.query.parent) {
      const parent = one('SELECT * FROM files WHERE id = ?', req.query.parent);
      if (!parent || filePerm(u, parent) === 'none') throw new HttpError(404, 'Folder not found.');
      rows = all(`${base} WHERE f.trashed = 0 AND f.parent_id = ? ORDER BY f.kind = 'folder' DESC, f.title COLLATE NOCASE`, parent.id);
    } else rows = all(`${base} WHERE f.trashed = 0 AND f.owner_id = ? AND f.parent_id IS NULL ORDER BY f.kind = 'folder' DESC, f.updated_at DESC`, u.id);
    if (req.query.kind) rows = rows.filter((f) => f.kind === req.query.kind);
    rows = rows.filter((f) => !(f.title.startsWith('._') || ['.DS_Store', 'desktop.ini', 'Thumbs.db'].includes(f.title)));
    res.json({ files: rows.map((f) => meta(f, filePerm(u, f))) });
  });

  app.post('/api/files', auth.requireUser, (req, res) => {
    const f = insertFile(req.user, req.body || {});
    audit(req, 'file.created', f.id, { kind: f.kind });
    res.status(201).json({ file: meta(f, 'owner') });
  });

  app.get('/api/files/:id', auth.requireUser, (req, res) => {
    const { f, perm } = loadFile(req, 'view');
    const owner = one('SELECT name FROM users WHERE id = ?', f.owner_id);
    const crumbs = [];
    let p = f.parent_id ? one('SELECT id, title, parent_id, owner_id, workspace_perm FROM files WHERE id = ?', f.parent_id) : null;
    while (p && crumbs.length < 32) { if (filePerm(req.user, p) !== 'none') crumbs.unshift({ id: p.id, title: p.title }); p = p.parent_id ? one('SELECT id, title, parent_id, owner_id, workspace_perm FROM files WHERE id = ?', p.parent_id) : null; }
    res.json({ file: meta({ ...f, owner_name: owner && owner.name }, perm, { crumbs }), content: f.content ? JSON.parse(f.content) : null });
  });

  app.put('/api/files/:id', auth.requireUser, (req, res) => {
    const { f } = loadFile(req, 'edit');
    if (!['doc', 'sheet', 'deck'].includes(f.kind)) throw bad('Only documents, grids and decks have editable content.');
    const { content, baseVersion, title } = req.body || {};
    if (baseVersion !== undefined && +baseVersion !== f.version) {
      const by = one('SELECT name FROM users WHERE id = ?', f.updated_by);
      return res.status(409).json({ error: `${by ? by.name : 'Someone'} saved a newer version. Reload to see it.`, version: f.version });
    }
    const body = cleanContent(f.kind, content);
    const now = Date.now();
    tx(() => {
      const last = one('SELECT created_at FROM file_versions WHERE file_id = ? ORDER BY version DESC LIMIT 1', f.id);
      if (!last || now - last.created_at > VERSION_EVERY_MS || f.updated_by !== req.user.id) {
        keepVersion(f);
      }
      run('UPDATE files SET content = ?, size = ?, version = version + 1, updated_at = ?, updated_by = ?, title = COALESCE(?, title) WHERE id = ?',
        body, Buffer.byteLength(body), now, req.user.id, title !== undefined ? plainText(title, 200).trim() || 'Untitled' : null, f.id);
    });
    const nf = one('SELECT * FROM files WHERE id = ?', f.id);
    huddle.notifyFile(nf.id, { t: 'file.saved', id: nf.id, version: nf.version, by: req.user.id, byName: req.user.name });
    res.json({ version: nf.version, updated_at: nf.updated_at });
  });

  app.patch('/api/files/:id', auth.requireUser, (req, res) => {
    const b = req.body || {};
    const { f, perm } = loadFile(req, 'view');
    const needs = (min) => { if (PERM_RANK[perm] < PERM_RANK[min]) throw new HttpError(403, 'You do not have permission for that.'); };
    if (b.title !== undefined) { needs('edit'); run('UPDATE files SET title = ?, updated_at = ? WHERE id = ?', plainText(b.title, 200).trim() || 'Untitled', Date.now(), f.id); }
    if (b.starred !== undefined) { needs('owner'); run('UPDATE files SET starred = ? WHERE id = ?', b.starred ? 1 : 0, f.id); }
    if (b.trashed !== undefined) { needs('owner'); run('UPDATE files SET trashed = ?, updated_at = ? WHERE id = ?', b.trashed ? 1 : 0, Date.now(), f.id); audit(req, b.trashed ? 'file.trashed' : 'file.restored', f.id); }
    if (b.workspace_perm !== undefined) {
      needs('owner');
      if (!['none', 'view', 'edit'].includes(b.workspace_perm)) throw bad('Unknown sharing level.');
      run('UPDATE files SET workspace_perm = ? WHERE id = ?', b.workspace_perm, f.id);
      audit(req, 'file.workspace_share', f.id, { perm: b.workspace_perm });
    }
    if (b.parent_id !== undefined) {
      needs('owner');
      if (b.parent_id) {
        const parent = one('SELECT * FROM files WHERE id = ?', b.parent_id);
        if (!parent || parent.kind !== 'folder' || PERM_RANK[filePerm(req.user, parent)] < PERM_RANK.edit) throw new HttpError(403, 'You cannot move files into that folder.');
        let p = parent;
        for (let i = 0; p && i < 32; i++) { if (p.id === f.id) throw bad('A folder cannot go inside itself.'); p = p.parent_id ? one('SELECT * FROM files WHERE id = ?', p.parent_id) : null; }
      }
      run('UPDATE files SET parent_id = ? WHERE id = ?', b.parent_id || null, f.id);
    }
    const nf = one('SELECT f.*, u.name AS owner_name FROM files f JOIN users u ON u.id = f.owner_id WHERE f.id = ?', f.id);
    res.json({ file: meta(nf, perm) });
  });

  app.delete('/api/files/:id', auth.requireUser, (req, res) => {
    const { f } = loadFile(req, 'owner');
    if (!f.trashed) throw bad('Move the file to the trash first.');
    run('DELETE FROM files WHERE id = ?', f.id);
    audit(req, 'file.deleted', f.id, { title: f.title });
    res.json({ ok: true });
  });

  app.get('/api/files/:id/shares', auth.requireUser, (req, res) => {
    const { f } = loadFile(req, 'view');
    res.json({ workspace_perm: f.workspace_perm, shares: all('SELECT s.user_id, s.perm, u.name, u.email FROM file_shares s JOIN users u ON u.id = s.user_id WHERE s.file_id = ?', f.id) });
  });
  app.put('/api/files/:id/shares', auth.requireUser, (req, res) => {
    const { f } = loadFile(req, 'owner');
    const list = Array.isArray(req.body && req.body.shares) ? req.body.shares : [];
    tx(() => {
      run('DELETE FROM file_shares WHERE file_id = ?', f.id);
      for (const s of list.slice(0, 500)) {
        if (!['view', 'edit'].includes(s.perm) || s.user_id === f.owner_id) continue;
        if (!one("SELECT id FROM users WHERE id = ? AND status = 'active'", s.user_id)) continue;
        run('INSERT INTO file_shares (file_id, user_id, perm) VALUES (?,?,?)', f.id, s.user_id, s.perm);
      }
    });
    audit(req, 'file.shared', f.id, { count: list.length });
    res.json({ ok: true });
  });

  // Saves the file's current content as a version, unless that version is already kept (a named
  // version of the current content is). Free keeps the newest 100, Pro the newest 500; named ones stay.
  function keepVersion(f) {
    if (!one('SELECT 1 AS x FROM file_versions WHERE file_id = ? AND version = ?', f.id, f.version)) {
      run('INSERT INTO file_versions (file_id, version, title, content, created_at, created_by) VALUES (?,?,?,?,?,?)', f.id, f.version, f.title, f.content, f.updated_at, f.updated_by);
    }
    const kept = plan.limits().versionsKept;
    run(`DELETE FROM file_versions WHERE file_id = ? AND label IS NULL AND blob IS NULL AND id NOT IN
      (SELECT id FROM file_versions WHERE file_id = ? AND label IS NULL AND blob IS NULL ORDER BY version DESC LIMIT ${kept})`, f.id, f.id);
  }
  app.get('/api/files/:id/versions', auth.requireUser, (req, res) => {
    const { f } = loadFile(req, 'view');
    const named = one('SELECT label FROM file_versions WHERE file_id = ? AND version = ?', f.id, f.version);
    res.json({ current: f.version, current_label: (named && named.label) || null, kind: f.kind, can_name: plan.isPro(),
      versions: all(`SELECT v.version, v.created_at, v.size, v.label, u.name AS by FROM file_versions v LEFT JOIN users u ON u.id = v.created_by
      WHERE v.file_id = ? AND NOT (v.version = ? AND v.label IS NOT NULL) ORDER BY v.version DESC`, f.id, f.version) });
  });
  // Pro: give a version a name, so it is kept for good. Without a version number it names the current one.
  app.post('/api/files/:id/versions/name', auth.requireUser, (req, res) => {
    if (!plan.isPro()) throw needsPro(HttpError, 'Naming versions');
    const { f } = loadFile(req, 'edit');
    const b = req.body || {};
    const label = plainText(b.label, 80).trim() || null;
    const ver = b.version === undefined || b.version === null ? f.version : +b.version;
    if (ver === f.version && f.kind !== 'upload') {
      if (!label) { run('UPDATE file_versions SET label = NULL WHERE file_id = ? AND version = ?', f.id, ver); }
      else if (one('SELECT 1 AS x FROM file_versions WHERE file_id = ? AND version = ?', f.id, ver)) run('UPDATE file_versions SET label = ? WHERE file_id = ? AND version = ?', label, f.id, ver);
      else run('INSERT INTO file_versions (file_id, version, title, content, created_at, created_by, label) VALUES (?,?,?,?,?,?,?)', f.id, f.version, f.title, f.content, f.updated_at, f.updated_by, label);
    } else {
      if (!one('SELECT 1 AS x FROM file_versions WHERE file_id = ? AND version = ?', f.id, ver)) throw new HttpError(404, 'Version not found.');
      run('UPDATE file_versions SET label = ? WHERE file_id = ? AND version = ?', label, f.id, ver);
    }
    audit(req, label ? 'file.version_named' : 'file.version_unnamed', f.id, { version: ver, label });
    res.json({ version: ver, label });
  });
  app.get('/api/files/:id/versions/:v', auth.requireUser, (req, res) => {
    const { f } = loadFile(req, 'view');
    const v = one('SELECT * FROM file_versions WHERE file_id = ? AND version = ?', f.id, +req.params.v);
    if (!v) throw new HttpError(404, 'Version not found.');
    res.json({ version: v.version, content: v.content ? JSON.parse(v.content) : null });
  });
  app.post('/api/files/:id/versions/:v/restore', auth.requireUser, (req, res) => {
    const { f } = loadFile(req, 'edit');
    const v = one('SELECT * FROM file_versions WHERE file_id = ? AND version = ?', f.id, +req.params.v);
    if (!v) throw new HttpError(404, 'Version not found.');
    tx(() => {
      if (f.kind === 'upload') {
        if (!v.blob) throw bad('That version has no saved copy of the file.');
        run('INSERT INTO file_versions (file_id, version, title, blob, mime, size, created_at, created_by) VALUES (?,?,?,?,?,?,?,?)', f.id, f.version, f.title, f.blob, f.mime, f.size, f.updated_at, f.updated_by);
        run('UPDATE files SET blob = ?, size = ?, mime = COALESCE(?, mime), version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?', v.blob, v.size, v.mime, Date.now(), req.user.id, f.id);
        return;
      }
      keepVersion(f);
      run('UPDATE files SET content = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?', v.content, Date.now(), req.user.id, f.id);
    });
    audit(req, 'file.version_restored', f.id, { version: v.version });
    res.json({ version: f.version + 1 });
  });

  // ---------- import / export ----------
  // A Word file's own created and modified dates, so an imported library keeps its history.
  async function officeDates(buf) {
    try {
      const zip = await JSZip.loadAsync(buf);
      const core = zip.file('docProps/core.xml');
      if (!core) return {};
      const xml = await core.async('string');
      const pick = (tag) => { const m = xml.match(new RegExp(`<dcterms:${tag}[^>]*>([^<]+)</dcterms:${tag}>`)); const t = m ? Date.parse(m[1]) : NaN; return Number.isFinite(t) ? t : null; };
      return { created: pick('created'), modified: pick('modified') };
    } catch { return {}; }
  }
  const IMPORTABLE = ['docx', 'xlsx', 'csv', 'pptx', 'html', 'htm', 'txt', 'md'];
  // The folder at path under parent (the person's own top level when parent is null), made where missing.
  function folderAt(user, parent_id, pathText) {
    let cur = parent_id || null;
    for (const seg of String(pathText || '').split(/[\\/]+/).map((x) => plainText(x, 200).trim()).filter((x) => x && x !== '.' && x !== '..').slice(0, 20)) {
      const hit = one(`SELECT id FROM files WHERE kind = 'folder' AND trashed = 0 AND title = ? AND owner_id = ? AND ${cur ? 'parent_id = ?' : 'parent_id IS NULL'}`,
        ...(cur ? [seg, user.id, cur] : [seg, user.id]));
      cur = hit ? hit.id : insertFile(user, { kind: 'folder', title: seg, parent_id: cur }).id;
    }
    return cur;
  }
  async function importOne(user, { name, buf, parent_id, modified, bulk }) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    const title = name.replace(/\.[^.]+$/, '');
    if (bulk) vault.checkQuota(user.id, buf.length); // a whole library could fill the workspace
    let f;
    try {
      if (ext === 'docx') f = insertFile(user, { kind: 'doc', title, parent_id, content: { html: await docxToHtml(buf) } });
      else if (ext === 'xlsx') f = insertFile(user, { kind: 'sheet', title, parent_id, content: await xlsxToGrid(buf) });
      else if (ext === 'csv') f = insertFile(user, { kind: 'sheet', title, parent_id, content: csvToGrid(buf.toString('utf8')) });
      else if (ext === 'pptx') f = insertFile(user, { kind: 'deck', title, parent_id, content: await pptxToDeck(buf) });
      else if (ext === 'html' || ext === 'htm' || ext === 'txt' || ext === 'md') {
        const text = buf.toString('utf8');
        const html = ext === 'txt' || ext === 'md' ? text.split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>`).join('') : text;
        f = insertFile(user, { kind: 'doc', title, parent_id, content: { html } });
      } else if (ext === 'doc' || ext === 'xls' || ext === 'ppt') {
        throw bad(`${name} is in the older Office format. Open it in Office and save it as .${ext}x, then import that.`);
      } else throw bad('Nexa can import .docx, .xlsx, .csv, .pptx, .html, .md and .txt. Use Vault upload for other files.');
    } catch (e) {
      if (e instanceof HttpError || e.status) throw e;
      throw bad(`Nexa couldn't read that ${ext} file. It may be damaged or password protected.`);
    }
    // keep the file's own dates: Office's record of them first, then the date the computer gives
    const d = ['docx', 'xlsx', 'pptx'].includes(ext) ? await officeDates(buf) : {};
    const now = Date.now();
    const ok = (t) => (Number.isFinite(t) && t > 0 && t <= now ? t : null);
    const updated = ok(d.modified) || ok(+modified);
    const created = ok(d.created) || updated;
    if (created || updated) {
      run('UPDATE files SET created_at = ?, updated_at = ? WHERE id = ?', Math.min(created || updated, updated || created), updated || created, f.id);
      f = one('SELECT * FROM files WHERE id = ?', f.id);
    }
    return f;
  }
  app.post('/api/import', auth.requireUser, wrap(async (req, res) => {
    const name = decodeURIComponent(req.get('x-filename') || 'file');
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('The file was empty.');
    const ext = (name.split('.').pop() || '').toLowerCase();
    const relPath = req.get('x-path') ? decodeURIComponent(req.get('x-path')) : '';
    const parent_id = relPath ? folderAt(req.user, req.query.parent || null, relPath) : req.query.parent || null;
    if (ext === 'zip') {
      // a zipped folder of Office files: each one lands in the same folders, with its dates
      let zip;
      try { zip = await JSZip.loadAsync(buf); } catch { throw bad("Nexa couldn't open that .zip file."); }
      const files = [], skipped = [];
      const entries = Object.values(zip.files).filter((z) => !z.dir && !/(^|\/)(__MACOSX|\.)/.test(z.name)).slice(0, 2000);
      for (const z of entries) {
        const parts = z.name.split('/');
        const base = parts.pop();
        const zext = (base.split('.').pop() || '').toLowerCase();
        if (!IMPORTABLE.includes(zext) || base.startsWith('~$')) { skipped.push({ name: z.name, why: 'not a file Nexa can open' }); continue; }
        try {
          const f = await importOne(req.user, { name: base, buf: await z.async('nodebuffer'), parent_id: parts.length ? folderAt(req.user, parent_id, parts.join('/')) : parent_id, modified: z.date && z.date.getTime(), bulk: true });
          files.push(meta(f, 'owner'));
          audit(req, 'file.imported', f.id, { ext: zext, from: 'zip' });
        } catch (e) {
          if (e.status === 507) { skipped.push({ name: z.name, why: e.message }); break; }
          skipped.push({ name: z.name, why: e.message });
        }
      }
      return res.status(201).json({ files, skipped });
    }
    const f = await importOne(req.user, { name, buf, parent_id, modified: req.get('x-modified'), bulk: !!relPath });
    audit(req, 'file.imported', f.id, { ext });
    res.status(201).json({ file: meta(f, 'owner') });
  }));

  app.post('/api/upload', auth.requireUser, (req, res) => {
    const name = decodeURIComponent(req.get('x-filename') || 'file');
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('The file was empty.');
    const mime = String(req.get('content-type') || 'application/octet-stream').slice(0, 100);
    vault.checkQuota(req.user.id, buf.length);
    const f = insertFile(req.user, { kind: 'upload', title: name, parent_id: req.query.parent || null, blob: buf, mime, size: buf.length });
    audit(req, 'file.uploaded', f.id, { size: buf.length });
    res.status(201).json({ file: meta(f, 'owner') });
  });

  app.get('/api/files/:id/raw', auth.requireUser, (req, res) => {
    const { f } = loadFile(req, 'view');
    if (f.kind !== 'upload') throw bad('Use export for this file.');
    const inline = req.query.inline === '1' && /^(image\/(png|jpeg|gif|webp)|application\/pdf|video\/mp4|audio\/mpeg|text\/plain)$/.test(f.mime);
    res.setHeader('Content-Type', inline ? f.mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.title)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
    res.end(Buffer.from(f.blob));
  });

  app.get('/api/files/:id/export', auth.requireUser, wrap(async (req, res) => {
    const { f } = loadFile(req, 'view');
    const fmt = String(req.query.format || '');
    const content = f.content ? JSON.parse(f.content) : null;
    const send = (buf, ext, mime) => {
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.title)}.${ext}`);
      res.end(buf);
    };
    if (f.kind === 'doc' && fmt === 'docx') return send(await htmlToDocx(content.html, { title: f.title }), 'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    if (f.kind === 'doc' && fmt === 'html') return send(Buffer.from(`<!doctype html><meta charset="utf-8"><title>${escapeHtml(f.title)}</title>${content.html}`), 'html', 'text/html; charset=utf-8');
    if (f.kind === 'sheet' && fmt === 'xlsx') return send(await gridToXlsx(content), 'xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (f.kind === 'sheet' && fmt === 'csv') return send(Buffer.from('﻿' + gridToCsv(content, +req.query.sheet || 0)), 'csv', 'text/csv; charset=utf-8');
    if (f.kind === 'deck' && fmt === 'pptx') return send(await deckToPptx(content, { title: f.title }), 'pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    if (fmt === 'json') return send(Buffer.from(JSON.stringify({ title: f.title, kind: f.kind, content }, null, 2)), 'nexa.json', 'application/json');
    throw bad('That export format is not available for this file.');
  }));

  // ---------- search ----------
  app.get('/api/search', auth.requireUser, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (q.length < 2) return res.json({ files: [], messages: [] });
    const like = '%' + q.replace(/[%_]/g, (m) => '\\' + m) + '%';
    const files = all(`SELECT f.id, f.kind, f.title, f.owner_id, f.parent_id, f.workspace_perm, f.updated_at, f.content FROM files f
      WHERE f.trashed = 0 AND (lower(f.title) LIKE ? ESCAPE '\\' OR (f.kind IN ('doc','sheet','deck') AND lower(f.content) LIKE ? ESCAPE '\\')) ORDER BY f.updated_at DESC LIMIT 200`, like, like)
      .filter((f) => filePerm(req.user, f) !== 'none').slice(0, 25)
      .map((f) => ({ id: f.id, kind: f.kind, title: f.title, updated_at: f.updated_at, snippet: snippet(f, q) }));
    const messages = all(`SELECT m.id, m.channel_id, m.body, m.created_at, c.name AS channel, u.name AS user_name FROM messages m
      JOIN channels c ON c.id = m.channel_id JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = ?
      LEFT JOIN users u ON u.id = m.user_id WHERE m.deleted = 0 AND lower(m.body) LIKE ? ESCAPE '\\' ORDER BY m.created_at DESC LIMIT 25`, req.user.id, like);
    res.json({ files, messages });
  });
  function snippet(f, q) {
    let text = '';
    try {
      const c = JSON.parse(f.content || 'null');
      if (f.kind === 'doc') text = htmlText(c.html);
      else if (f.kind === 'sheet') text = c.sheets.map((s) => Object.values(s.cells).join(' ')).join(' ');
      else if (f.kind === 'deck') text = c.slides.map((s) => s.elements.map((e) => e.text || '').join(' ')).join(' ');
    } catch { /* ignore */ }
    text = text.replace(/\s+/g, ' ');
    const i = text.toLowerCase().indexOf(q);
    if (i < 0) return '';
    return (i > 40 ? '…' : '') + text.slice(Math.max(0, i - 40), i + q.length + 60) + '…';
  }

  // ---------- team join link (fast sign-up) ----------
  const getMeta = (k) => (one('SELECT v FROM meta WHERE k = ?', k) || {}).v;
  const setMeta = (k, v) => run('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, v);
  // Free or Pro. Without an add-on every workspace is on Free. With one, plans only differ where they are enforced:
  // on the cloud host, or when the add-on takes payments (opts.billing).
  plan = createPlan({ getMeta, setMeta, enforced: opts.requirePlan ?? (addon ? !!(opts.cloud || opts.billing) : true),
    limits: { ...limitsFromEnv(), ...(addon && addon.limitsFromEnv ? addon.limitsFromEnv() : {}), ...(opts.planLimits || {}) },
    proFeatures: (addon && addon.proFeatures) || [],
    aiReady: () => !!(opts.ai && (opts.ai.apiKey || opts.ai.client)) || !!(hooks.aiReady && hooks.aiReady()), enterprise: () => !!(hooks.enterpriseReady && hooks.enterpriseReady()) });
  brand = () => {
    if (!plan.isPro()) return null;
    const logo = getMeta('brand_logo') || null, color = getMeta('brand_color') || null;
    return logo || color ? { logo, color } : null;
  };
  function joinAllowed(token) {
    const t = getMeta('join_token');
    if (getMeta('join_enabled') !== '1' || !t || typeof token !== 'string' || token.length !== t.length) return false;
    return require('node:crypto').timingSafeEqual(Buffer.from(token), Buffer.from(t));
  }
  app.get('/api/settings', auth.requireRole('admin'), (req, res) => {
    res.json({ workspace: workspaceName(), join_enabled: getMeta('join_enabled') === '1', join_token: getMeta('join_token'),
      join_domain: getMeta('join_domain') || '', status_dots: getMeta('presence_dots') !== 'off', plan: getMeta('plan') || 'free', external_mail: !!(opts.smtpUrl || opts.mailTransport),
      features: plan.features(), policies: plan.policies(), brand: plan.isPro() ? { logo: getMeta('brand_logo') || null, color: getMeta('brand_color') || null } : null,
      users: one("SELECT COUNT(*) AS n FROM users WHERE status = 'active'").n,
      // an add-on adds its own fields, such as billing
      ...(hooks.settings ? hooks.settings() : {}) });
  });
  app.patch('/api/settings', auth.requireRole('owner'), (req, res) => {
    const b = req.body || {};
    if (b.workspace !== undefined) { const w = plainText(b.workspace, 80).trim(); if (!w) throw bad('Workspace name cannot be empty.'); setMeta('workspace', w); }
    if (b.join_enabled !== undefined) setMeta('join_enabled', b.join_enabled ? '1' : '0');
    if (b.join_domain !== undefined) {
      const d = String(b.join_domain || '').trim().toLowerCase().replace(/^@/, '');
      if (d && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) throw bad('Enter a domain like example.com, or leave it empty.');
      setMeta('join_domain', d);
    }
    // status dots (online, busy, away) for everyone in the workspace, or for nobody
    if (b.status_dots !== undefined) { setMeta('presence_dots', b.status_dots ? 'on' : 'off'); huddle.refreshPresence(); }
    if (b.new_join_link) setMeta('join_token', require('node:crypto').randomBytes(18).toString('base64url'));
    audit(req, 'settings.updated', null, { join_enabled: b.join_enabled, join_domain: b.join_domain, new_join_link: !!b.new_join_link, status_dots: b.status_dots });
    res.json({ ok: true });
  });
  app.get('/api/join/:token', (req, res) => {
    if (!joinAllowed(req.params.token)) return res.status(404).json({ error: 'This join link is not valid any more. Ask your admin for a new one.' });
    res.json({ workspace: workspaceName(), domain: getMeta('join_domain') || '' });
  });
  // a new account made from a link an owner shared: always a member, never an admin. Used by the join link and by
  // each crew's invite link (server/crews.js), which also puts the person straight into that crew.
  function signUpByLink(req, res, { valid, gone, auditAs, after }) {
    const key = 'join|' + (req.ip || '');
    if (!loginLimit(key)) throw new HttpError(429, 'Too many sign-ups from here. Try again in 15 minutes.');
    if (!valid()) throw new HttpError(404, gone);
    const { name, email, password } = req.body || {};
    if (!A.validEmail(email)) throw bad('Enter a valid email.');
    const domain = getMeta('join_domain');
    if (domain && !String(email).toLowerCase().endsWith('@' + domain)) throw bad(`Use your @${domain} email to join this workspace.`);
    if (!name || !String(name).trim()) throw bad('Enter your name.');
    const p = A.passwordProblem(password); if (p) throw bad(p);
    if (ssoRequired(email, 'member')) throw ssoOnly();
    const uid = A.id('u');
    tx(() => {
      if (one('SELECT id FROM users WHERE email = ?', email.trim())) throw new HttpError(409, 'That email already has an account. Sign in instead.');
      run('INSERT INTO users (id, email, name, pass_hash, role, created_at) VALUES (?,?,?,?,?,?)', uid, email.trim(), plainText(name, 80).trim(), A.hashPassword(password), 'member', Date.now());
      for (const c of all("SELECT id FROM channels WHERE kind = 'public' AND archived = 0 AND name IN ('general','random')")) {
        run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)', c.id, uid, Date.now());
      }
    });
    req.user = { id: uid };
    audit(req, auditAs, uid);
    if (after) after(uid);
    const token = auth.createSession(uid, req.get('user-agent'));
    res.setHeader('Set-Cookie', auth.cookieFor(token, auth.SESSION_TTL_MS));
    return uid;
  }
  app.post('/api/join/:token', wrap(async (req, res) => {
    signUpByLink(req, res, { valid: () => joinAllowed(req.params.token), gone: 'This join link is not valid any more. Ask your admin for a new one.', auditAs: 'user.joined_by_link' });
    res.status(201).json({ ok: true });
  }));

  // ---------- add-on (server/addon.js) ----------
  const siteUrl = (req) => (opts.billing && opts.billing.publicUrl) || `${req.protocol}://${req.get('host')}`;
  // the name a payment provider sends back, so a payment finds its workspace
  const billingRef = () => {
    if (opts.cloud && opts.cloud.name) return opts.cloud.name;
    let r = getMeta('billing_ref');
    if (!r) { r = 'nexa-' + require('node:crypto').randomBytes(9).toString('base64url'); setMeta('billing_ref', r); }
    return r;
  };
  const ctx = { opts, store, one, all, run, tx, auth, audit, HttpError, bad, app, wrap, plan, getMeta, setMeta, linkBase, siteUrl, billingRef, workspaceName, userCount, plainText, isRemoved };
  if (addon) Object.assign(hooks, addon.attach(ctx) || {});

  // ---------- Huddle REST ----------
  const callNotes = attachCallNotes({ store, auth, audit, HttpError, app, plan, getMeta, setMeta, insertFile });
  const huddle = attachHuddle({ store, auth, mayConnect: (u) => !signIn.needs(u), filePerm, audit, HttpError, plainText, app, wrap, ice: opts.ice, linkBase, callLinks: opts.callLinks, plan, brand, callNotes });
  // crews: groups of people, each with a color tag, an @handle, an always-open Huddle room and an invite link
  const crews = attachCrews({ store, auth, audit, HttpError, app, wrap, huddle, plainText, signUpByLink, workspaceName, getMeta, loginLimit });
  const relay = attachRelayCadence({ store, auth, filePerm, audit, HttpError, app, wrap, huddle, crews, smtpUrl: opts.smtpUrl, smtpFrom: opts.smtpFrom, transport: opts.mailTransport,
    inbound: opts.inbound || null, mailbox: opts.cloud ? opts.cloud.name : null, plan, insertFile, vaultRef: () => vault, maxUpload, domains: hooks.mailDomains || null, siteUrl, linkBase,
    // a connected mail and calendar account (the add-on's sync), looked up when used: the add-on sets it up in attachApps below
    accounts: {
      sender: (u) => (hooks.mailAccounts && hooks.mailAccounts.sender ? hooks.mailAccounts.sender(u) : null),
      sendsInvites: (uid) => (hooks.mailAccounts && hooks.mailAccounts.sendsInvites ? hooks.mailAccounts.sendsInvites(uid) : null),
      changed: (u, c) => { if (hooks.mailAccounts && hooks.mailAccounts.changed) hooks.mailAccounts.changed(u, c); },
    } });
  attachMailImport({ app, auth, audit, HttpError, wrap, relay: relay.syncApi, tmpDir: opts.importTmpDir || undefined });
  vault = attachVault({ store, auth, filePerm, audit, HttpError, app, wrap, huddle, maxUpload, quotaBytes: opts.quotaBytes || 0, cleanContent, insertFile, meta, linkBase, plan,
    workspaceQuotaBytes: () => (hooks.workspaceQuotaBytes && hooks.workspaceQuotaBytes()) || opts.workspaceQuotaBytes || 0 });
  attachAdmin({ store, auth, audit, HttpError, app, plan, isRemoved });
  // approve-first admin: agents and Nexa's red-flag checks propose people changes, an owner or admin approves them
  const proposals = attachProposals({ store, auth, audit, HttpError, app, wrap, plan, seats: () => hooks.seats || null, isRemoved, plainText, getMeta, setMeta });
  // the add-on's own apps; directory sync reaches accounts through these, as account.js is attached just below
  let account = null;
  if (hooks.attachApps) hooks.attachApps({ ...ctx, huddle, crews, vault, callNotes, insertFile, maxUpload, relay: relay.syncApi,
    removePerson: (...a) => account.removePerson(...a), accountRemoved: (...a) => account.isRemoved(...a) });
  // Home: the add-on's own sections (what needs this person in its apps), checked so they are only words, counts and
  // links inside the app, and so an add-on that fails can't break the page people land on
  app.get('/api/home', auth.requireUser, (req, res) => {
    let sections = [];
    if (hooks.home) {
      try { sections = hooks.home(req.user) || []; } catch (e) { if (!opts.quiet) console.error('The add-on could not fill Home:', e.message); }
    }
    res.json({ sections: NexaHome.cleanSections(sections) });
  });
  // an add-on's guard checks an AI agent's tool calls before and after they run
  const guard = { on: () => !!(hooks.guard && hooks.guard.on()), before: async (...a) => { if (hooks.guard) await hooks.guard.before(...a); },
    after: (u, n, a, got) => (hooks.guard ? hooks.guard.after(u, n, a, got) : got) };
  attachMcp({ store, auth, audit, HttpError, app, plan, filePerm, huddle, linkBase, workspaceName, getMeta, setMeta, callNotes,
    seatPrice: () => (hooks.seats ? hooks.seats.price() : null), proposals, guard,
    // more tools from the add-on, for the people it picks
    extra: { tools: (u) => (hooks.mcp ? hooks.mcp.tools(u) : []), call: (u, n, a, c) => hooks.mcp.call(u, n, a, c),
      instructions: (u) => (hooks.mcp && hooks.mcp.instructions ? hooks.mcp.instructions(u) : '') } });
  account = attachAccount({ store, auth, audit, HttpError, app, wrap, huddle, linkBase, workspaceName, loginLimit, twoStep,
    systemMail: relay.systemMail, canSend: relay.canSend, publicUrl: String(opts.publicUrl || (opts.billing && opts.billing.publicUrl) || '').replace(/\/$/, ''),
    deleteWorkspace: opts.deleteWorkspace || null, cloudName: opts.cloud ? opts.cloud.name : null,
    onPaidPlan: () => getMeta('plan') === 'pro' && !!getMeta('stripe_customer') });
  // each person's choice about news and offers, in their profile
  marketing.apiRoutes(app, { auth, HttpError });

  // ---------- Google or Apple sign-in ----------
  // The cloud host checks the provider's answer, then calls this with a verified email.
  function ssoSignIn({ email, name, invite, join, setup, ip, ua }) {
    email = String(email || '').trim();
    if (!A.validEmail(email)) throw bad('That account did not share an email we can use.');
    const nm = plainText(String(name || '').trim() || email.split('@')[0], 80).trim() || 'New member';
    const fake = { user: null, ip: ip || null };
    let uid = null;
    const addToChannels = (id, names) => {
      for (const c of all(`SELECT id FROM channels WHERE kind = 'public' AND archived = 0 AND name IN (${names.map(() => '?').join(',')})`, ...names)) {
        run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)', c.id, id, Date.now());
      }
    };
    if (setup) {
      uid = A.id('u');
      tx(() => {
        if (userCount() > 0) throw new HttpError(409, 'This workspace is already set up.');
        run("INSERT OR REPLACE INTO meta (k, v) VALUES ('workspace', ?)", plainText(setup.workspace || (nm.split(/\s+/)[0] + '’s crew'), 80));
        run('INSERT INTO users (id, email, name, pass_hash, role, created_at, email_checked, marketing_opt_out, marketing_changed_at) VALUES (?,?,?,?,?,?,1,?,?)',
          uid, email, nm, A.SSO_ONLY, 'owner', Date.now(), setup.marketingOptOut === true ? 1 : 0, typeof setup.marketingOptOut === 'boolean' ? Date.now() : null);
        run("INSERT OR REPLACE INTO meta (k, v) VALUES ('join_token', ?)", require('node:crypto').randomBytes(18).toString('base64url'));
        run("INSERT OR REPLACE INTO meta (k, v) VALUES ('join_enabled', '1')");
        run("INSERT OR REPLACE INTO meta (k, v) VALUES ('plan', 'free')");
        seed.channels(store, uid);
        if (setup.sampleContent !== false) seed.files(store, uid);
      });
      fake.user = { id: uid }; audit(fake, 'workspace.setup', uid, { via: 'sso' });
    } else {
      const u = one('SELECT * FROM users WHERE email = ?', email);
      if (ssoRequired(email, u ? u.role : invite ? (one('SELECT role FROM invites WHERE token_hash = ?', A.sha256(String(invite))) || {}).role : 'member')) throw ssoOnly();
      if (u) {
        if (u.status !== 'active') throw new HttpError(403, 'This account is turned off. Ask an admin.');
        uid = u.id;
        fake.user = { id: uid };
        if (!u.email_checked) {
          // Google or Apple has now confirmed who owns this email. Nobody checked it when the account was made
          // with a password, so someone else may have made it first: their password and sign-ins stop working.
          if (u.pass_hash !== A.SSO_ONLY) { run('UPDATE users SET pass_hash = ? WHERE id = ?', A.SSO_ONLY, uid); auth.destroyUserSessions(uid); audit(fake, 'auth.password_cleared_by_email_check', uid); }
          run('UPDATE users SET email_checked = 1 WHERE id = ?', uid);
        }
        audit(fake, 'auth.login', uid, { via: 'sso' });
      } else if (invite) {
        const th = A.sha256(String(invite));
        uid = A.id('u');
        tx(() => {
          const inv = one('SELECT * FROM invites WHERE token_hash = ?', th);
          if (!inv || inv.used_at || inv.expires_at < Date.now()) throw new HttpError(404, 'This invite link is not valid any more.');
          if (inv.email.toLowerCase() !== email.toLowerCase()) throw new HttpError(403, `This invite is for ${inv.email}. Sign in with that account.`);
          run('INSERT INTO users (id, email, name, pass_hash, role, created_at, email_checked) VALUES (?,?,?,?,?,?,1)', uid, inv.email, nm, A.SSO_ONLY, inv.role, Date.now());
          run('UPDATE invites SET used_at = ? WHERE token_hash = ?', Date.now(), th);
          if (inv.role !== 'guest') addToChannels(uid, ['general']);
        });
        fake.user = { id: uid }; audit(fake, 'user.joined', uid, { via: 'sso' });
      } else if (join) {
        if (!joinAllowed(String(join))) throw new HttpError(404, 'This join link is not valid any more. Ask your admin for a new one.');
        const domain = getMeta('join_domain');
        if (domain && !email.toLowerCase().endsWith('@' + domain)) throw bad(`Use your @${domain} account to join this workspace.`);
        uid = A.id('u');
        tx(() => {
          run('INSERT INTO users (id, email, name, pass_hash, role, created_at, email_checked) VALUES (?,?,?,?,?,?,1)', uid, email, nm, A.SSO_ONLY, 'member', Date.now());
          addToChannels(uid, ['general', 'random']);
        });
        fake.user = { id: uid }; audit(fake, 'user.joined_by_link', uid, { via: 'sso' });
      } else {
        throw new HttpError(404, 'No account in this workspace uses that email. Ask an admin for an invite or the join link.');
      }
    }
    // two-step sign-in is on: Google or Apple counts as the password, and the code or the phone's yes still comes next
    const ticket = twoStep.startLogin(uid);
    if (ticket) return twoStep.pendingCookie(ticket);
    return auth.cookieFor(auth.createSession(uid, ua), auth.SESSION_TTL_MS);
  }
  /** True when the cookie ssoSignIn gave back waits on the second step of sign-in (the page then opens #/two-step). */
  const ssoWaitsOnTwoStep = (cookie) => String(cookie || '').startsWith(auth.COOKIE + '_2s=');

  // ---------- static ----------
  // The app page names each script and style with a fingerprint of its contents (server/assets.js): the browser keeps
  // those for a year, and the page itself is checked every time (a quick 304), so an update still reaches phones at once.
  const publicDir = path.join(__dirname, '..', 'public');
  const assets = createAssets({ pageFile: path.join(publicDir, 'index.html'),
    roots: { '/js/': path.join(publicDir, 'js'), '/css/': path.join(publicDir, 'css'), '/shared/': path.join(__dirname, '..', 'shared'), '/addon/': addon && addon.publicDir } });
  app.get(['/', '/index.html'], (req, res) => assets.serve(req, res));
  serveAddon(app, express, addon, { cacheFor: assets.cacheFor });
  app.get('/shared/:file', (req, res, next) => {
    if (!/^[a-z]+\.js$/.test(req.params.file)) return next();
    res.sendFile(path.join(__dirname, '..', 'shared', req.params.file), { headers: { 'Cache-Control': assets.cacheFor(req) } });
  });
  // Call backgrounds (shared/callbg.js): MediaPipe's on-device segmenter, served from here so nothing goes to another
  // site. Only these three files, from the installed package; the model itself is in public/vendor/mediapipe.
  const mediapipeDir = path.join(__dirname, '..', 'node_modules', '@mediapipe', 'tasks-vision');
  const MEDIAPIPE = { 'vision_bundle.mjs': 'vision_bundle.mjs', 'wasm/vision_wasm_internal.js': 'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm': 'wasm/vision_wasm_internal.wasm' };
  app.get(['/vendor/mediapipe/:file', '/vendor/mediapipe/wasm/:file'], (req, res, next) => {
    const rel = req.path.slice('/vendor/mediapipe/'.length);
    if (!MEDIAPIPE[rel]) return next();
    res.sendFile(path.join(mediapipeDir, MEDIAPIPE[rel]), { headers: { 'Cache-Control': 'public, max-age=86400' } });
  });
  // everything else is checked every time; fonts and icons, which seldom change, are kept for a day
  app.use(express.static(publicDir, { index: false, setHeaders: (res, file) => {
    res.setHeader('Cache-Control', /[\\/](fonts|icons)[\\/]/.test(file) ? 'public, max-age=86400' : assets.cacheFor(res.req));
  } }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500 && !(err instanceof HttpError) && !opts.quiet) console.error(err);
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is larger than the upload limit.' });
    res.status(status).json({ error: status >= 500 && !(err instanceof HttpError) ? 'Something went wrong on the server.' : err.message });
  });

  const server = http.createServer(app);
  huddle.attachSockets(server);
  return { app, server, store, ssoSignIn, ssoWaitsOnTwoStep, marketing, receiveMail: relay.receiveMail,
    applyBilling: (c) => !!(hooks.applyBilling && hooks.applyBilling(c)), syncSeats: () => (hooks.seats ? hooks.seats.sync() : Promise.resolve()),
    close: () => { huddle.close(); if (hooks.close) hooks.close(); server.close(); store.db.close(); } };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

module.exports = { createServer };
