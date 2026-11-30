'use strict';
// Custom email domains (Pro): people in a workspace send and receive mail as name@theirdomain.com.
//
// Sending. Nexa adds the domain to Brevo (the same NEXA_BREVO_API_KEY that sends mail), shows the DNS
// records Brevo asks for, and asks Brevo to check them. Brevo then signs mail from that domain (DKIM).
// Ownership. Every workspace on the shared Brevo account would see the same Brevo records, so Nexa
// also asks for its own TXT record with a secret for this workspace (_nexa-verify). Only the workspace
// whose secret is in the domain's DNS can switch the domain on.
// Receiving. Brevo's inbound mail needs a different subdomain from the sending one, and Postmark takes
// one inbound domain per server on its paid plans. So the domain's mail is forwarded instead: the
// domain's own mail host, or a free forwarder like Cloudflare Email Routing or ImprovMX, forwards all
// of the domain's mail to one Nexa address for this domain, and Nexa hands each message to the person
// whose address it was sent to. Mail for an address nobody has goes to the domain's catch-all person.
// See deploy/MAIL.md, "Your own domain".
const crypto = require('node:crypto');
const dnsPromises = require('node:dns/promises');
const A = require('./auth');
const { needsPro } = require('./plan');

const BREVO_API = 'https://api.brevo.com/v3';
const MAX_DOMAINS = 5;
const CHECK_EVERY_MS = 15 * 1000;
const ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789';
const randomToken = (n) => [...crypto.randomBytes(n)].map((x) => ALPHA[x % 32]).join('');
const SPF_INCLUDE = 'include:spf.brevo.com';
const DEFAULT_DMARC = 'v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com';

// Mailbox services people already send from: a domain like these can't be put on Brevo by a workspace.
const SHARED = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net', 'zoho.com', 'yandex.com', 'mail.com',
  'onrender.com', 'github.io', 'postmarkapp.com', 'brevo.com', 'sendinblue.com', 'example.com', 'example.org', 'example.net']);

