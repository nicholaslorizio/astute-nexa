'use strict';
// Directory sync and single sign-on, so a company's identity provider (any that speaks SCIM 2.0 and
// OpenID Connect) can manage who is in a workspace.
//
// - Directory sync (SCIM 2.0, RFC 7643 and 7644) at <workspace>/scim/v2. The identity provider sends a
//   bearer token an owner made in the admin console. It adds, changes, turns off and removes people, and
//   keeps groups. People it adds are ordinary members (with no password), so they count like anyone else.
//   One group can be picked to make its members admins.
// - Single sign-on (OpenID Connect, authorization code flow with PKCE) at <workspace>/auth/sso/start.
//   An owner enters the provider's issuer, client ID and secret, and the email domains it signs in for.
//   The ID token's signature is checked against the provider's published keys. An owner can require it
//   for those domains; owners always keep their password, so a broken setup can't lock everyone out.
//
// Both are part of Nexa Pro where plans are enforced. If a workspace leaves Pro, sync stops, but people
// can still sign in through a provider that was already set up.
const crypto = require('node:crypto');
const dns = require('node:dns');
const net = require('node:net');
const express = require('express');
const A = require('./auth');
const { needsPro } = require('./plan');

const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const PATCH_OP = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const SPC = 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig';
const MAX_PAGE = 200;
const DEFAULT_LABEL = 'your work account'; // the button reads "Sign in with your work account" unless an owner names it

const TABLES = `
CREATE TABLE IF NOT EXISTS directory_users (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  external_id TEXT,
  admin_from_group INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS directory_groups (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  external_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS directory_group_members (
  group_id TEXT NOT NULL REFERENCES directory_groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);`;

class ScimError extends Error {
  constructor(status, detail, scimType) { super(detail); this.status = status; this.scimType = scimType; }
}

// ---------- small helpers ----------
const iso = (t) => new Date(t || Date.now()).toISOString();
const str = (v, max = 200) => (v === undefined || v === null ? '' : String(v)).trim().slice(0, max);
/** SCIM booleans come as true, "true" or "True" (some providers send strings). */
function bool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && /^(true|false)$/i.test(v.trim())) return v.trim().toLowerCase() === 'true';
  return undefined;
}
const validDomain = (d) => /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d);
function parseDomains(v) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  return [...new Set(list)];
}
const domainOf = (email) => String(email || '').toLowerCase().split('@')[1] || '';

/** True for addresses inside a private, local or reserved network, which a workspace must not make Nexa call. */
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const x = ip.toLowerCase();
  if (x === '::' || x === '::1') return true;
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateIp(mapped[1]);
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
}

// ---------- ID token checks (JWS with the provider's published keys) ----------
const ALGS = {
  RS256: { hash: 'sha256' }, RS384: { hash: 'sha384' }, RS512: { hash: 'sha512' },
  PS256: { hash: 'sha256', padding: crypto.constants.RSA_PKCS1_PSS_PADDING },
  PS384: { hash: 'sha384', padding: crypto.constants.RSA_PKCS1_PSS_PADDING },
  ES256: { hash: 'sha256', dsa: true }, ES384: { hash: 'sha384', dsa: true }, ES512: { hash: 'sha512', dsa: true },
};
function decodeJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('not a JWT');
  return { header: JSON.parse(Buffer.from(parts[0], 'base64url').toString()), claims: JSON.parse(Buffer.from(parts[1], 'base64url').toString()), parts };
}
/** Returns true when the token is signed by one of the keys. "none" and shared-secret algorithms are refused. */
function verifySignature({ header, parts }, jwks) {
  const alg = ALGS[header.alg];
  if (!alg) return false;
  const keys = (jwks && Array.isArray(jwks.keys) ? jwks.keys : []).filter((k) => (!k.use || k.use === 'sig') && (!k.alg || k.alg === header.alg));
  const pick = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
  for (const jwk of pick) {
    try {
      const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      const opts = { key };
      if (alg.padding) { opts.padding = alg.padding; opts.saltLength = crypto.constants.RSA_PSS_SALTLEN_DIGEST; }
      if (alg.dsa) opts.dsaEncoding = 'ieee-p1363';
      if (crypto.verify(alg.hash, Buffer.from(parts[0] + '.' + parts[1]), opts, Buffer.from(parts[2], 'base64url'))) return true;
    } catch { /* a key this server can't read; try the next */ }
  }
  return false;
}

/**
 * @param {object} o
 * @param {string|null} o.secretKey  NEXA_SECRET_KEY (or a key file on a self-hosted server), used to lock the SSO client secret
 * @param {Function} [o.fetch]  for tests
 * @param {boolean} [o.insecure]  for tests: allow http:// and local addresses for the identity provider
 */
