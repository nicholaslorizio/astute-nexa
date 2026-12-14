'use strict';
// News and offers from Astute Nexa, and each person's choice about them.
//
// Everyone with an account gets account and service mail: password links, billing, notices about the service.
// Marketing mail (news, offers, product announcements) goes only to people who have not opted out. People choose
// at sign-up (a box on the start page, unticked unless they tick it), in their profile, or with the unsubscribe
// link that every such email carries.
//
// The Marketing app, when it comes, sends with these:
//  - recipients(): the people a marketing email may go to, each with their own unsubscribe link
//  - withUnsubscribe(msg, userId): adds that link to the email, as a footer and as the List-Unsubscribe headers
//    that Gmail and Apple Mail show as an Unsubscribe button (RFC 8058 one-click)
// and the cloud host lists every workspace's owners with workspaceContacts(), for news about the service itself.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REMOVED = '%@removed.invalid';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// the unsubscribe page shows whose address it is without spelling it out to anyone the email was forwarded to
const masked = (email) => { const [a, d] = String(email).split('@'); return d ? a.slice(0, 1) + '•••@' + d : '•••'; };

function createMarketing({ store, linkBase = '', publicUrl = '', audit = () => {} }) {
  const { one, all, run } = store;
  const base = () => String(typeof publicUrl === 'function' ? publicUrl() : publicUrl || '').replace(/\/$/, '');

  function tokenFor(uid) {
    const u = one('SELECT marketing_token FROM users WHERE id = ?', uid);
    if (!u) return null;
    if (u.marketing_token) return u.marketing_token;
    const t = crypto.randomBytes(24).toString('base64url');
    run('UPDATE users SET marketing_token = ? WHERE id = ? AND marketing_token IS NULL', t, uid);
    return one('SELECT marketing_token FROM users WHERE id = ?', uid).marketing_token;
  }

  /** The person's choice: optedOut, and when they last chose (null if they never saw the choice). */
  function status(uid) {
    const u = one('SELECT marketing_opt_out, marketing_changed_at FROM users WHERE id = ?', uid);
    return u ? { optedOut: !!u.marketing_opt_out, changedAt: u.marketing_changed_at || null } : null;
  }

  function setOptOut(uid, optOut, via, req = null) {
    run('UPDATE users SET marketing_opt_out = ?, marketing_changed_at = ? WHERE id = ?', optOut ? 1 : 0, Date.now(), uid);
    audit(req || { user: { id: uid }, ip: null }, optOut ? 'marketing.opt_out' : 'marketing.opt_in', uid, { via });
    return status(uid);
  }

  /** The full unsubscribe link for one person, or null while this server doesn't know its public address. */
  function unsubscribeUrl(uid) {
    const b = base();
    const t = b && tokenFor(uid);
    return t ? `${b}${linkBase}/unsubscribe/${t}` : null;
  }

  /** Who a marketing email may go to: active people who have not opted out, owners unless other roles are named. */
  function recipients({ roles = ['owner'] } = {}) {
    const rs = roles.filter((r) => ['owner', 'admin', 'member', 'guest'].includes(r));
    if (!rs.length) return [];
    return all(`SELECT id, name, email, role FROM users WHERE status = 'active' AND marketing_opt_out = 0 AND email NOT LIKE ?
      AND role IN (${rs.map(() => '?').join(',')}) ORDER BY created_at`, REMOVED, ...rs)
      .map((u) => ({ ...u, unsubscribeUrl: unsubscribeUrl(u.id) }));
  }

  /**
   * A marketing email ready to send to one person: their unsubscribe link at the foot and in its headers.
   * Refuses someone who opted out, and refuses to send without a link, so no marketing email goes out without one.
   */
  function withUnsubscribe(msg, uid) {
    const s = status(uid);
    if (!s) throw new Error('No such person.');
    if (s.optedOut) throw new Error('This person opted out of marketing email.');
    const url = unsubscribeUrl(uid);
    if (!url) throw new Error('Set this server’s public address (NEXA_PUBLIC_URL) before sending marketing email, so each one can carry an unsubscribe link.');
    const foot = 'You get this because you have an Astute Nexa account. To stop news and offers, unsubscribe here: ';
    return {
      ...msg,
      headers: { ...(msg.headers || {}), 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      ...(msg.html !== undefined ? { html: `${msg.html}<hr><p style="font-size:12px;color:#666">${esc(foot)}<a href="${esc(url)}">${esc(url)}</a></p>` } : {}),
      ...(msg.text !== undefined ? { text: `${msg.text}\n\n--\n${foot}${url}\n` } : {}),
    };
  }

  // ---------- the unsubscribe link: a page with one button, and the one-click POST mail apps send ----------
  // GET only shows the page, because mail scanners open links; the POST unsubscribes. No sign-in, and no
  // request header, since mail apps can't add one: the private token in the link is the proof.
  function page(res, status, title, body) {
    res.status(status).type('html').set('Cache-Control', 'no-store').send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Astute Nexa</title>
<link rel="stylesheet" href="${esc(linkBase)}/css/nexa.css"></head><body><div class="auth"><div class="auth-card">
<h2>${esc(title)}</h2>${body}</div></div></body></html>`);
  }
  const byToken = (t) => (/^[A-Za-z0-9_-]{20,64}$/.test(String(t || '')) ? one('SELECT id, email, status, marketing_opt_out FROM users WHERE marketing_token = ?', String(t)) : null);
  const gone = (res) => page(res, 404, 'This link isn’t valid any more', '<p class="muted">You can choose about news and offers in your Astute Nexa profile.</p>');
  const done = (res, u) => page(res, 200, 'You’re unsubscribed', `<p>${esc(masked(u.email))} won’t get news and offers from Astute Nexa.</p>
<p class="muted">You’ll still get emails about your account and the service. You can change this in your profile.</p>`);

  function routes(app) {
    app.get('/unsubscribe/:token', (req, res) => {
      const u = byToken(req.params.token);
      if (!u || u.status !== 'active') return gone(res);
      if (u.marketing_opt_out) return done(res, u);
      page(res, 200, 'Unsubscribe from news and offers?', `<p>Stop news and offers from Astute Nexa to ${esc(masked(u.email))}.</p>
<p class="muted">You’ll still get emails about your account and the service.</p>
<form method="post" action="${esc(linkBase)}/unsubscribe/${esc(req.params.token)}"><button class="btn primary big" type="submit">Unsubscribe</button></form>`);
    });
    app.post('/unsubscribe/:token', (req, res) => {
      const u = byToken(req.params.token);
      if (!u || u.status !== 'active') return gone(res);
      if (!u.marketing_opt_out) setOptOut(u.id, true, 'link', { user: { id: u.id }, ip: req.ip || null });
      done(res, u);
    });
  }

  // ---------- each person's own choice, in their profile ----------
  function apiRoutes(app, { auth, HttpError }) {
    app.get('/api/me/marketing', auth.requireUser, (req, res) => res.json(status(req.user.id)));
    app.put('/api/me/marketing', auth.requireUser, (req, res) => {
      const v = (req.body || {}).optOut;
      if (typeof v !== 'boolean') throw new HttpError(400, 'Say whether you want news and offers.');
      res.json(setOptOut(req.user.id, v, 'profile', req));
    });
  }

  return { status, setOptOut, unsubscribeUrl, recipients, withUnsubscribe, routes, apiRoutes };
}

/**
 * Every workspace owner on a cloud host, for news about the service: one row per owner with their workspace, name,
 * email, whether they opted out of marketing, and when they chose. Reads each workspace's file without changing it,
 * so it also covers workspaces nobody opened since this was added (they count as not opted out, never asked).
 */
function workspaceContacts(wsRoot, { marketingOnly = false, roles = ['owner'] } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  const rs = roles.filter((r) => ['owner', 'admin', 'member', 'guest'].includes(r));
  const out = [];
  let names = [];
  try { names = fs.readdirSync(wsRoot).sort(); } catch { return out; }
  for (const name of names) {
    const file = path.join(wsRoot, name, 'nexa.db');
    if (!rs.length || !fs.existsSync(file)) continue;
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
      const has = cols.includes('marketing_opt_out');
      const ws = (db.prepare("SELECT v FROM meta WHERE k = 'workspace'").get() || {}).v || name;
      const rows = db.prepare(`SELECT name, email, role, created_at${has ? ', marketing_opt_out, marketing_changed_at' : ''} FROM users
        WHERE status = 'active' AND email NOT LIKE ? AND role IN (${rs.map(() => '?').join(',')}) ORDER BY created_at`).all(REMOVED, ...rs);
      for (const r of rows) {
        const optedOut = !!(has && r.marketing_opt_out);
        if (marketingOnly && optedOut) continue;
        out.push({ workspace: name, workspaceName: ws, name: r.name, email: r.email, role: r.role, createdAt: r.created_at,
          marketingOptOut: optedOut, marketingChangedAt: (has && r.marketing_changed_at) || null });
      }
    } catch { /* a workspace file that can't be read is left out, not the whole list */ } finally { try { db && db.close(); } catch { /* closed */ } }
  }
  return out;
}

/** The same list as CSV, for a spreadsheet or a mailing tool. */
function contactsCsv(rows) {
  const cell = (v) => { const s = String(v ?? ''); const t = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
  const lines = [['workspace', 'workspace_name', 'name', 'email', 'role', 'joined', 'marketing', 'marketing_chosen'].join(',')];
  for (const r of rows) lines.push([r.workspace, r.workspaceName, r.name, r.email, r.role, day(r.createdAt), r.marketingOptOut ? 'opted out' : 'yes', day(r.marketingChangedAt)].map(cell).join(','));
  return lines.join('\n') + '\n';
}

module.exports = { createMarketing, workspaceContacts, contactsCsv };