/** A domain name from what someone typed, lowercased, or null when it can't be one. */
function normDomain(v) {
  let s = String(v || '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/^.*@/, '').replace(/\/.*$/, '').replace(/\.$/, '').replace(/^www\./, '');
  if (s.length > 253 || !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(s)) return null;
  return s;
}
const isShared = (d) => [...SHARED].some((x) => d === x || d.endsWith('.' + x));

/** The part of a DNS name before the domain: '' for the domain itself. Brevo writes '@', '' or the full name. */
function hostPart(host, domain) {
  let h = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (h === '@' || h === domain) return '';
  if (h.endsWith('.' + domain)) h = h.slice(0, -(domain.length + 1));
  return h;
}
const fqdn = (host, domain) => (host ? `${host}.${domain}` : domain);

/** Talks to Brevo's sender-domain API. Every call throws an Error with .status on a refusal. */
function createBrevoDomains(apiKey, { fetch: doFetch = (...a) => fetch(...a), base = BREVO_API } = {}) {
  async function call(method, p, body) {
    let res;
    try {
      res = await doFetch(base + p, { method, headers: { 'api-key': apiKey, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    } catch (e) { const err = new Error('Could not reach Brevo: ' + (e && e.message)); err.status = 502; throw err; }
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) {
      const err = new Error(String((json && (json.message || json.code)) || text || res.statusText).slice(0, 300));
      err.status = res.status;
      err.code = json && json.code;
      throw err;
    }
    return json;
  }
  // { purpose, type, host, value, ok } for each record Brevo lists
  function records(json, domain) {
    const r = (json && json.dns_records) || {};
    const out = [];
    const add = (key, purpose) => {
      const x = r[key];
      if (x && x.value) out.push({ purpose, type: String(x.type || 'TXT').toUpperCase(), host: hostPart(x.host_name, domain), value: String(x.value), ok: x.status === true });
    };
    add('brevo_code', 'brevo_code');
    add('dkim_record', 'dkim');
    add('dmarc_record', 'dmarc');
    return out;
  }
  const name = (d) => encodeURIComponent(d);
  return {
    kind: 'brevo',
    /** Adds the domain, or finds it when this Brevo account has it already. */
    async add(domain) {
      try {
        const j = await call('POST', '/senders/domains', { name: domain });
        if (j && j.dns_records) return { records: records(j, domain), authenticated: false };
      } catch (e) {
        if (!(e.status === 400 && /exist/i.test(e.message))) throw e;
      }
      return this.get(domain);
    },
    async get(domain) {
      const j = await call('GET', `/senders/domains/${name(domain)}`);
      return { records: records(j, domain), authenticated: !!(j && j.authenticated), verified: !!(j && j.verified) };
    },
    /** true when Brevo found its records; false when they aren't there yet */
    async authenticate(domain) {
      try { await call('PUT', `/senders/domains/${name(domain)}/authenticate`); return true; } catch (e) { if (e.status === 400) return false; throw e; }
    },
    async remove(domain) {
      try { await call('DELETE', `/senders/domains/${name(domain)}`); } catch (e) { if (e.status !== 404) throw e; }
    },
  };
}

/** Looks up TXT records. Returns [] when there are none, and null when the lookup itself failed. */
async function txt(resolver, name) {
  try { return (await resolver.resolveTxt(name)).map((parts) => parts.join('')); } catch (e) {
    if (e && ['ENOTFOUND', 'ENODATA', 'ENODOMAIN'].includes(e.code)) return [];
    return null;
  }
}

/**
 * Checks each record in DNS. Brevo's own check decides for its records; this shows people which line is missing.
 * @returns {Promise<object[]>} the records with ok set from DNS (true, false, or null when DNS didn't answer)
 */
async function checkDns(domain, recs, resolver = dnsPromises) {
  const cache = new Map();
  const look = (host) => { const n = fqdn(host, domain); if (!cache.has(n)) cache.set(n, txt(resolver, n)); return cache.get(n); };
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase().replace(/^"|"$/g, '');
  const out = [];
  for (const r of recs) {
    const found = await look(r.host);
    let ok = null;
    if (found) {
      if (r.purpose === 'spf') ok = found.some((v) => /^v=spf1\b/i.test(v) && v.toLowerCase().includes(SPF_INCLUDE));
      else if (r.purpose === 'dmarc') ok = found.some((v) => /^v=dmarc1\b/i.test(v.trim()));
      else ok = found.some((v) => norm(v) === norm(r.value));
    }
    out.push({ ...r, dns: ok });
  }
  return out;
}

/**
 * The admin routes for domains, and what Relay asks: which address someone sends from, and who a
 * forwarded message is for.
 */
function attachMailDomains({ store, auth, audit, HttpError, app, wrap, plan, provider = null, inbound = null, mailbox = null, resolver = dnsPromises }) {
  const { one, all, run, tx } = store;
  run(`CREATE TABLE IF NOT EXISTS mail_domains (
    domain TEXT PRIMARY KEY COLLATE NOCASE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified')),
    verify_token TEXT NOT NULL,
    route_token TEXT NOT NULL UNIQUE,
    records TEXT NOT NULL DEFAULT '[]',
    catchall_user TEXT,
    added_by TEXT,
    added_at INTEGER NOT NULL,
    checked_at INTEGER,
    verified_at INTEGER,
    last_mail_at INTEGER
  )`);
  const cols = store.all('PRAGMA table_info(users)').map((c) => c.name);
  if (!cols.includes('domain_addr')) run('ALTER TABLE users ADD COLUMN domain_addr TEXT COLLATE NOCASE');

  const inboundAddr = inbound && A.validEmail(String(inbound.address || '')) ? String(inbound.address).toLowerCase() : null;
  /** The address the domain's mail is forwarded to. */
  function forwardTo(row) {
    if (!inboundAddr) return null;
    const [local, host] = inboundAddr.split('@');
    return `${local.split('+')[0]}+${mailbox ? mailbox + '.' : ''}d-${row.route_token}@${host}`;
  }
  const ownRecord = (row) => ({ purpose: 'ownership', type: 'TXT', host: '_nexa-verify', value: `nexa-domain-verify=${row.verify_token}`, ok: false });
  const spfRecord = () => ({ purpose: 'spf', type: 'TXT', host: '', value: `v=spf1 ${SPF_INCLUDE} ~all`, ok: false, optional: true });
  // all the records to show, in the order people add them
  function recordsFor(row) {
    const saved = JSON.parse(row.records || '[]');
    const brevo = saved.filter((r) => r.purpose !== 'ownership' && r.purpose !== 'spf');
    const dmarc = brevo.find((r) => r.purpose === 'dmarc');
    const out = [ownRecord(row), ...brevo.filter((r) => r.purpose !== 'dmarc'), spfRecord(), dmarc ? { ...dmarc, optional: true } : { purpose: 'dmarc', type: 'TXT', host: '_dmarc', value: DEFAULT_DMARC, ok: false, optional: true }];
    const prev = new Map(saved.map((r) => [r.purpose, r]));
    return out.map((r) => ({ ...r, ok: prev.has(r.purpose) ? !!prev.get(r.purpose).ok : r.ok, dns: prev.has(r.purpose) ? prev.get(r.purpose).dns ?? null : null }));
  }
  const domainOf = (addr) => String(addr || '').toLowerCase().split('@')[1] || '';
  const verified = (d) => one("SELECT * FROM mail_domains WHERE domain = ? AND status = 'verified'", d);

  function view(row) {
    const people = all("SELECT id, name, email, domain_addr FROM users WHERE status = 'active' AND role != 'guest' AND domain_addr LIKE ?", '%@' + row.domain)
      .map((u) => ({ id: u.id, name: u.name, address: u.domain_addr }));
    const c = row.catchall_user && one('SELECT id, name FROM users WHERE id = ?', row.catchall_user);
    return {
      domain: row.domain, status: row.status, records: recordsFor(row), forward_to: forwardTo(row), people,
      catchall: c ? { id: c.id, name: c.name } : null, added_at: row.added_at, checked_at: row.checked_at, verified_at: row.verified_at, last_mail_at: row.last_mail_at,
    };
  }
  const getRow = (d) => {
    const n = normDomain(d);
    const row = n && one('SELECT * FROM mail_domains WHERE domain = ?', n);
    if (!row) throw new HttpError(404, 'That domain is not set up here.');
    return row;
  };
  const requirePro = (what) => { if (!plan.isPro()) throw needsPro(HttpError, what); };

  app.get('/api/admin/mail-domains', auth.requireRole('admin'), (req, res) => {
    res.json({
      pro: plan.isPro(), ready: !!provider, receiving: !!inboundAddr, max: MAX_DOMAINS,
      domains: all('SELECT * FROM mail_domains ORDER BY added_at').map(view),
      people: all("SELECT id, name, email, domain_addr FROM users WHERE status = 'active' AND role != 'guest' ORDER BY name COLLATE NOCASE")
        .map((u) => ({ id: u.id, name: u.name, email: u.email, address: u.domain_addr || null })),
    });
  });

  app.post('/api/admin/mail-domains', auth.requireRole('admin'), wrap(async (req, res) => {
    requirePro('Sending from your own domain');
    if (!provider) throw new HttpError(503, 'Your own domain needs Brevo for sending. The person who runs this Nexa server sets NEXA_BREVO_API_KEY (see deploy/MAIL.md).');
    const domain = normDomain(req.body && req.body.domain);
    if (!domain) throw new HttpError(400, 'Enter a domain like yourcompany.com.');
    if (isShared(domain)) throw new HttpError(400, `${domain} belongs to a mail or hosting service. Use a domain your organization owns.`);
    if (one('SELECT 1 AS x FROM mail_domains WHERE domain = ?', domain)) throw new HttpError(409, 'That domain is already here.');
    if (one('SELECT COUNT(*) AS n FROM mail_domains').n >= MAX_DOMAINS) throw new HttpError(400, `A workspace can have ${MAX_DOMAINS} domains. Remove one first.`);
    let got;
    try { got = await provider.add(domain); } catch (e) { throw new HttpError(502, 'Brevo could not add the domain: ' + e.message); }
    let route;
    do { route = randomToken(10); } while (one('SELECT 1 AS x FROM mail_domains WHERE route_token = ?', route));
    run('INSERT INTO mail_domains (domain, verify_token, route_token, records, catchall_user, added_by, added_at) VALUES (?,?,?,?,?,?,?)',
      domain, randomToken(24), route, JSON.stringify(got.records || []), req.user.id, req.user.id, Date.now());
    audit(req, 'mail.domain_added', domain);
    res.status(201).json({ domain: view(one('SELECT * FROM mail_domains WHERE domain = ?', domain)) });
  }));

  // Looks the records up, asks Brevo to check its own, and switches the domain on once both are right.
  app.post('/api/admin/mail-domains/:domain/check', auth.requireRole('admin'), wrap(async (req, res) => {
    const row = getRow(req.params.domain);
    requirePro('Sending from your own domain');
    if (!provider) throw new HttpError(503, 'Brevo is not set up on this server.');
    if (row.checked_at && Date.now() - row.checked_at < CHECK_EVERY_MS) throw new HttpError(429, 'Checked a moment ago. Give DNS a few seconds and try again.');
    let brevo;
    try {
      const authed = await provider.authenticate(row.domain);
      brevo = await provider.get(row.domain);
      if (authed) brevo.authenticated = true;
    } catch (e) { throw new HttpError(502, 'Brevo could not check the domain: ' + e.message); }
    const fromBrevo = new Map((brevo.records || []).map((r) => [r.purpose, r]));
    const merged = recordsFor({ ...row, records: JSON.stringify(brevo.records || []) });
    const checked = await checkDns(row.domain, merged, resolver);
    // Brevo's answer stands for its records; DNS decides for ours
    const final = checked.map((r) => ({ ...r, ok: fromBrevo.has(r.purpose) ? (brevo.authenticated || !!fromBrevo.get(r.purpose).ok) : r.dns === true }));
    const owns = final.find((r) => r.purpose === 'ownership').ok;
    const on = owns && !!brevo.authenticated;
    tx(() => {
      run('UPDATE mail_domains SET records = ?, checked_at = ?, status = ?, verified_at = COALESCE(verified_at, ?) WHERE domain = ?',
        JSON.stringify(final), Date.now(), on ? 'verified' : 'pending', on ? Date.now() : null, row.domain);
      if (on && row.status !== 'verified') {
        // people who already sign in with an address on this domain send from it
        for (const u of all("SELECT id, email FROM users WHERE status = 'active' AND role != 'guest' AND domain_addr IS NULL")) {
          if (domainOf(u.email) === row.domain && !one('SELECT 1 AS x FROM users WHERE domain_addr = ?', u.email)) run('UPDATE users SET domain_addr = ? WHERE id = ?', u.email.toLowerCase(), u.id);
        }
      }
    });
    if (on && row.status !== 'verified') audit(req, 'mail.domain_verified', row.domain);
    const missing = final.filter((r) => !r.ok && !r.optional).map((r) => r.purpose);
    res.json({ domain: view(one('SELECT * FROM mail_domains WHERE domain = ?', row.domain)), missing });
  }));

  app.patch('/api/admin/mail-domains/:domain', auth.requireRole('admin'), (req, res) => {
    const row = getRow(req.params.domain);
    const b = req.body || {};
    if (b.catchall_user !== undefined) {
      const u = b.catchall_user === null ? null : one("SELECT id, role FROM users WHERE id = ? AND status = 'active'", String(b.catchall_user));
      if (b.catchall_user !== null && (!u || u.role === 'guest')) throw new HttpError(400, 'Pick someone in the workspace who is not a guest.');
      run('UPDATE mail_domains SET catchall_user = ? WHERE domain = ?', u ? u.id : null, row.domain);
      audit(req, 'mail.domain_catchall', row.domain, { user: u ? u.id : null });
    }
    res.json({ domain: view(one('SELECT * FROM mail_domains WHERE domain = ?', row.domain)) });
  });

  app.delete('/api/admin/mail-domains/:domain', auth.requireRole('admin'), wrap(async (req, res) => {
    const row = getRow(req.params.domain);
    // Only a workspace that proved it owns the domain takes it off Brevo; another workspace may be using it.
    if (row.status === 'verified' && provider) {
      try { await provider.remove(row.domain); } catch (e) { throw new HttpError(502, 'Brevo could not remove the domain: ' + e.message); }
    }
    tx(() => {
      run('DELETE FROM mail_domains WHERE domain = ?', row.domain);
      run('UPDATE users SET domain_addr = NULL WHERE domain_addr LIKE ?', '%@' + row.domain);
    });
    audit(req, 'mail.domain_removed', row.domain);
    res.json({ ok: true });
  }));

  // Gives someone an address on one of the workspace's domains, or takes it away (address: null).
  app.put('/api/admin/mail-addresses/:user', auth.requireRole('admin'), (req, res) => {
    const u = one("SELECT id, name, role, status FROM users WHERE id = ?", String(req.params.user));
    if (!u || u.status !== 'active') throw new HttpError(404, 'That person is not in this workspace.');
    const raw = req.body && req.body.address;
    if (raw === null || raw === '') {
      run('UPDATE users SET domain_addr = NULL WHERE id = ?', u.id);
      audit(req, 'mail.address_cleared', u.id);
      return res.json({ address: null });
    }
    requirePro('Addresses on your own domain');
    if (u.role === 'guest') throw new HttpError(400, 'Guests can only email people in this workspace, so they get no address.');
    const addr = String(raw || '').trim().toLowerCase();
    if (!A.validEmail(addr) || !/^[a-z0-9][a-z0-9._+-]{0,63}@/.test(addr)) throw new HttpError(400, 'Use letters, numbers, dots, dashes or underscores before the @.');
    if (!one('SELECT 1 AS x FROM mail_domains WHERE domain = ?', domainOf(addr))) throw new HttpError(400, `Add ${domainOf(addr)} under Email domains first.`);
    const taken = one('SELECT id FROM users WHERE domain_addr = ? AND id != ?', addr, u.id) || one('SELECT id FROM users WHERE email = ? AND id != ?', addr, u.id);
    if (taken) throw new HttpError(409, 'Someone else already uses that address.');
    run('UPDATE users SET domain_addr = ? WHERE id = ?', addr, u.id);
    audit(req, 'mail.address_set', u.id, { address: addr });
    res.json({ address: addr });
  });

  /** The address someone sends from on their domain, when it is on and the workspace is on Pro. */
  function fromFor(user) {
    if (!provider || !plan.isPro() || !user || user.role === 'guest') return null;
    const u = one('SELECT domain_addr FROM users WHERE id = ?', user.id);
    if (!u || !u.domain_addr || !verified(domainOf(u.domain_addr))) return null;
    return u.domain_addr;
  }
  /** Who has this address on one of the workspace's domains. */
  const userByAddress = (addr) => one("SELECT id, name, email, role FROM users WHERE domain_addr = ? AND status = 'active'", String(addr || '').toLowerCase());

  const headerVals = (p, names) => (Array.isArray(p.Headers) ? p.Headers : []).filter((x) => names.includes(String(x.Name).toLowerCase())).map((x) => String(x.Value));
  const addrsIn = (s) => String(s || '').match(/[^\s<>,;"']+@[^\s<>,;"']+/g) || [];
  /**
   * Who a message forwarded from a domain is for. Forwarders keep the original To and Cc, and most add
   * Delivered-To, X-Original-To or X-Forwarded-To with the address it was sent to.
   * @returns {null|{domain: string, users: object[]}} null when the token isn't one of this workspace's domains
   */
  function routeForwarded(token, p) {
    const row = one("SELECT * FROM mail_domains WHERE route_token = ?", String(token || ''));
    if (!row) return null;
    const seen = new Set();
    const cands = [];
    const add = (a) => { a = String(a || '').toLowerCase().trim(); if (a && domainOf(a) === row.domain && !seen.has(a)) { seen.add(a); cands.push(a); } };
    for (const v of headerVals(p, ['x-original-to', 'x-forwarded-to', 'delivered-to', 'x-envelope-to', 'envelope-to'])) addrsIn(v).forEach(add);
    for (const k of ['ToFull', 'CcFull', 'BccFull']) for (const x of (Array.isArray(p[k]) ? p[k] : [])) add(x && x.Email);
    for (const k of ['To', 'Cc', 'Bcc']) addrsIn(p[k]).forEach(add);
    const users = new Map();
    for (const a of cands) { const u = userByAddress(a); if (u && u.role !== 'guest') users.set(u.id, u); }
    if (!users.size && row.catchall_user) {
      const c = one("SELECT id, name, email, role FROM users WHERE id = ? AND status = 'active'", row.catchall_user);
      if (c && c.role !== 'guest') users.set(c.id, c);
    }
    run('UPDATE mail_domains SET last_mail_at = ? WHERE domain = ?', Date.now(), row.domain);
    return { domain: row.domain, users: [...users.values()] };
  }

  return { fromFor, userByAddress, routeForwarded };
}

module.exports = { attachMailDomains, createBrevoDomains, checkDns, normDomain, hostPart, SPF_INCLUDE, MAX_DOMAINS };