function attachDirectory({ store, auth, audit, HttpError, app, wrap, plan, getMeta, setMeta, huddle, removePerson, isRemoved, linkBase, publicUrl,
  secureCookies, secretKey, fetch: fetchImpl, insecure, plainText }) {
  const { one, all, run, tx } = store;
  store.db.exec(TABLES);
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const bad = (m) => new HttpError(400, m);
  const base = (req) => (publicUrl ? String(publicUrl).replace(/\/$/, '') : `${req.protocol}://${req.get('host')}`) + linkBase;
  const sysReq = (req) => ({ user: null, ip: (req && req.ip) || null });
  const activeOwners = () => one("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND status = 'active'").n;
  const liveUser = (id) => { const u = one('SELECT * FROM users WHERE id = ?', String(id || '')); return u && !isRemoved(u) ? u : null; };
  const addToChannels = (uid, names) => {
    for (const c of all(`SELECT id FROM channels WHERE kind = 'public' AND archived = 0 AND name IN (${names.map(() => '?').join(',')})`, ...names)) {
      run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)', c.id, uid, Date.now());
    }
  };

  // ---------- locking the client secret ----------
  const key = secretKey ? crypto.createHash('sha256').update(String(secretKey)).digest() : null;
  function seal(text) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return 'v1.' + [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
  }
  function unseal(s) {
    if (!key || !s) return null;
    try {
      const [v, iv, tag, enc] = String(s).split('.');
      if (v !== 'v1') return null;
      const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      d.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
    } catch { return null; }
  }

  // ---------- settings ----------
  function ssoConfig() {
    try { const c = JSON.parse(getMeta('sso_oidc') || 'null'); return c && c.issuer ? c : null; } catch { return null; }
  }
  /** True when this person must use single sign-on instead of a password. Owners never must. */
  function ssoRequired(email, role) {
    const c = ssoConfig();
    return !!(c && c.enforce && role !== 'owner' && c.domains.includes(domainOf(email)));
  }
  /** What the sign-in page may know: no issuer or client details. */
  function publicInfo() {
    const c = ssoConfig();
    return c ? { label: c.label, start: `${linkBase}/auth/sso/start`, required: !!c.enforce, domains: c.domains } : null;
  }
  const needPro = (what) => { if (!plan.isPro()) throw needsPro(HttpError, what); };

  // =====================================================================================
  // SCIM 2.0
  // =====================================================================================
  const scim = express.Router();
  const scimFail = A.rateLimiter(30, 15 * 60 * 1000);
  scim.use(express.json({ type: ['application/scim+json', 'application/json'], limit: '1mb' }));
  scim.use((req, res, next) => {
    const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
    const want = getMeta('scim_token_hash');
    const ok = !!(m && want && crypto.timingSafeEqual(Buffer.from(A.sha256(m[1])), Buffer.from(want)));
    if (!ok) {
      if (!scimFail(req.ip || '')) throw new ScimError(429, 'Too many tries with a wrong token. Wait 15 minutes.');
      throw new ScimError(401, want ? 'The token is wrong. Make a new one in the Nexa admin console.' : 'Directory sync is off. An owner turns it on in the Nexa admin console.');
    }
    if (!plan.isPro()) throw new ScimError(403, 'Directory sync is part of Nexa Pro. An owner can upgrade in People, under Plan.');
    const last = +getMeta('scim_last_used') || 0;
    if (Date.now() - last > 60000) setMeta('scim_last_used', String(Date.now()));
    next();
  });
  const send = (res, status, body) => { res.status(status).type('application/scim+json').send(JSON.stringify(body)); };

  // --- filters: the ones identity providers send, "<attr> eq "<value>"" ---
  function parseFilter(f, allowed) {
    if (!f) return null;
    const m = /^\s*([A-Za-z0-9_.:]+(?:\[type eq "[a-z]+"\])?(?:\.value)?)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(String(f));
    if (!m) throw new ScimError(400, 'Only filters like userName eq "name@example.com" are supported.', 'invalidFilter');
    const attr = m[1].replace(/\[type eq "[a-z]+"\]/i, '').toLowerCase();
    if (!allowed.includes(attr)) throw new ScimError(400, `Filtering on ${m[1]} isn't supported.`, 'invalidFilter');
    return { attr, value: m[2].replace(/\\(.)/g, '$1') };
  }
  function page(req, rows, toRes) {
    const start = Math.max(1, parseInt(req.query.startIndex, 10) || 1);
    const count = Math.min(MAX_PAGE, Math.max(0, req.query.count === undefined ? MAX_PAGE : parseInt(req.query.count, 10) || 0));
    const slice = rows.slice(start - 1, start - 1 + count);
    return { schemas: [LIST], totalResults: rows.length, startIndex: start, itemsPerPage: slice.length, Resources: slice.map(toRes) };
  }

  // --- users ---
  const dirRow = (uid) => one('SELECT * FROM directory_users WHERE user_id = ?', uid);
  function touchDir(uid, fields = {}) {
    const now = Date.now();
    run('INSERT INTO directory_users (user_id, created_at, updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET updated_at = excluded.updated_at', uid, now, now);
    if (fields.externalId !== undefined) run('UPDATE directory_users SET external_id = ? WHERE user_id = ?', fields.externalId || null, uid);
  }
  function userRes(req, u, opts = {}) {
    const d = dirRow(u.id) || {};
    const parts = u.name.split(/\s+/);
    const out = {
      schemas: [USER], id: u.id, userName: u.email,
      name: { formatted: u.name, givenName: parts[0] || '', familyName: parts.slice(1).join(' ') },
      displayName: u.name, emails: [{ value: u.email, type: 'work', primary: true }], active: u.status === 'active',
      meta: { resourceType: 'User', created: iso(u.created_at), lastModified: iso(d.updated_at || u.created_at), location: `${base(req)}/scim/v2/Users/${u.id}` },
    };
    if (d.external_id) out.externalId = d.external_id;
    if (u.title) out.title = u.title;
    if (!opts.noGroups) out.groups = all('SELECT g.id, g.display_name FROM directory_group_members m JOIN directory_groups g ON g.id = m.group_id WHERE m.user_id = ?', u.id)
      .map((g) => ({ value: g.id, display: g.display_name, $ref: `${base(req)}/scim/v2/Groups/${g.id}` }));
    return out;
  }
  /** Reads the parts of a SCIM user that Nexa keeps. Anything else (phone numbers, addresses, manager) is ignored. */
  function readUser(b, into = {}) {
    const set = (k, v) => { if (v !== undefined) into[k] = v; };
    for (const [k0, v] of Object.entries(b || {})) {
      const k = k0.toLowerCase();
      if (k === 'username') set('userName', str(v, 254));
      else if (k === 'externalid') set('externalId', str(v, 200));
      else if (k === 'displayname') set('displayName', str(v, 80));
      else if (k === 'title') set('title', str(v, 80));
      else if (k === 'active') set('active', bool(v));
      else if (k === 'name' && v && typeof v === 'object') readUser(Object.fromEntries(Object.entries(v).map(([nk, nv]) => ['name.' + nk, nv])), into);
      else if (k === 'name.formatted') set('formatted', str(v, 80));
      else if (k === 'name.givenname') set('givenName', str(v, 80));
      else if (k === 'name.familyname') set('familyName', str(v, 80));
      else if (k === 'emails' && Array.isArray(v)) {
        const e = v.find((x) => x && x.primary === true) || v.find((x) => x && x.type === 'work') || v[0];
        if (e && e.value) set('email', str(e.value, 254));
      } else if (k === 'emails.value' || /^emails\[type eq "[a-z]+"\]\.value$/.test(k)) set('email', str(v, 254));
    }
    return into;
  }
  function nameFrom(ch, current) {
    if (ch.displayName) return ch.displayName;
    if (ch.formatted) return ch.formatted;
    if (ch.givenName !== undefined || ch.familyName !== undefined) {
      const parts = String(current || '').split(/\s+/);
      const given = ch.givenName !== undefined ? ch.givenName : parts[0] || '';
      const family = ch.familyName !== undefined ? ch.familyName : parts.slice(1).join(' ');
      return [given, family].filter(Boolean).join(' ');
    }
    return undefined;
  }
  // userName is the sign-in email; when an identity provider sends a user name that isn't an email, the work email is used
  const emailFrom = (ch) => (A.validEmail(ch.userName || '') ? ch.userName : ch.email);

  function turnOff(u, req) {
    if (u.status !== 'active') return;
    if (u.role === 'owner' && activeOwners() <= 1) throw new ScimError(400, 'This person is the only owner of the Nexa workspace, so they stay on. Make someone else an owner first.', 'mutability');
    run("UPDATE users SET status = 'disabled' WHERE id = ?", u.id);
    auth.destroyUserSessions(u.id);
    if (huddle) huddle.kick(u.id);
    audit(sysReq(req), 'directory.user_turned_off', u.id, { via: 'scim' });
  }
  function applyUser(u, ch, req) {
    const changed = {};
    tx(() => {
      const email = emailFrom(ch);
      if (email !== undefined && email !== '' && email.toLowerCase() !== u.email.toLowerCase()) {
        if (!A.validEmail(email)) throw new ScimError(400, 'userName must be an email address.', 'invalidValue');
        if (one('SELECT id FROM users WHERE email = ? AND id != ?', email, u.id)) throw new ScimError(409, 'Another person in this workspace has that email.', 'uniqueness');
        run('UPDATE users SET email = ?, email_checked = 0 WHERE id = ?', email, u.id);
        changed.email = email;
      }
      const name = nameFrom(ch, u.name);
      if (name !== undefined && name.trim() && name !== u.name) { run('UPDATE users SET name = ? WHERE id = ?', plainText(name, 80).trim(), u.id); changed.name = true; }
      if (ch.title !== undefined && ch.title !== (u.title || '')) { run('UPDATE users SET title = ? WHERE id = ?', plainText(ch.title, 80), u.id); changed.title = true; }
      touchDir(u.id, { externalId: ch.externalId });
      if (ch.active === false) turnOff(u, req);
      else if (ch.active === true && u.status !== 'active') { run("UPDATE users SET status = 'active' WHERE id = ?", u.id); audit(sysReq(req), 'directory.user_turned_on', u.id, { via: 'scim' }); }
    });
    if (Object.keys(changed).length) audit(sysReq(req), 'directory.user_updated', u.id, { via: 'scim', ...changed });
  }
  const findUser = (id) => { const u = liveUser(id); if (!u) throw new ScimError(404, 'No such user.'); return u; };

  scim.get('/Users', (req, res) => {
    const f = parseFilter(req.query.filter, ['username', 'externalid', 'emails.value', 'emails', 'id']);
    let rows = all('SELECT u.*, d.external_id FROM users u LEFT JOIN directory_users d ON d.user_id = u.id ORDER BY u.created_at').filter((u) => !isRemoved(u));
    if (f) {
      const v = f.value.toLowerCase();
      rows = rows.filter((u) => (f.attr === 'externalid' ? u.external_id === f.value : f.attr === 'id' ? u.id === f.value : u.email.toLowerCase() === v));
    }
    send(res, 200, page(req, rows, (u) => userRes(req, u)));
  });
  scim.get('/Users/:id', (req, res) => send(res, 200, userRes(req, findUser(req.params.id))));
  scim.post('/Users', (req, res) => {
    const ch = readUser(req.body);
    const email = emailFrom(ch);
    if (!A.validEmail(email || '')) throw new ScimError(400, 'userName (or a work email) must be an email address.', 'invalidValue');
    const name = plainText(nameFrom(ch, '') || email.split('@')[0], 80).trim() || 'New member';
    const uid = A.id('u');
    tx(() => {
      if (one('SELECT id FROM users WHERE email = ?', email)) throw new ScimError(409, 'A person with that email is already in this workspace.', 'uniqueness');
      run('INSERT INTO users (id, email, name, pass_hash, role, status, title, created_at) VALUES (?,?,?,?,?,?,?,?)',
        uid, email, name, A.SSO_ONLY, 'member', ch.active === false ? 'disabled' : 'active', plainText(ch.title || '', 80), Date.now());
      touchDir(uid, { externalId: ch.externalId });
      addToChannels(uid, ['general', 'random']);
    });
    audit(sysReq(req), 'directory.user_added', uid, { via: 'scim' });
    const out = userRes(req, liveUser(uid));
    res.set('Location', out.meta.location);
    send(res, 201, out);
  });
  scim.put('/Users/:id', (req, res) => {
    const u = findUser(req.params.id);
    const ch = readUser(req.body);
    if (ch.title === undefined) ch.title = ''; // a replace leaves out what it doesn't send
    applyUser(u, ch, req);
    send(res, 200, userRes(req, liveUser(u.id)));
  });
  scim.patch('/Users/:id', (req, res) => {
    const u = findUser(req.params.id);
    const ops = (req.body && req.body.Operations) || [];
    if (!Array.isArray(ops)) throw new ScimError(400, 'Operations must be a list.', 'invalidSyntax');
    const ch = {};
    for (const op of ops) {
      const kind = String((op && op.op) || '').toLowerCase();
      if (!['add', 'replace', 'remove'].includes(kind)) throw new ScimError(400, `Unknown operation "${op && op.op}".`, 'invalidSyntax');
      if (op.path) {
        const path = String(op.path);
        if (kind === 'remove') { if (/^title$/i.test(path)) ch.title = ''; else if (/^externalId$/i.test(path)) ch.externalId = ''; continue; }
        readUser({ [path]: op.value }, ch);
      } else if (op.value && typeof op.value === 'object') readUser(op.value, ch);
    }
    applyUser(u, ch, req);
    send(res, 200, userRes(req, liveUser(u.id)));
  });
  scim.delete('/Users/:id', (req, res) => {
    const u = findUser(req.params.id);
    if (u.role === 'owner' && u.status === 'active' && activeOwners() <= 1) throw new ScimError(400, 'This person is the only owner of the Nexa workspace, so they stay. Make someone else an owner first.', 'mutability');
    removePerson(u.id);
    run('DELETE FROM directory_group_members WHERE user_id = ?', u.id);
    run('DELETE FROM directory_users WHERE user_id = ?', u.id);
    audit(sysReq(req), 'directory.user_removed', u.id, { via: 'scim' });
    res.status(204).end();
  });

  // --- groups ---
  /** Members of the group an owner picked become admins; when they leave it, they go back to members. Owners are never changed. */
  function syncAdminGroup(req) {
    const gid = getMeta('directory_admin_group') || '';
    const inGroup = new Set(gid ? all('SELECT user_id FROM directory_group_members WHERE group_id = ?', gid).map((r) => r.user_id) : []);
    for (const uid of inGroup) {
      const u = liveUser(uid);
      if (u && u.role === 'member') {
        run("UPDATE users SET role = 'admin' WHERE id = ?", uid);
        touchDir(uid);
        run('UPDATE directory_users SET admin_from_group = 1 WHERE user_id = ?', uid);
        audit(sysReq(req), 'directory.made_admin', uid, { via: 'scim group' });
      }
    }
    for (const r of all('SELECT user_id FROM directory_users WHERE admin_from_group = 1')) {
      if (inGroup.has(r.user_id)) continue;
      const u = liveUser(r.user_id);
      if (u && u.role === 'admin') { run("UPDATE users SET role = 'member' WHERE id = ?", u.id); audit(sysReq(req), 'directory.admin_removed', u.id, { via: 'scim group' }); }
      run('UPDATE directory_users SET admin_from_group = 0 WHERE user_id = ?', r.user_id);
    }
  }
  function groupRes(req, g, withMembers = true) {
    const out = { schemas: [GROUP], id: g.id, displayName: g.display_name,
      meta: { resourceType: 'Group', created: iso(g.created_at), lastModified: iso(g.updated_at), location: `${base(req)}/scim/v2/Groups/${g.id}` } };
    if (g.external_id) out.externalId = g.external_id;
    if (withMembers) out.members = all('SELECT u.id, u.name, u.email FROM directory_group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY u.name', g.id)
      .filter((u) => !isRemoved(u)).map((u) => ({ value: u.id, display: u.name, $ref: `${base(req)}/scim/v2/Users/${u.id}` }));
    return out;
  }
  const findGroup = (id) => { const g = one('SELECT * FROM directory_groups WHERE id = ?', String(id || '')); if (!g) throw new ScimError(404, 'No such group.'); return g; };
  const memberIds = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((m) => (m && typeof m === 'object' ? m.value : m)).filter((x) => typeof x === 'string' && liveUser(x));
  const addMembers = (gid, ids) => { for (const uid of ids) run('INSERT OR IGNORE INTO directory_group_members (group_id, user_id) VALUES (?,?)', gid, uid); };
  function checkGroupName(name, exceptId) {
    if (!name) throw new ScimError(400, 'displayName is needed.', 'invalidValue');
    if (one('SELECT id FROM directory_groups WHERE display_name = ? COLLATE NOCASE AND id != ?', name, exceptId || '')) throw new ScimError(409, 'A group with that name already exists.', 'uniqueness');
  }
  const wantsMembers = (req) => !/(^|,)\s*members\s*(,|$)/i.test(String(req.query.excludedAttributes || ''));

  scim.get('/Groups', (req, res) => {
    const f = parseFilter(req.query.filter, ['displayname', 'externalid', 'id']);
    let rows = all('SELECT * FROM directory_groups ORDER BY created_at');
    if (f) rows = rows.filter((g) => (f.attr === 'displayname' ? g.display_name.toLowerCase() === f.value.toLowerCase() : f.attr === 'externalid' ? g.external_id === f.value : g.id === f.value));
    const withMembers = wantsMembers(req);
    send(res, 200, page(req, rows, (g) => groupRes(req, g, withMembers)));
  });
  scim.get('/Groups/:id', (req, res) => send(res, 200, groupRes(req, findGroup(req.params.id), wantsMembers(req))));
  scim.post('/Groups', (req, res) => {
    const b = req.body || {};
    const name = plainText(str(b.displayName, 120), 120).trim();
    const gid = A.id('g');
    tx(() => {
      checkGroupName(name);
      const now = Date.now();
      run('INSERT INTO directory_groups (id, display_name, external_id, created_at, updated_at) VALUES (?,?,?,?,?)', gid, name, str(b.externalId) || null, now, now);
      addMembers(gid, memberIds(b.members));
      syncAdminGroup(req);
    });
    audit(sysReq(req), 'directory.group_added', gid, { via: 'scim', name });
    const out = groupRes(req, findGroup(gid));
    res.set('Location', out.meta.location);
    send(res, 201, out);
  });
  scim.put('/Groups/:id', (req, res) => {
    const g = findGroup(req.params.id);
    const b = req.body || {};
    tx(() => {
      const name = b.displayName !== undefined ? plainText(str(b.displayName, 120), 120).trim() : g.display_name;
      checkGroupName(name, g.id);
      run('UPDATE directory_groups SET display_name = ?, external_id = ?, updated_at = ? WHERE id = ?', name, b.externalId !== undefined ? str(b.externalId) || null : g.external_id, Date.now(), g.id);
      if (b.members !== undefined) { run('DELETE FROM directory_group_members WHERE group_id = ?', g.id); addMembers(g.id, memberIds(b.members)); }
      syncAdminGroup(req);
    });
    audit(sysReq(req), 'directory.group_updated', g.id, { via: 'scim' });
    send(res, 200, groupRes(req, findGroup(g.id)));
  });
  scim.patch('/Groups/:id', (req, res) => {
    const g = findGroup(req.params.id);
    const ops = (req.body && req.body.Operations) || [];
    if (!Array.isArray(ops)) throw new ScimError(400, 'Operations must be a list.', 'invalidSyntax');
    tx(() => {
      for (const op of ops) {
        const kind = String((op && op.op) || '').toLowerCase();
        const path = String((op && op.path) || '');
        const one1 = /^members\[value eq "([^"]+)"\]$/i.exec(path);
        if (kind === 'add' && /^members$/i.test(path)) addMembers(g.id, memberIds(op.value));
        else if (kind === 'remove' && one1) run('DELETE FROM directory_group_members WHERE group_id = ? AND user_id = ?', g.id, one1[1]);
        else if (kind === 'remove' && /^members$/i.test(path)) {
          const ids = (Array.isArray(op.value) ? op.value : op.value ? [op.value] : []).map((m) => (m && typeof m === 'object' ? m.value : m));
          if (!ids.length) run('DELETE FROM directory_group_members WHERE group_id = ?', g.id);
          for (const uid of ids) run('DELETE FROM directory_group_members WHERE group_id = ? AND user_id = ?', g.id, String(uid));
        } else if (kind === 'replace' && /^members$/i.test(path)) { run('DELETE FROM directory_group_members WHERE group_id = ?', g.id); addMembers(g.id, memberIds(op.value)); }
        else if ((kind === 'replace' || kind === 'add') && /^displayName$/i.test(path)) {
          const name = plainText(str(op.value, 120), 120).trim(); checkGroupName(name, g.id);
          run('UPDATE directory_groups SET display_name = ? WHERE id = ?', name, g.id);
        } else if ((kind === 'replace' || kind === 'add') && /^externalId$/i.test(path)) run('UPDATE directory_groups SET external_id = ? WHERE id = ?', str(op.value) || null, g.id);
        else if ((kind === 'replace' || kind === 'add') && !path && op.value && typeof op.value === 'object') {
          if (op.value.displayName !== undefined) { const name = plainText(str(op.value.displayName, 120), 120).trim(); checkGroupName(name, g.id); run('UPDATE directory_groups SET display_name = ? WHERE id = ?', name, g.id); }
          if (op.value.externalId !== undefined) run('UPDATE directory_groups SET external_id = ? WHERE id = ?', str(op.value.externalId) || null, g.id);
          if (op.value.members !== undefined) { if (kind === 'replace') run('DELETE FROM directory_group_members WHERE group_id = ?', g.id); addMembers(g.id, memberIds(op.value.members)); }
        } else if (!['add', 'replace', 'remove'].includes(kind)) throw new ScimError(400, `Unknown operation "${op && op.op}".`, 'invalidSyntax');
        else throw new ScimError(400, `Changing "${path}" isn't supported.`, 'invalidPath');
      }
      run('UPDATE directory_groups SET updated_at = ? WHERE id = ?', Date.now(), g.id);
      syncAdminGroup(req);
    });
    audit(sysReq(req), 'directory.group_updated', g.id, { via: 'scim' });
    send(res, 200, groupRes(req, findGroup(g.id), wantsMembers(req)));
  });
  scim.delete('/Groups/:id', (req, res) => {
    const g = findGroup(req.params.id);
    tx(() => {
      run('DELETE FROM directory_groups WHERE id = ?', g.id);
      if (getMeta('directory_admin_group') === g.id) setMeta('directory_admin_group', '');
      syncAdminGroup(req);
    });
    audit(sysReq(req), 'directory.group_removed', g.id, { via: 'scim', name: g.display_name });
    res.status(204).end();
  });

  // --- what this server supports (identity providers read these to set themselves up) ---
  scim.get('/ServiceProviderConfig', (req, res) => send(res, 200, {
    schemas: [SPC], documentationUri: 'https://github.com/nicholaslorizio/astute-nexa/blob/main/deploy/DIRECTORY.md',
    patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_PAGE }, changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false },
    authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'The token an owner makes in the Nexa admin console, under Directory sync.', primary: true }],
    meta: { resourceType: 'ServiceProviderConfig', location: `${base(req)}/scim/v2/ServiceProviderConfig` },
  }));
  const RESOURCE_TYPES = (req) => [
    { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: USER, meta: { resourceType: 'ResourceType', location: `${base(req)}/scim/v2/ResourceTypes/User` } },
    { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'Group', name: 'Group', endpoint: '/Groups', schema: GROUP, meta: { resourceType: 'ResourceType', location: `${base(req)}/scim/v2/ResourceTypes/Group` } },
  ];
  scim.get('/ResourceTypes', (req, res) => send(res, 200, { schemas: [LIST], totalResults: 2, startIndex: 1, itemsPerPage: 2, Resources: RESOURCE_TYPES(req) }));
  scim.get('/ResourceTypes/:id', (req, res) => { const r = RESOURCE_TYPES(req).find((x) => x.id === req.params.id); if (!r) throw new ScimError(404, 'No such resource type.'); send(res, 200, r); });
  const attr = (name, type, extra = {}) => ({ name, type, multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...extra });
  const SCHEMAS = [
    { id: USER, name: 'User', description: 'A person in the workspace', attributes: [
      attr('userName', 'string', { required: true, uniqueness: 'server' }), attr('displayName', 'string'), attr('title', 'string'), attr('active', 'boolean'),
      attr('name', 'complex', { subAttributes: [attr('formatted', 'string'), attr('givenName', 'string'), attr('familyName', 'string')] }),
      attr('emails', 'complex', { multiValued: true, subAttributes: [attr('value', 'string'), attr('type', 'string'), attr('primary', 'boolean')] }),
      attr('groups', 'complex', { multiValued: true, mutability: 'readOnly', subAttributes: [attr('value', 'string'), attr('display', 'string')] })] },
    { id: GROUP, name: 'Group', description: 'A group from the directory', attributes: [
      attr('displayName', 'string', { required: true, uniqueness: 'server' }),
      attr('members', 'complex', { multiValued: true, subAttributes: [attr('value', 'string'), attr('display', 'string')] })] },
  ];
  scim.get('/Schemas', (req, res) => send(res, 200, { schemas: [LIST], totalResults: SCHEMAS.length, startIndex: 1, itemsPerPage: SCHEMAS.length,
    Resources: SCHEMAS.map((s) => ({ ...s, schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'], meta: { resourceType: 'Schema', location: `${base(req)}/scim/v2/Schemas/${s.id}` } })) }));
  scim.get('/Schemas/:id', (req, res) => { const s = SCHEMAS.find((x) => x.id === req.params.id); if (!s) throw new ScimError(404, 'No such schema.'); send(res, 200, { ...s, schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'] }); });
  scim.use((req, res) => send(res, 404, { schemas: [ERROR], status: '404', detail: 'Not found.' }));
  // eslint-disable-next-line no-unused-vars
  scim.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    let detail = err.message;
    if (err.type === 'entity.parse.failed') { status = 400; detail = 'The body is not valid JSON.'; }
    if (status >= 500 && !(err instanceof ScimError) && !(err instanceof HttpError)) detail = 'Something went wrong on the server.';
    const body = { schemas: [ERROR], status: String(status), detail };
    if (err.scimType) body.scimType = err.scimType;
    send(res, status, body);
  });
  app.use('/scim/v2', scim);

  // =====================================================================================
  // Single sign-on: OpenID Connect
  // =====================================================================================
  async function checkUrl(u) {
    let x;
    try { x = new URL(u); } catch { throw bad('That is not a web address.'); }
    if (insecure) return x;
    if (x.protocol !== 'https:') throw bad('Use an https:// address.');
    if (x.username || x.password) throw bad('Leave the user name and password out of the address.');
    let addrs = [];
    try { addrs = await dns.promises.lookup(x.hostname, { all: true }); } catch { throw bad(`Nexa couldn't find ${x.hostname}. Check the address.`); }
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw bad('That address is not on the public internet.');
    return x;
  }
  async function getJson(u, what) {
    await checkUrl(u);
    let r, j;
    try {
      r = await doFetch(u, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
      j = await r.json();
    } catch { throw bad(`Nexa couldn't read the provider's ${what}. Check the issuer address.`); }
    if (!r.ok || !j || typeof j !== 'object') throw bad(`The provider's ${what} didn't load (status ${r.status}). Check the issuer address.`);
    return j;
  }
  /** Reads the provider's discovery document and checks it describes the same issuer. */
  async function discover(issuer) {
    const d = await getJson(issuer.replace(/\/$/, '') + '/.well-known/openid-configuration', 'sign-in settings');
    if (String(d.issuer || '').replace(/\/$/, '') !== issuer.replace(/\/$/, '')) throw bad(`The provider calls itself ${d.issuer || 'something else'}. Use exactly that as the issuer.`);
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
      if (typeof d[k] !== 'string') throw bad(`The provider's settings have no ${k}.`);
      await checkUrl(d[k]);
    }
    const methods = Array.isArray(d.token_endpoint_auth_methods_supported) ? d.token_endpoint_auth_methods_supported : ['client_secret_basic'];
    return { issuer: d.issuer, authorization_endpoint: d.authorization_endpoint, token_endpoint: d.token_endpoint, jwks_uri: d.jwks_uri,
      auth_method: methods.includes('client_secret_basic') ? 'client_secret_basic' : methods.includes('client_secret_post') ? 'client_secret_post' : 'client_secret_basic' };
  }

  // keys are kept for an hour; a token signed with a key we haven't seen fetches them again, at most once a minute
  let jwksCache = { uri: null, keys: null, at: 0, tried: 0 };
  async function keysFor(cfg, kid, fresh) {
    const now = Date.now();
    const stale = jwksCache.uri !== cfg.jwks_uri || now - jwksCache.at > 3600000;
    const missing = kid && jwksCache.keys && !jwksCache.keys.keys.some((k) => k.kid === kid);
    if (stale || ((missing || fresh) && now - jwksCache.tried > 60000)) {
      jwksCache.tried = now;
      const keys = await getJson(cfg.jwks_uri, 'signing keys');
      jwksCache = { uri: cfg.jwks_uri, keys, at: now, tried: now };
    }
    return jwksCache.keys;
  }

  // the short-lived cookie that ties the provider's answer to the browser that started the sign-in
  const STATE_COOKIE = 'nexa_oidc';
  const statePath = `${linkBase}/auth/sso/`;
  const stateSecret = () => { let s = getMeta('sso_state_secret'); if (!s) { s = crypto.randomBytes(32).toString('hex'); setMeta('sso_state_secret', s); } return s; };
  const signState = (v) => crypto.createHmac('sha256', stateSecret()).update(v).digest('base64url');
  const stateCookie = (v, maxAge) => `${STATE_COOKIE}=${v}; Path=${statePath}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`;
  const b64u = (b) => Buffer.from(b).toString('base64url');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function htmlPage(res, status, title, msg) {
    res.status(status).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Astute Nexa</title><link rel="stylesheet" href="${esc(linkBase)}/css/nexa.css"></head>
<body><div class="auth"><div class="auth-card"><h2>${esc(title)}</h2><p class="muted">${esc(msg)}</p><a class="btn" href="${esc(linkBase)}/#/login">Go to sign in</a></div></div></body></html>`);
  }
  const startLimit = A.rateLimiter(30, 15 * 60 * 1000);

  app.get('/auth/sso/start', (req, res) => {
    const cfg = ssoConfig();
    if (!cfg) return htmlPage(res, 404, 'Single sign-on is not set up', 'Sign in with your email and password, or ask an admin.');
    if (!startLimit(req.ip || '')) return htmlPage(res, 429, 'Too many tries', 'Wait 15 minutes, then try again.');
    const st = { state: b64u(crypto.randomBytes(18)), nonce: b64u(crypto.randomBytes(18)), verifier: b64u(crypto.randomBytes(32)),
      invite: req.query.invite ? String(req.query.invite).slice(0, 100) : null, exp: Date.now() + 10 * 60 * 1000 };
    const v = b64u(JSON.stringify(st));
    res.setHeader('Set-Cookie', stateCookie(`${v}.${signState(v)}`, 600));
    const u = new URL(cfg.authorization_endpoint);
    u.searchParams.set('client_id', cfg.client_id);
    u.searchParams.set('redirect_uri', base(req) + '/auth/sso/callback');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'openid email profile');
    u.searchParams.set('state', st.state);
    u.searchParams.set('nonce', st.nonce);
    u.searchParams.set('code_challenge', b64u(crypto.createHash('sha256').update(st.verifier).digest()));
    u.searchParams.set('code_challenge_method', 'S256');
    const hint = String(req.query.email || '');
    if (A.validEmail(hint)) u.searchParams.set('login_hint', hint);
    res.redirect(302, u.toString());
  });

  /** Checks the ID token. Returns its claims, or a reason it failed. */
  async function checkIdToken(cfg, idToken, nonce) {
    let jwt;
    try { jwt = decodeJwt(idToken); } catch { return { why: 'The provider sent back something that isn’t an ID token.' }; }
    let ok = verifySignature(jwt, await keysFor(cfg, jwt.header.kid));
    if (!ok) ok = verifySignature(jwt, await keysFor(cfg, jwt.header.kid, true)); // the provider may have rotated its keys
    if (!ok) return { why: 'The ID token’s signature didn’t check out.' };
    const c = jwt.claims, now = Math.floor(Date.now() / 1000);
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (c.iss !== cfg.issuer) return { why: 'The ID token came from a different issuer.' };
    if (!aud.includes(cfg.client_id) || (aud.length > 1 && c.azp && c.azp !== cfg.client_id)) return { why: 'The ID token is for a different app.' };
    if (!(c.exp > now - 60)) return { why: 'The ID token has expired. Try again.' };
    if (c.nbf && c.nbf > now + 60) return { why: 'The ID token isn’t valid yet. Check the server clock.' };
    if (c.nonce !== nonce) return { why: 'The ID token doesn’t answer this sign-in. Try again.' };
    return { claims: c };
  }

  async function callback(req, res) {
    const cfg = ssoConfig();
    const fail = (msg, status = 400) => { res.setHeader('Set-Cookie', stateCookie('', 0)); htmlPage(res, status, 'Sign-in didn’t finish', msg); };
    if (!cfg) return htmlPage(res, 404, 'Single sign-on is not set up', 'Sign in with your email and password, or ask an admin.');
    const q = req.query;
    if (q.error) return fail(q.error === 'access_denied' ? 'The sign-in was cancelled or your account isn’t allowed to use this app. Ask your IT team.' : 'The sign-in service sent back an error: ' + String(q.error_description || q.error).slice(0, 200));
    const raw = A.parseCookies(req.headers.cookie)[STATE_COOKIE] || '';
    const [v, sig] = raw.split('.');
    let st = null;
    try { if (v && sig && sig.length === signState(v).length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(signState(v)))) st = JSON.parse(Buffer.from(v, 'base64url').toString()); } catch { st = null; }
    if (!st || st.exp < Date.now() || !q.state || q.state !== st.state || !q.code) return fail('The sign-in took too long or came from somewhere else. Try again.');
    const secret = unseal(cfg.client_secret);
    if (!secret) return fail('Single sign-on needs its client secret saved again. Ask an owner to open the admin console.', 503);

    let tokens;
    try {
      await checkUrl(cfg.token_endpoint);
      const body = new URLSearchParams({ grant_type: 'authorization_code', code: String(q.code), redirect_uri: base(req) + '/auth/sso/callback', code_verifier: st.verifier });
      const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
      if (cfg.auth_method === 'client_secret_post') { body.set('client_id', cfg.client_id); body.set('client_secret', secret); }
      else headers.Authorization = 'Basic ' + Buffer.from(encodeURIComponent(cfg.client_id) + ':' + encodeURIComponent(secret)).toString('base64');
      const r = await doFetch(cfg.token_endpoint, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10000) });
      tokens = await r.json();
      if (!r.ok || !tokens.id_token) throw new Error('no id_token');
    } catch { return fail('Nexa couldn’t confirm the sign-in with your provider. Check the client ID and secret in the admin console.'); }
    let checked;
    try { checked = await checkIdToken(cfg, tokens.id_token, st.nonce); } catch { checked = { why: 'Nexa couldn’t load the provider’s signing keys. Try again.' }; }
    if (checked.why) return fail(checked.why);
    const c = checked.claims;
    // most providers put the address in email; some send it only in preferred_username or upn
    const email = [c.email, c.preferred_username, c.upn].map((x) => String(x || '').trim()).find((x) => A.validEmail(x));
    if (!email) return fail('Your account has no email address Nexa can use. Ask your IT team to add one.');
    if (c.email_verified === false || c.email_verified === 'false') return fail('Your provider says that email address isn’t confirmed.');
    if (!cfg.domains.includes(domainOf(email))) return fail(`This workspace uses single sign-on for ${cfg.domains.map((d) => '@' + d).join(', ')} addresses only.`, 403);
    const name = String(c.name || [c.given_name, c.family_name].filter(Boolean).join(' ') || '').trim();

    let uid;
    const fake = sysReq(req);
    const u = one('SELECT * FROM users WHERE email = ?', email);
    if (u && !isRemoved(u)) {
      if (u.status !== 'active') return fail('Your account in this workspace is turned off. Ask an admin.', 403);
      uid = u.id;
    } else if (st.invite) {
      const th = A.sha256(String(st.invite));
      uid = A.id('u');
      try {
        tx(() => {
          const inv = one('SELECT * FROM invites WHERE token_hash = ?', th);
          if (!inv || inv.used_at || inv.expires_at < Date.now()) throw new HttpError(404, 'This invite link is not valid any more.');
          if (inv.email.toLowerCase() !== email.toLowerCase()) throw new HttpError(403, `This invite is for ${inv.email}. Sign in with that account.`);
          run('INSERT INTO users (id, email, name, pass_hash, role, created_at) VALUES (?,?,?,?,?,?)', uid, inv.email, plainText(name || email.split('@')[0], 80).trim(), A.SSO_ONLY, inv.role, Date.now());
          run('UPDATE invites SET used_at = ? WHERE token_hash = ?', Date.now(), th);
          if (inv.role !== 'guest') addToChannels(uid, ['general']);
        });
      } catch (e) { return fail(e.message, e.status || 400); }
      fake.user = { id: uid }; audit(fake, 'user.joined', uid, { via: 'oidc' });
    } else if (cfg.jit) {
      uid = A.id('u');
      tx(() => {
        run('INSERT INTO users (id, email, name, pass_hash, role, created_at) VALUES (?,?,?,?,?,?)', uid, email, plainText(name || email.split('@')[0], 80).trim() || 'New member', A.SSO_ONLY, 'member', Date.now());
        addToChannels(uid, ['general', 'random']);
      });
      fake.user = { id: uid }; audit(fake, 'user.joined_by_sso', uid, { via: 'oidc' });
    } else {
      return fail('You don’t have an account in this workspace yet. Ask your IT team to add you to the Nexa app.', 403);
    }
    fake.user = { id: uid };
    audit(fake, 'auth.login', uid, { via: 'oidc' });
    res.setHeader('Set-Cookie', [stateCookie('', 0), auth.cookieFor(auth.createSession(uid, req.get('user-agent')), auth.SESSION_TTL_MS)]);
    res.redirect(302, `${linkBase}/#/home`);
  }
  app.get('/auth/sso/callback', wrap(callback));

  // =====================================================================================
  // Admin console
  // =====================================================================================
  app.get('/api/admin/directory', auth.requireRole('admin'), (req, res) => {
    const c = ssoConfig();
    const synced = all('SELECT u.email FROM directory_users d JOIN users u ON u.id = d.user_id').filter((u) => !isRemoved(u)).length;
    const groups = all('SELECT g.id, g.display_name, (SELECT COUNT(*) FROM directory_group_members m WHERE m.group_id = g.id) AS members FROM directory_groups g ORDER BY g.display_name COLLATE NOCASE');
    res.json({
      pro: plan.isPro(), can_edit: req.user.role === 'owner',
      scim: { base_url: base(req) + '/scim/v2', on: !!getMeta('scim_token_hash'), made_at: +getMeta('scim_token_made') || null, last_used_at: +getMeta('scim_last_used') || null,
        people: synced, groups: groups.map((g) => ({ id: g.id, name: g.display_name, members: g.members })), admin_group: getMeta('directory_admin_group') || null },
      sso: { redirect_uri: base(req) + '/auth/sso/callback', sign_in_url: base(req) + '/auth/sso/start', key_ready: !!key,
        ...(c ? { configured: true, issuer: c.issuer, client_id: c.client_id, secret_saved: !!unseal(c.client_secret), domains: c.domains, enforce: !!c.enforce, jit: !!c.jit, label: c.label, updated_at: c.updated_at }
          : { configured: false }) },
    });
  });

  app.post('/api/admin/scim/token', auth.requireRole('owner'), (req, res) => {
    needPro('Directory sync');
    const token = 'nxs_' + crypto.randomBytes(32).toString('base64url');
    setMeta('scim_token_hash', A.sha256(token));
    setMeta('scim_token_made', String(Date.now()));
    setMeta('scim_last_used', '');
    audit(req, 'directory.token_made');
    res.json({ token, base_url: base(req) + '/scim/v2' });
  });
  app.delete('/api/admin/scim/token', auth.requireRole('owner'), (req, res) => {
    setMeta('scim_token_hash', '');
    audit(req, 'directory.turned_off');
    res.json({ ok: true });
  });
  app.patch('/api/admin/scim', auth.requireRole('owner'), (req, res) => {
    needPro('Directory sync');
    const b = req.body || {};
    if (b.admin_group !== undefined) {
      const gid = b.admin_group ? String(b.admin_group) : '';
      if (gid && !one('SELECT id FROM directory_groups WHERE id = ?', gid)) throw new HttpError(404, 'That group is gone.');
      tx(() => { setMeta('directory_admin_group', gid); syncAdminGroup(req); });
      audit(req, 'directory.admin_group_set', gid || null);
    }
    res.json({ ok: true, admin_group: getMeta('directory_admin_group') || null });
  });

  app.put('/api/admin/sso', auth.requireRole('owner'), wrap(async (req, res) => {
    needPro('Single sign-on');
    if (!key) throw new HttpError(503, 'This server can’t keep a client secret safely yet. Whoever runs it adds NEXA_SECRET_KEY (see deploy/DIRECTORY.md in the Nexa source).');
    const b = req.body || {};
    const old = ssoConfig();
    const issuer = str(b.issuer, 300);
    const clientId = str(b.client_id, 300);
    if (!issuer) throw bad('Enter the issuer address from your identity provider.');
    if (!clientId) throw bad('Enter the client ID (application ID) from your identity provider.');
    const domains = parseDomains(b.domains);
    if (!domains.length) throw bad('Enter at least one email domain people sign in with, like yourcompany.com.');
    const badDomain = domains.find((d) => !validDomain(d));
    if (badDomain) throw bad(`"${badDomain}" isn't a domain. Use something like yourcompany.com.`);
    const secretIn = typeof b.client_secret === 'string' ? b.client_secret.trim() : '';
    const sameApp = old && old.issuer.replace(/\/$/, '') === issuer.replace(/\/$/, '') && old.client_id === clientId;
    const sealed = secretIn ? seal(secretIn.slice(0, 1000)) : sameApp && unseal(old.client_secret) ? old.client_secret : null;
    if (!sealed) throw bad('Enter the client secret from your identity provider.');
    const d = await discover(issuer);
    const cfg = { ...d, client_id: clientId, client_secret: sealed, domains, enforce: bool(b.enforce) === true, jit: bool(b.jit) !== false,
      label: plainText(str(b.label, 40), 40).trim() || DEFAULT_LABEL, updated_at: Date.now() };
    setMeta('sso_oidc', JSON.stringify(cfg));
    jwksCache = { uri: null, keys: null, at: 0, tried: 0 };
    audit(req, old ? 'sso.updated' : 'sso.set_up', null, { issuer: cfg.issuer, domains, enforce: cfg.enforce, jit: cfg.jit, new_secret: !!secretIn });
    res.json({ ok: true, issuer: cfg.issuer, label: cfg.label });
  }));
  app.delete('/api/admin/sso', auth.requireRole('owner'), (req, res) => {
    setMeta('sso_oidc', '');
    audit(req, 'sso.removed');
    res.json({ ok: true });
  });

  return { ssoRequired, publicInfo, ssoLabel: () => (ssoConfig() || {}).label || DEFAULT_LABEL };
}

module.exports = { attachDirectory, verifySignature, decodeJwt, privateIp, parseDomains };
