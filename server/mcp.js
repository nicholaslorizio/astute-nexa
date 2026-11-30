'use strict';
// AI assistants in Nexa, through MCP (the Model Context Protocol): Claude, ChatGPT and any other MCP client.
//
// Each workspace serves an MCP server at <workspace address>/mcp. People connect their own assistant to it:
//  - claude.ai and Claude Desktop: Settings > Connectors > Add custom connector, paste the address, then
//    sign in to Nexa and click Allow. That uses OAuth (the routes under /oauth and /.well-known below).
//  - ChatGPT: Settings > Apps & Connectors > Create (developer mode), paste the same address, choose OAuth,
//    then sign in and click Allow. Same OAuth routes: dynamic client registration, PKCE (S256), the RFC 8707
//    resource parameter, and the RFC 9207 iss parameter on every authorization response.
//  - Claude Code and other MCP clients: a personal key from Nexa, sent as "Authorization: Bearer <key>".
// The assistant acts as the person who connected it, with their role and file access, and never more:
//  - It reads what they can open, makes new files, saves mail drafts, comments, and reads chat and calendar.
//  - It never changes an existing document, sheet or deck by itself. It suggests the change, and a person
//    who can edit the file sees it, with what changes, and accepts or rejects it.
//  - It can't send mail, post in chat, delete, or change sharing.
// Owners turn it on or off for the whole workspace, and pick which roles may use it, in the admin console.
// Nexa pays nothing for AI here: people bring their own assistant.
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const express = require('express');
const A = require('./auth');
const NexaFormula = require('../shared/formula.js');
const NexaEmoji = require('../shared/emoji.js');
const PKG = require('../package.json');
const { parsePhoto, sendPhoto } = require('./photos');

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const ACCESS_TTL = 3600 * 1000;
const REFRESH_TTL = 90 * 86400 * 1000;
const CODE_TTL = 5 * 60 * 1000;
const MAX_TEXT = 120000;
// Browser-based assistants that may call /mcp from their own pages: claude.ai and ChatGPT
const ASSISTANT_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*(claude\.ai|chatgpt\.com|openai\.com)$/;

const sha = A.sha256;
/** What to call an assistant in comments, suggestions and lists, from its connection or key name. */
function assistantLabel(name) {
  const n = String(name || '');
  if (/chat\s*gpt|openai/i.test(n)) return 'ChatGPT';
  if (/claude/i.test(n)) return 'Claude';
  return 'AI assistant';
}
const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clip = (s, n = MAX_TEXT) => (String(s).length > n ? String(s).slice(0, n) + `\n…(cut at ${n} characters)` : String(s));

// ---------- text helpers ----------
function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<li[^>]*>/gi, '\n- ').replace(/<h([1-6])[^>]*>/gi, (m, n) => '\n\n' + '#'.repeat(+n) + ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/li>/gi, '').replace(/<\/(p|div|h[1-6]|tr|blockquote|pre|ul|ol|table)>/gi, '\n').replace(/<t[dh][^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function inlineMd(s) {
  // :shortcodes: become emoji, except inside `code`
  return esc(s).split(/(`[^`]+`)/).map((p, i) => (i % 2 ? p : NexaEmoji.shortcodes(p))).join('')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
}
/** Plain text or Markdown to the HTML Write uses. HTML passes through (it's cleaned when saved). */
function toDocHtml(text) {
  const s = String(text ?? '');
  if (/^\s*</.test(s)) return s;
  const out = []; let list = null; let para = []; let code = null;
  const flush = () => { if (para.length) { out.push(`<p>${para.map(inlineMd).join('<br>')}</p>`); para = []; } if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of s.split(/\r?\n/)) {
    if (code !== null) { if (/^```/.test(line)) { out.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; } else code.push(line); continue; }
    if (/^```/.test(line)) { flush(); code = []; continue; }
    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flush(); out.push(`<h${m[1].length}>${inlineMd(m[2])}</h${m[1].length}>`); continue; }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/)) || (m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      const kind = /^\s*\d/.test(line) ? 'ol' : 'ul';
      if (para.length) { out.push(`<p>${para.map(inlineMd).join('<br>')}</p>`); para = []; }
      if (list !== kind) { if (list) out.push(`</${list}>`); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inlineMd(m[1])}</li>`); continue;
    }
    if ((m = line.match(/^>\s?(.*)$/))) { flush(); out.push(`<blockquote>${inlineMd(m[1])}</blockquote>`); continue; }
    if (!line.trim()) { flush(); continue; }
    if (list) { out.push(`</${list}>`); list = null; }
    para.push(line);
  }
  if (code !== null) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
  flush();
  return out.join('') || '<p></p>';
}

function sheetText(content) {
  const wb = new NexaFormula.Workbook({ sheets: (content && content.sheets) || [] });
  const parts = [];
  (content.sheets || []).forEach((s, si) => {
    const cells = Object.keys(s.cells || {}).map((a) => ({ a, p: NexaFormula.parseAddr(a) })).filter((x) => x.p)
      .sort((x, y) => x.p.row - y.p.row || x.p.col - y.p.col);
    const lines = cells.slice(0, 5000).map(({ a }) => {
      const raw = s.cells[a];
      const shown = wb.getDisplay(si, a);
      return typeof raw === 'string' && raw.startsWith('=') ? `${a}: ${raw}  → ${shown}` : `${a}: ${raw}`;
    });
    parts.push(`## Sheet "${s.name}" (${cells.length} filled cells)\n${lines.join('\n')}${cells.length > 5000 ? '\n…(more cells not shown)' : ''}`);
  });
  return parts.join('\n\n');
}
function deckText(content) {
  return (content.slides || []).map((s, i) => {
    const els = (s.elements || []).map((e) => `  [${e.id}] ${e.type}${e.text !== undefined ? ': ' + String(e.text).replace(/\n/g, ' / ') : ''}`);
    return `## Slide ${i + 1}\n${els.join('\n')}${s.notes ? `\n  notes: ${s.notes}` : ''}`;
  }).join('\n\n');
}
function newSlide(i, { title, body, notes }) {
  const els = [];
  if (title) els.push({ id: 'c' + rand(4), type: 'text', x: 70, y: 50, w: 820, h: 80, text: String(title), style: { size: 40, bold: true } });
  if (body) els.push({ id: 'c' + rand(4), type: 'text', x: 70, y: 150, w: 820, h: 340, text: Array.isArray(body) ? body.map((b) => '• ' + b).join('\n') : String(body), style: { size: 24 } });
  return { id: 's' + rand(5), elements: els, ...(notes ? { notes: String(notes) } : {}) };
}

// ---------- suggested edits: apply a list of operations to a file's content ----------
const CELL = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
function applyOps(kind, content, ops) {
  if (!Array.isArray(ops) || !ops.length) throw new Error('Give at least one change.');
  if (ops.length > 200) throw new Error('Give at most 200 changes at a time.');
  const c = JSON.parse(JSON.stringify(content || {}));
  const preview = [];
  if (kind === 'doc') {
    let html = String(c.html || '');
    for (const op of ops) {
      if (op.op === 'replace' || op.op === 'insert_after') {
        const find = String(op.find || '');
        if (!find) throw new Error(`"${op.op}" needs "find".`);
        const n = html.split(find).length - 1;
        if (n === 0) throw new Error(`Could not find this in the document: ${find.slice(0, 80)}`);
        if (n > 1) throw new Error(`This appears ${n} times, so add more of the text around it: ${find.slice(0, 80)}`);
        const text = /</.test(String(op.text ?? op.html ?? '')) ? String(op.text ?? op.html) : esc(op.text ?? op.html ?? '');
        html = op.op === 'replace' ? html.replace(find, () => text) : html.replace(find, () => find + text);
        preview.push({ what: op.op === 'replace' ? 'Replace' : 'Add after', before: htmlToText(find), after: htmlToText(op.op === 'replace' ? text : find + text) });
      } else if (op.op === 'append') {
        const add = toDocHtml(op.text ?? op.html ?? '');
        html += add; preview.push({ what: 'Add at the end', before: '', after: htmlToText(add) });
      } else if (op.op === 'rewrite') {
        const all = toDocHtml(op.text ?? op.html ?? '');
        preview.push({ what: 'Rewrite the whole document', before: htmlToText(html).slice(0, 400), after: htmlToText(all).slice(0, 400) });
        html = all;
      } else throw new Error(`Documents take "replace", "insert_after", "append" or "rewrite", not "${op.op}".`);
    }
    c.html = html;
  } else if (kind === 'sheet') {
    c.sheets = Array.isArray(c.sheets) && c.sheets.length ? c.sheets : [{ name: 'Sheet1', cells: {} }];
    for (const op of ops) {
      const s = op.sheet ? c.sheets.find((x) => x.name.toLowerCase() === String(op.sheet).toLowerCase()) : c.sheets[0];
      if (!s) {
        if (op.op === 'add_sheet') { c.sheets.push({ name: String(op.sheet).slice(0, 60), cells: {} }); preview.push({ what: 'Add sheet', before: '', after: String(op.sheet) }); continue; }
        throw new Error(`There's no sheet named "${op.sheet}".`);
      }
      s.cells = s.cells || {};
      if (op.op === 'add_sheet') continue;
      const cell = String(op.cell || '').toUpperCase();
      if (!CELL.test(cell)) throw new Error(`"${op.cell}" isn't a cell address like B7.`);
      const before = s.cells[cell] ?? '';
      if (op.op === 'set') { const v = String(op.value ?? ''); if (v === '') delete s.cells[cell]; else s.cells[cell] = v; preview.push({ what: `${s.name}!${cell}`, before: String(before), after: v }); }
      else if (op.op === 'clear') { delete s.cells[cell]; preview.push({ what: `${s.name}!${cell}`, before: String(before), after: '' }); }
      else throw new Error(`Sheets take "set", "clear" or "add_sheet", not "${op.op}".`);
    }
  } else if (kind === 'deck') {
    c.slides = Array.isArray(c.slides) ? c.slides : [];
    const slideAt = (n) => { const s = c.slides[(+n || 0) - 1]; if (!s) throw new Error(`There's no slide ${n}.`); return s; };
    // apply from the end so slide numbers in later operations still mean the slides Claude read
    for (const op of ops) {
      if (op.op === 'set_text') {
        const s = slideAt(op.slide);
        const e = (s.elements || []).find((x) => x.id === op.element_id);
        if (!e || e.type !== 'text') throw new Error(`Slide ${op.slide} has no text box "${op.element_id}".`);
        preview.push({ what: `Slide ${op.slide} text`, before: String(e.text || ''), after: String(op.text ?? '') });
        e.text = String(op.text ?? '');
      } else if (op.op === 'set_notes') {
        const s = slideAt(op.slide);
        preview.push({ what: `Slide ${op.slide} notes`, before: String(s.notes || ''), after: String(op.notes ?? '') });
        s.notes = String(op.notes ?? '');
      } else if (op.op === 'add_slide') {
        const after = op.after === undefined ? c.slides.length : Math.max(0, Math.min(c.slides.length, +op.after || 0));
        c.slides.splice(after, 0, newSlide(after, op));
        preview.push({ what: `New slide after slide ${after}`, before: '', after: [op.title, Array.isArray(op.body) ? op.body.join(' / ') : op.body].filter(Boolean).join(': ') });
      } else if (op.op === 'delete_slide') {
        const s = slideAt(op.slide);
        preview.push({ what: `Remove slide ${op.slide}`, before: (s.elements || []).map((e) => e.text || '').filter(Boolean).join(' / '), after: '' });
        c.slides.splice(+op.slide - 1, 1);
      } else throw new Error(`Decks take "set_text", "set_notes", "add_slide" or "delete_slide", not "${op.op}".`);
    }
  } else throw new Error('Only documents, sheets and decks take suggested edits.');
  return { content: c, preview };
}

// ---------- running a request through the app as a person ----------
// Tools call Nexa's own routes, so every permission check, limit and log entry is the same as in the app.
function makeInject(app) {
  return function inject(userId, method, url, body) {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      const req = new http.IncomingMessage(socket);
      req.method = method; req.url = url; req.httpVersion = '1.1';
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      req.headers = { host: 'nexa.internal', 'x-nexa-csrf': '1', 'user-agent': 'AI assistant (MCP)', ...(data ? { 'content-type': 'application/json', 'content-length': String(data.length) } : {}) };
      req.nexaAs = userId;
      if (data) req.push(data);
      req.push(null);
      const res = new http.ServerResponse(req);
      const chunks = [];
      res.write = (c, enc, cb) => { if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, typeof enc === 'string' ? enc : 'utf8')); if (typeof cb === 'function') cb(); return true; };
      res.end = (c, enc, cb) => {
        if (typeof c === 'function') { cb = c; c = null; }
        if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, typeof enc === 'string' ? enc : 'utf8'));
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
        res.finished = true;
        resolve({ status: res.statusCode, body: json, text });
        if (typeof cb === 'function') cb();
        return res;
      };
      try { app(req, res); } catch (e) { reject(e); }
    });
  };
}

function attachMcp({ store, auth, audit: logIt, HttpError, app, plan, filePerm, huddle, linkBase = '', workspaceName, getMeta, setMeta, callNotes = null, seatPrice = () => null, proposals = null, guard = null, extra = null }) {
  // what an agent does is logged as the agent, on behalf of its person
  const audit = (req, action, target, detail) => logIt(req, action, target, req && req.user && req.user.agent ? { ...(detail || {}), agent: req.user.agent.id, agent_name: req.user.agent.name } : detail);
  const { one, all, run, tx, db } = store;
  const PERM_RANK = { none: 0, view: 1, edit: 2, owner: 3 };
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('key','oauth')),
      name TEXT NOT NULL,
      client_id TEXT,
      token_hash TEXT NOT NULL UNIQUE,
      refresh_hash TEXT UNIQUE,
      expires_at INTEGER,
      refresh_expires_at INTEGER,
      created_at INTEGER NOT NULL,
      last_used INTEGER
    );
    CREATE INDEX IF NOT EXISTS ai_tokens_user ON ai_tokens(user_id);
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      redirect_uris TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_codes (
      code_hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      redirect_uri TEXT NOT NULL,
      challenge TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS file_suggestions (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      via TEXT NOT NULL DEFAULT 'claude',
      summary TEXT NOT NULL,
      ops TEXT NOT NULL,
      preview TEXT NOT NULL,
      base_version INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected')),
      decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      decided_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS file_suggestions_file ON file_suggestions(file_id, status);
    CREATE TABLE IF NOT EXISTS file_comments (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      via TEXT,
      quote TEXT,
      body TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS file_comments_file ON file_comments(file_id);`);

  // ---------- AI agent accounts (the agents table is in server/db.js) ----------
  // Each connection works as its own agent account, linked to the person who connected it. Older workspaces get
  // the columns here, and their connections become agents: one per app a person allowed, one per key.
  const cols = (t) => all(`PRAGMA table_info(${t})`).map((c) => c.name);
  if (!cols('ai_tokens').includes('agent_id')) db.exec('ALTER TABLE ai_tokens ADD COLUMN agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE; CREATE INDEX IF NOT EXISTS ai_tokens_agent ON ai_tokens(agent_id)');
  for (const t of ['file_suggestions', 'file_comments', 'files', 'mail_messages']) if (!cols(t).includes('agent_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL`);
  const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'someone';
  const agentApp = (name) => { const l = assistantLabel(name); return l === 'AI assistant' ? String(name || 'AI assistant').replace(/[<>]/g, '').slice(0, 40) : l; };
  const agentName = (app, person) => `${app} for ${firstName(person)}`.slice(0, 80);
  function newAgent(user, kind, appName) {
    // a key keeps the name its person gave it; an app that signed in is named by what it is (ChatGPT, Claude)
    const app = kind === 'key' ? String(appName || 'MCP app').replace(/[<>]/g, '').slice(0, 40) : agentApp(appName);
    const id = A.id('ag');
    run('INSERT INTO agents (id, user_id, kind, app, name, created_at) VALUES (?,?,?,?,?,?)', id, user.id, kind, app, agentName(app, user.name), Date.now());
    return one('SELECT * FROM agents WHERE id = ?', id);
  }
  tx(() => {
    const loose = all('SELECT t.id, t.user_id, t.kind, t.name, t.created_at, t.last_used, u.name AS uname FROM ai_tokens t JOIN users u ON u.id = t.user_id WHERE t.agent_id IS NULL ORDER BY t.created_at');
    const made = new Map();
    for (const t of loose) {
      const k = t.kind === 'key' ? 'key:' + t.id : `oauth:${t.user_id}:${t.name}`;
      let ag = made.get(k);
      if (!ag) { ag = newAgent({ id: t.user_id, name: t.uname }, t.kind, t.name); made.set(k, ag); run('UPDATE agents SET created_at = ? WHERE id = ?', t.created_at, ag.id); }
      run('UPDATE ai_tokens SET agent_id = ? WHERE id = ?', ag.id, t.id);
      if (t.last_used) run('UPDATE agents SET last_used = MAX(COALESCE(last_used, 0), ?) WHERE id = ?', t.last_used, ag.id);
    }
  });

  const inject = makeInject(app);
  const bad = (m) => new HttpError(400, m);
  const turnedOn = () => getMeta('claude_mcp') !== 'off';
  const mayUse = (user) => !!user && turnedOn() && plan.allows('claude', user);
  const base = (req) => `${req.protocol}://${req.get('host')}${linkBase}`;
  const mcpLimit = A.rateLimiter(240, 60 * 1000);
  const oauthLimit = A.rateLimiter(60, 15 * 60 * 1000);

  // ---------- tokens ----------
  function issue(user, { kind, name, clientId, agentId }) {
    const access = (kind === 'key' ? 'nxk_' : 'nxa_') + rand();
    const refresh = kind === 'oauth' ? 'nxr_' + rand() : null;
    const now = Date.now();
    run(`INSERT INTO ai_tokens (id, user_id, kind, name, client_id, token_hash, refresh_hash, expires_at, refresh_expires_at, created_at, agent_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, A.id('ak'), user.id, kind, String(name).slice(0, 80), clientId || null, sha(access), refresh ? sha(refresh) : null,
      kind === 'oauth' ? now + ACCESS_TTL : null, refresh ? now + REFRESH_TTL : null, now, agentId);
    return { access, refresh };
  }
  // The agent a person's "Allow" connection works as: the same one each time they connect the same app, while it exists.
  const oauthAgent = (user, appName) => one("SELECT * FROM agents WHERE user_id = ? AND kind = 'oauth' AND app = ? ORDER BY created_at LIMIT 1", user.id, agentApp(appName)) || newAgent(user, 'oauth', appName);
  function userFromBearer(req) {
    const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
    if (!m) return null;
    // the agent works only while it and its person are both on, and only with the person's own access
    const row = one(`SELECT t.id AS tid, t.expires_at, t.last_used, g.id AS gid, g.name AS gname, g.status AS gstatus, u.id, u.email, u.name, u.role, u.status, u.title
      FROM ai_tokens t JOIN users u ON u.id = t.user_id JOIN agents g ON g.id = t.agent_id AND g.user_id = u.id WHERE t.token_hash = ?`, sha(m[1]));
    if (!row || row.status !== 'active' || row.gstatus !== 'active' || (row.expires_at && row.expires_at < Date.now())) return null;
    if (!row.last_used || Date.now() - row.last_used > 60000) { run('UPDATE ai_tokens SET last_used = ? WHERE id = ?', Date.now(), row.tid); run('UPDATE agents SET last_used = ? WHERE id = ?', Date.now(), row.gid); }
    return { id: row.id, email: row.email, name: row.name, role: row.role, title: row.title, via: row.gname, agent: { id: row.gid, name: row.gname } };
  }
  const challenge = (req, res, status, error) => {
    res.set('WWW-Authenticate', `Bearer resource_metadata="${base(req)}/.well-known/oauth-protected-resource"${error ? `, error="${error}"` : ''}`);
    return res.status(status).json({ error: status === 401 ? 'Connect your AI assistant to Nexa first: sign in and click Allow, or use a key from Nexa.' : error });
  };

  // ---------- OAuth: so Claude, ChatGPT and other MCP clients can connect with a sign-in and an Allow button ----------
  const resourceMeta = (req, res) => res.json({ resource: base(req) + '/mcp', authorization_servers: [base(req)], bearer_methods_supported: ['header'], scopes_supported: ['nexa'], resource_name: `Astute Nexa: ${workspaceName()}` });
  const serverMeta = (req, res) => {
    const b = base(req);
    res.json({ issuer: b, authorization_endpoint: b + '/oauth/authorize', token_endpoint: b + '/oauth/token', registration_endpoint: b + '/oauth/register',
      revocation_endpoint: b + '/oauth/revoke', response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['nexa'],
      // every authorization response carries iss (RFC 9207), so ChatGPT can use its stable redirect address
      authorization_response_iss_parameter_supported: true });
  };
  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], resourceMeta);
  app.get(['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'], serverMeta);

  const okRedirect = (u) => {
    try {
      const x = new URL(u);
      if (x.hash) return false;
      if (x.protocol === 'https:') return true;
      return x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
    } catch { return false; }
  };
  // RFC 8707: Claude and ChatGPT name the MCP server they want a token for. It must be this workspace's.
  // Scheme is ignored, since a proxy in front may make Nexa see http for an https address.
  const okResource = (req, r) => {
    if (r === undefined || r === null || r === '') return true;
    try {
      const want = new URL(base(req)), got = new URL(String(r));
      const path = (x) => x.replace(/\/+$/, '');
      return got.host.toLowerCase() === want.host.toLowerCase() && !got.hash
        && [path(want.pathname), path(want.pathname) + '/mcp'].includes(path(got.pathname));
    } catch { return false; }
  };
  app.post('/oauth/register', express.json({ limit: '32kb' }), (req, res) => {
    if (!oauthLimit('reg:' + req.ip)) return res.status(429).json({ error: 'slow_down' });
    const b = req.body || {};
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String).slice(0, 10) : [];
    if (!uris.length || !uris.every(okRedirect)) return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'Redirect addresses must be https (or http on this computer).' });
    // keep the table small: drop clients that never connected anyone after a day
    run('DELETE FROM oauth_clients WHERE created_at < ? AND client_id NOT IN (SELECT client_id FROM ai_tokens WHERE client_id IS NOT NULL)', Date.now() - 86400000);
    if (one('SELECT COUNT(*) AS n FROM oauth_clients').n > 2000) return res.status(429).json({ error: 'too_many_clients' });
    const id = 'nxc_' + rand(18);
    const name = String(b.client_name || 'AI assistant').replace(/[<>]/g, '').slice(0, 80) || 'AI assistant';
    run('INSERT INTO oauth_clients (client_id, name, redirect_uris, created_at) VALUES (?,?,?,?)', id, name, JSON.stringify(uris), Date.now());
    res.status(201).json({ client_id: id, client_name: name, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_id_issued_at: Math.floor(Date.now() / 1000) });
  });

  const pageCsp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'";
  function page(res, title, inner, status = 200) {
    res.status(status).set('Content-Security-Policy', pageCsp).set('Cache-Control', 'no-store').type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Astute Nexa</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#F6F7FB;color:#141A33;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
@media(prefers-color-scheme:dark){body{background:#0B1020;color:#E7EAF6}.card{background:#141A33!important;border-color:#232B4D!important}.muted{color:#9AA3C7!important}}
.card{max-width:480px;width:100%;background:#fff;border:1px solid #DCE0EC;border-radius:16px;padding:28px;box-sizing:border-box}h1{font-size:22px;margin:0 0 6px}.muted{color:#4A5274;font-size:14px}
ul{padding-left:20px;font-size:14px}li{margin:4px 0}.row{display:flex;gap:10px;margin-top:20px;flex-wrap:wrap}button,a.btn{font:inherit;border-radius:10px;padding:10px 18px;border:1px solid #C9CEDE;background:transparent;color:inherit;cursor:pointer;text-decoration:none}
button.primary,a.primary{background:#6D4BFF;border-color:#6D4BFF;color:#fff}.logo{width:44px;height:44px;border-radius:12px;background:linear-gradient(135deg,#6D4BFF,#22C7E8);display:grid;place-items:center;color:#fff;font-weight:700;margin-bottom:14px}</style></head>
<body><main class="card"><div class="logo">N</div>${inner}</main></body></html>`);
  }
  const consentNonces = new Map(); // nonce -> { user, params, exp }

  function authorizeParams(q, req) {
    const p = {
      response_type: String(q.response_type || ''), client_id: String(q.client_id || ''), redirect_uri: String(q.redirect_uri || ''),
      code_challenge: String(q.code_challenge || ''), code_challenge_method: String(q.code_challenge_method || ''), state: q.state === undefined ? null : String(q.state),
      iss: base(req), resource: q.resource === undefined ? null : String(q.resource),
    };
    const client = one('SELECT * FROM oauth_clients WHERE client_id = ?', p.client_id);
    if (!client) return { err: 'Your AI assistant needs to start connecting again: this sign-in link is unknown or old.' };
    if (!JSON.parse(client.redirect_uris).includes(p.redirect_uri)) return { err: 'This sign-in link points somewhere Nexa does not know, so it was stopped.' };
    if (p.response_type !== 'code' || p.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) return { err: 'This sign-in link is missing parts Nexa needs.', client, p, back: true };
    if (!okResource(req, p.resource)) return { err: 'This sign-in link is for another server.', client, p, back: 'invalid_target' };
    return { client, p };
  }
  const backWith = (p, params) => {
    const u = new URL(p.redirect_uri);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (p.state !== null) u.searchParams.set('state', p.state);
    u.searchParams.set('iss', p.iss); // RFC 9207, on every answer, errors included
    return u.toString();
  };

  app.get('/oauth/authorize', (req, res) => {
    const { err, client, p, back } = authorizeParams(req.query, req);
    if (err && back) return res.redirect(backWith(p, { error: back === true ? 'invalid_request' : back }));
    if (err) return page(res, 'Connect an AI assistant', `<h1>Something's off</h1><p class="muted">${esc(err)}</p>`, 400);
    const user = req.user;
    if (!user) {
      // Sign in with the normal page, then come back here.
      const next = `${linkBase}${req.originalUrl}`;
      return page(res, 'Sign in first', `<h1>Sign in to ${esc(workspaceName())}</h1><p class="muted">To connect ${esc(client.name)}, sign in to Nexa first. You'll come straight back here.</p>
<div class="row"><a class="btn primary" id="go" href="${esc(linkBase)}/#/login">Sign in</a></div>
<script>try{sessionStorage.setItem('nexa_next',${JSON.stringify(next).replace(/</g, '\\u003c')})}catch(e){}</script>`);
    }
    if (!mayUse(user)) return page(res, 'Connect an AI assistant', `<h1>AI assistants are turned off here</h1><p class="muted">${turnedOn() ? 'Your role in this workspace is not allowed to connect an AI assistant.' : 'An owner of this workspace has turned off AI assistant connections.'} Ask an owner to change it in the admin console.</p>
<div class="row"><a class="btn" href="${esc(backWith(p, { error: 'access_denied' }))}">Back to ${esc(client.name)}</a></div>`, 403);
    const nonce = rand(18);
    consentNonces.set(nonce, { uid: user.id, p, exp: Date.now() + 10 * 60000 });
    for (const [k, v] of consentNonces) if (v.exp < Date.now()) consentNonces.delete(k);
    page(res, 'Connect an AI assistant', `<h1>Let ${esc(client.name)} work in ${esc(workspaceName())}?</h1>
<p class="muted">It acts as you, ${esc(user.name)} (${esc(user.email)}), and only sees what you can see.</p>
<ul><li>Read your files, mail, calendar and chat channels</li><li>Make new documents, sheets and decks for you</li><li>Suggest changes to existing files. A person who can edit the file accepts or rejects each one</li><li>Add comments and save mail drafts</li></ul>
<p class="muted">It can't send mail, post in chat, delete anything or change sharing. Disconnect it any time from <b>Connect an AI assistant</b> in your account menu.</p>
<form method="post" action="${esc(linkBase)}/oauth/authorize"><input type="hidden" name="nonce" value="${nonce}">
<div class="row"><button class="primary" name="decision" value="allow">Allow</button><button name="decision" value="deny">Cancel</button></div></form>`);
  });
  app.post('/oauth/authorize', express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
    const n = consentNonces.get(String((req.body || {}).nonce || ''));
    consentNonces.delete(String((req.body || {}).nonce || ''));
    if (!n || n.exp < Date.now() || !req.user || req.user.id !== n.uid) return page(res, 'Connect an AI assistant', '<h1>That took too long</h1><p class="muted">Start connecting again from your AI assistant.</p>', 400);
    const { p } = n;
    if (req.body.decision !== 'allow') return res.redirect(backWith(p, { error: 'access_denied' }));
    if (!mayUse(req.user)) return res.redirect(backWith(p, { error: 'access_denied' }));
    const code = 'nxo_' + rand();
    run('INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, challenge, expires_at) VALUES (?,?,?,?,?,?)', sha(code), p.client_id, req.user.id, p.redirect_uri, p.code_challenge, Date.now() + CODE_TTL);
    audit(req, 'claude.connected', null, { client: (one('SELECT name FROM oauth_clients WHERE client_id = ?', p.client_id) || {}).name });
    res.redirect(backWith(p, { code }));
  });

  app.post('/oauth/token', express.urlencoded({ extended: false, limit: '16kb' }), express.json({ limit: '16kb' }), (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!oauthLimit('tok:' + req.ip)) return res.status(429).json({ error: 'slow_down' });
    const b = req.body || {};
    const fail = (error, d) => res.status(400).json({ error, error_description: d });
    if (!okResource(req, b.resource)) return fail('invalid_target', 'This token is for another server.');
    if (b.grant_type === 'authorization_code') {
      const row = one('SELECT * FROM oauth_codes WHERE code_hash = ?', sha(String(b.code || '')));
      if (row) run('DELETE FROM oauth_codes WHERE code_hash = ?', row.code_hash); // one use only
      if (!row || row.expires_at < Date.now()) return fail('invalid_grant', 'The code is old or was used already.');
      if (String(b.client_id || row.client_id) !== row.client_id || String(b.redirect_uri || '') !== row.redirect_uri) return fail('invalid_grant', 'The code was made for another app.');
      const verifier = String(b.code_verifier || '');
      if (crypto.createHash('sha256').update(verifier).digest('base64url') !== row.challenge) return fail('invalid_grant', 'The code verifier does not match.');
      const user = auth.userById(row.user_id);
      if (!mayUse(user)) return fail('invalid_grant', 'AI assistants are not allowed for this person any more.');
      const client = one('SELECT name FROM oauth_clients WHERE client_id = ?', row.client_id);
      const appName = (client && client.name) || 'AI assistant';
      const ag = oauthAgent(user, appName);
      if (ag.status !== 'active') return fail('invalid_grant', `${ag.name} is paused in Nexa. ${ag.paused_by && ag.paused_by !== user.id ? 'An admin' : 'You'} can turn it back on from the People page.`);
      const t = issue(user, { kind: 'oauth', name: appName, clientId: row.client_id, agentId: ag.id });
      return res.json({ access_token: t.access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: t.refresh, scope: 'nexa' });
    }
    if (b.grant_type === 'refresh_token') {
      const row = one('SELECT * FROM ai_tokens WHERE refresh_hash = ?', sha(String(b.refresh_token || '')));
      if (!row || row.refresh_expires_at < Date.now()) return fail('invalid_grant', 'Connect your AI assistant again.');
      const ag = row.agent_id && one('SELECT * FROM agents WHERE id = ?', row.agent_id);
      // a paused agent keeps its sign-in, so it works again as soon as it is turned back on
      if (ag && ag.status !== 'active') return fail('invalid_grant', `${ag.name} is paused in Nexa.`);
      const user = auth.userById(row.user_id);
      run('DELETE FROM ai_tokens WHERE id = ?', row.id); // each refresh token works once
      if (!ag) return fail('invalid_grant', 'Connect your AI assistant again.');
      if (!mayUse(user)) return fail('invalid_grant', 'AI assistants are not allowed for this person any more.');
      const t = issue(user, { kind: 'oauth', name: row.name, clientId: row.client_id, agentId: ag.id });
      return res.json({ access_token: t.access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: t.refresh, scope: 'nexa' });
    }
    return fail('unsupported_grant_type');
  });
  app.post('/oauth/revoke', express.urlencoded({ extended: false, limit: '8kb' }), express.json({ limit: '8kb' }), (req, res) => {
    const t = String((req.body || {}).token || '');
    if (t) run('DELETE FROM ai_tokens WHERE token_hash = ? OR refresh_hash = ?', sha(t), sha(t));
    res.json({});
  });

  // ---------- the person's own AI assistant connections (in the app) ----------
  // A connection is an agent account: its sign-ins or its key, under one name.
  const live = "(t.kind = 'key' OR t.expires_at IS NULL OR t.refresh_expires_at > ?)";
  // paused_by_guard: an add-on's guard stopped it (paused_reason says which); like an admin's pause, only an owner or admin turns it back on
  const agentOut = (g) => ({ id: g.id, kind: g.kind, app: g.app, name: g.name, status: g.status, paused_by_admin: !!(g.paused_by && g.paused_by !== g.user_id),
    paused_by_guard: g.status === 'paused' && !!g.paused_reason, guarded: !!(guard && guard.on()),
    photo_v: g.photo_v || null, user_id: g.user_id, user_name: g.user_name, created_at: g.created_at, last_used: g.last_used });
  const agentsOf = (where, ...args) => all(`SELECT g.id, g.user_id, g.kind, g.app, g.name, g.status, g.paused_by, g.paused_reason, g.photo_v, g.created_at, g.last_used, u.name AS user_name
    FROM agents g JOIN users u ON u.id = g.user_id WHERE ${where} ORDER BY u.name COLLATE NOCASE, g.created_at`, ...args).map(agentOut);
  app.get('/api/claude', auth.requireUser, (req, res) => {
    // on per-seat Pro, each agent is a seat, so the page says what one adds to the bill
    res.json({ on: turnedOn(), allowed: mayUse(req.user), url: base(req) + '/mcp', seat_price: seatPrice(), connections: agentsOf('g.user_id = ?', req.user.id) });
  });
  app.post('/api/claude/keys', auth.requireUser, (req, res) => {
    if (!mayUse(req.user)) throw new HttpError(403, turnedOn() ? 'Your role is not allowed to connect an AI assistant.' : 'AI assistant connections are turned off in this workspace.');
    if (one("SELECT COUNT(*) AS n FROM agents WHERE user_id = ? AND kind = 'key'", req.user.id).n >= 10) throw bad('You have 10 keys already. Remove one first.');
    const name = String((req.body || {}).name || 'MCP app').replace(/[<>]/g, '').trim().slice(0, 60) || 'MCP app';
    const ag = newAgent(req.user, 'key', name);
    const t = issue(req.user, { kind: 'key', name, agentId: ag.id });
    audit(req, 'agent.created', ag.id, { agent_name: ag.name, kind: 'key' });
    res.status(201).json({ key: t.access, name, agent: agentOut({ ...ag, user_name: req.user.name }), url: base(req) + '/mcp' });
  });

  // ---------- agents: listed on the People page, paused or removed by their person or an admin ----------
  const isAdmin = (u) => A.RANK[u.role] >= A.RANK.admin;
  const agentFor = (req) => {
    const g = one('SELECT * FROM agents WHERE id = ?', req.params.id)
      // a link from before agents were accounts named a token
      || one('SELECT g.* FROM agents g JOIN ai_tokens t ON t.agent_id = g.id WHERE t.id = ?', req.params.id);
    if (!g || (g.user_id !== req.user.id && !isAdmin(req.user))) throw new HttpError(404, 'That AI agent is gone.');
    return g;
  };
  app.get('/api/agents', auth.requireUser, (req, res) => {
    // everyone sees the workspace's agents, as they see its people; only admins see turned-off people's agents
    const rows = isAdmin(req.user) ? agentsOf('1 = 1') : agentsOf("u.status = 'active' AND (g.status = 'active' OR g.user_id = ?)", req.user.id);
    res.json({ agents: rows.map((g) => ({ ...g, can_manage: g.user_id === req.user.id || isAdmin(req.user) })) });
  });
  app.patch('/api/agents/:id', auth.requireUser, (req, res) => {
    const g = agentFor(req);
    const want = (req.body || {}).status;
    if (!['active', 'paused'].includes(want)) throw bad('Set status to active or paused.');
    // an agent an admin paused stays paused until an admin turns it back on
    if (want === 'active' && g.paused_by && g.paused_by !== g.user_id && !isAdmin(req.user)) throw new HttpError(403, 'An admin paused this agent. Ask an admin to turn it back on.');
    if (want === 'active' && g.status === 'paused' && g.paused_reason && !isAdmin(req.user)) throw new HttpError(403, 'A safety check paused this agent. Ask an owner or admin to look at the alert and turn it back on.');
    run('UPDATE agents SET status = ?, paused_by = ?, paused_reason = NULL WHERE id = ?', want, want === 'paused' ? req.user.id : null, g.id);
    audit(req, want === 'paused' ? 'agent.paused' : 'agent.resumed', g.id, { agent_name: g.name });
    res.json({ agent: agentsOf('g.id = ?', g.id)[0] });
  });
  app.delete('/api/agents/:id', auth.requireUser, (req, res) => {
    const g = agentFor(req);
    run('DELETE FROM agents WHERE id = ?', g.id); // its sign-ins and key go with it
    run('DELETE FROM ai_tokens WHERE agent_id = ?', g.id);
    audit(req, 'agent.removed', g.id, { agent_name: g.name });
    res.json({ ok: true });
  });
  app.put('/api/agents/:id/photo', auth.requireUser, (req, res) => {
    const g = agentFor(req);
    let p;
    try { p = parsePhoto((req.body || {}).photo); } catch (e) { throw bad(e.message); }
    run('UPDATE agents SET photo = ?, photo_v = ? WHERE id = ?', p.data, Date.now(), g.id);
    audit(req, 'agent.photo_set', g.id, { agent_name: g.name });
    res.json({ agent: agentsOf('g.id = ?', g.id)[0] });
  });
  app.delete('/api/agents/:id/photo', auth.requireUser, (req, res) => {
    const g = agentFor(req);
    run('UPDATE agents SET photo = NULL, photo_v = NULL WHERE id = ?', g.id);
    res.json({ agent: agentsOf('g.id = ?', g.id)[0] });
  });
  app.get('/api/photos/a/:id', auth.requireUser, (req, res) => sendPhoto(res, (r => r && { data: r.photo })(one('SELECT photo FROM agents WHERE id = ?', req.params.id))));
  // the old address for disconnecting, kept for open pages
  app.delete('/api/claude/connections/:id', auth.requireUser, (req, res) => {
    const g = one('SELECT * FROM agents WHERE id = ? AND user_id = ?', req.params.id, req.user.id)
      || one('SELECT g.* FROM agents g JOIN ai_tokens t ON t.agent_id = g.id WHERE t.id = ? AND g.user_id = ?', req.params.id, req.user.id);
    if (!g) throw new HttpError(404, 'That connection is gone.');
    run('DELETE FROM agents WHERE id = ?', g.id);
    run('DELETE FROM ai_tokens WHERE agent_id = ?', g.id);
    audit(req, 'agent.removed', g.id, { agent_name: g.name });
    res.json({ ok: true });
  });
  // owners: the workspace switch, and disconnecting everyone
  app.get('/api/admin/claude', auth.requireRole('admin'), (req, res) => {
    res.json({ on: turnedOn(), can_edit: req.user.role === 'owner', url: base(req) + '/mcp',
      people: one(`SELECT COUNT(DISTINCT t.user_id) AS n FROM ai_tokens t WHERE ${live}`, Date.now()).n,
      agents: one("SELECT COUNT(*) AS n FROM agents WHERE status = 'active'").n,
      suggestions_open: one("SELECT COUNT(*) AS n FROM file_suggestions WHERE status = 'open'").n,
      call_notes: callNotes ? callNotes.turnedOn() : null });
  });
  app.patch('/api/admin/claude', auth.requireRole('owner'), (req, res) => {
    const b = req.body || {};
    if (typeof b.on === 'boolean') { setMeta('claude_mcp', b.on ? 'on' : 'off'); audit(req, 'settings.claude', null, { on: b.on }); }
    if (b.disconnect_all === true) {
      const n = run('DELETE FROM agents').changes; run('DELETE FROM ai_tokens');
      audit(req, 'claude.disconnected_all', null, { agents: n });
      }
    res.json({ on: turnedOn() });
  });

  // ---------- suggestions and comments, in the editors ----------
  const fileFor = (req, min) => {
    const f = one('SELECT * FROM files WHERE id = ?', req.params.id);
    const perm = filePerm(req.user, f);
    if (!f || perm === 'none') throw new HttpError(404, 'File not found.');
    if (PERM_RANK[perm] < PERM_RANK[min]) throw new HttpError(403, 'You can view this file but not change it.');
    return { f, perm };
  };
  const suggestionOut = (s) => ({ id: s.id, summary: s.summary, via: s.via, by: s.by_name || null, agent: s.agent_id ? { id: s.agent_id, name: s.agent_name || s.via, photo_v: s.agent_photo_v || null } : null, created_at: s.created_at, base_version: s.base_version, status: s.status, changes: JSON.parse(s.preview) });
  app.get('/api/files/:id/review', auth.requireUser, (req, res) => {
    const { f, perm } = fileFor(req, 'view');
    res.json({
      can_decide: PERM_RANK[perm] >= PERM_RANK.edit,
      suggestions: all("SELECT s.*, u.name AS by_name, g.name AS agent_name, g.photo_v AS agent_photo_v FROM file_suggestions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN agents g ON g.id = s.agent_id WHERE s.file_id = ? AND s.status = 'open' ORDER BY s.created_at", f.id).map(suggestionOut),
      comments: all('SELECT c.*, u.name AS by_name, g.name AS agent_name, g.photo_v AS agent_photo_v FROM file_comments c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN agents g ON g.id = c.agent_id WHERE c.file_id = ? ORDER BY c.created_at', f.id)
        .map((c) => ({ id: c.id, by: c.by_name || 'A former member', user_id: c.user_id, via: c.via, agent: c.agent_id ? { id: c.agent_id, name: c.agent_name || c.via, photo_v: c.agent_photo_v || null } : null, quote: c.quote, body: c.body, resolved: !!c.resolved, created_at: c.created_at })),
    });
  });
  app.post('/api/files/:id/suggestions/:sid/:decision', auth.requireUser, async (req, res, next) => {
    try {
      const { f } = fileFor(req, 'edit');
      const s = one("SELECT * FROM file_suggestions WHERE id = ? AND file_id = ? AND status = 'open'", req.params.sid, f.id);
      if (!s) throw new HttpError(404, 'That suggestion was already handled.');
      if (req.params.decision === 'reject') {
        run("UPDATE file_suggestions SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?", req.user.id, Date.now(), s.id);
        audit(req, 'file.suggestion_rejected', f.id, { summary: s.summary });
      } else if (req.params.decision === 'accept') {
        let applied;
        try { applied = applyOps(f.kind, JSON.parse(f.content || '{}'), JSON.parse(s.ops)); } catch (e) {
          throw new HttpError(409, `The file changed since this was suggested, so it no longer fits: ${e.message} Reject it and ask the assistant again.`);
        }
        const r = await inject(req.user.id, 'PUT', `/api/files/${f.id}`, { content: applied.content, baseVersion: f.version });
        if (r.status >= 400) throw new HttpError(r.status, (r.body && r.body.error) || 'Could not save the change.');
        run("UPDATE file_suggestions SET status = 'accepted', decided_by = ?, decided_at = ? WHERE id = ?", req.user.id, Date.now(), s.id);
        audit(req, 'file.suggestion_accepted', f.id, { summary: s.summary });
      } else throw new HttpError(404, 'Not found.');
      huddle.notifyFile(f.id, { t: 'file.review', id: f.id });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  const agentId = (user) => (user && user.agent ? user.agent.id : null);
  function addComment(user, f, { body, quote }, via) {
    const text = String(body || '').trim().slice(0, 5000);
    if (!text) throw bad('Write a comment first.');
    const id = A.id('cm');
    run('INSERT INTO file_comments (id, file_id, user_id, agent_id, via, quote, body, created_at) VALUES (?,?,?,?,?,?,?,?)', id, f.id, user.id, agentId(user), via || null, quote ? String(quote).slice(0, 500) : null, text, Date.now());
    huddle.notifyFile(f.id, { t: 'file.review', id: f.id });
    return id;
  }
  app.post('/api/files/:id/comments', auth.requireUser, (req, res) => {
    const { f } = fileFor(req, 'view');
    const id = addComment(req.user, f, req.body || {}, null);
    res.status(201).json({ id });
  });
  app.patch('/api/files/:id/comments/:cid', auth.requireUser, (req, res) => {
    const { f, perm } = fileFor(req, 'view');
    const c = one('SELECT * FROM file_comments WHERE id = ? AND file_id = ?', req.params.cid, f.id);
    if (!c) throw new HttpError(404, 'That comment is gone.');
    if (c.user_id !== req.user.id && PERM_RANK[perm] < PERM_RANK.edit) throw new HttpError(403, 'Only people who can edit the file can resolve comments.');
    run('UPDATE file_comments SET resolved = ? WHERE id = ?', (req.body || {}).resolved === false ? 0 : 1, c.id);
    huddle.notifyFile(f.id, { t: 'file.review', id: f.id });
    res.json({ ok: true });
  });

  // ---------- the tools the assistant sees ----------
  const KIND_NAME = { doc: 'document', sheet: 'sheet', deck: 'deck', folder: 'folder', upload: 'file' };
  const str = { type: 'string' };
  const TOOLS = [
    { name: 'list_files', title: 'List files', description: 'List files in Nexa Vault that the person can open. view: "recent" (default), "mine", "shared", "starred", or a folder id in folder_id. kind narrows to doc, sheet, deck, folder or upload.',
      inputSchema: { type: 'object', properties: { view: { type: 'string', enum: ['recent', 'mine', 'shared', 'starred'] }, folder_id: str, kind: { type: 'string', enum: ['doc', 'sheet', 'deck', 'folder', 'upload'] } } }, annotations: { readOnlyHint: true } },
    { name: 'search', title: 'Search Nexa', description: 'Search file titles and contents (documents, sheets, decks) and chat messages the person can see. Read any result with fetch, or with read_file and read_channel.',
      inputSchema: { type: 'object', properties: { query: str }, required: ['query'] }, annotations: { readOnlyHint: true },
      outputSchema: { type: 'object', properties: { results: { type: 'array', items: { type: 'object', properties: { id: str, title: str, url: str }, required: ['id', 'title', 'url'] } } }, required: ['results'] } },
    { name: 'fetch', title: 'Fetch a search result', description: 'Read the full text of a search result by its id: a file id, or "channel:<channel id>" for a chat channel. Used by ChatGPT deep research and company knowledge.',
      inputSchema: { type: 'object', properties: { id: str }, required: ['id'] }, annotations: { readOnlyHint: true },
      outputSchema: { type: 'object', properties: { id: str, title: str, text: str, url: str, metadata: { type: 'object' } }, required: ['id', 'title', 'text', 'url'] } },
    { name: 'read_file', title: 'Read a file', description: 'Read a document (as text, plus HTML when format is "html"), a sheet (every filled cell with its formula and value), or a deck (slides, text box ids and notes). Use the ids and exact text it shows when you suggest edits.',
      inputSchema: { type: 'object', properties: { file_id: str, format: { type: 'string', enum: ['text', 'html'] } }, required: ['file_id'] }, annotations: { readOnlyHint: true } },
    { name: 'create_file', title: 'Create a file', description: 'Make a new file owned by the person. doc: content is Markdown or HTML; in Markdown, :shortcodes: like :rocket: become emoji. sheet: rows is a list of rows (each a list of values or =formulas) starting at A1, or cells is {"A1": "value"}. deck: slides is a list of {title, body (text or a list of bullet points), notes}. folder_id puts it in a folder.',
      inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['doc', 'sheet', 'deck'] }, title: str, content: str, rows: { type: 'array', items: { type: 'array' } }, cells: { type: 'object' },
        slides: { type: 'array', items: { type: 'object', properties: { title: str, body: {}, notes: str } } }, folder_id: str }, required: ['kind', 'title'] } },
    { name: 'suggest_edit', title: 'Suggest an edit', description: 'Suggest changes to an existing document, sheet or deck. Nothing changes until a person who can edit the file accepts it in Nexa, where they see each change. summary says what and why in one line. changes is a list of operations.\n'
      + 'Documents: {"op":"replace","find":"exact HTML or text from read_file with format html","text":"new text or HTML"}, {"op":"insert_after","find":"...","text":"..."}, {"op":"append","text":"Markdown or HTML"}, {"op":"rewrite","text":"the whole document in Markdown or HTML"}. "find" must appear exactly once.\n'
      + 'Sheets: {"op":"set","cell":"B7","value":"123 or =SUM(B2:B6)","sheet":"optional sheet name"}, {"op":"clear","cell":"B7"}, {"op":"add_sheet","sheet":"Name"}.\n'
      + 'Decks (slide numbers from 1): {"op":"set_text","slide":2,"element_id":"e1","text":"..."}, {"op":"set_notes","slide":2,"notes":"..."}, {"op":"add_slide","after":2,"title":"...","body":["point","point"],"notes":"..."}, {"op":"delete_slide","slide":3}.',
      inputSchema: { type: 'object', properties: { file_id: str, summary: str, changes: { type: 'array', items: { type: 'object' } } }, required: ['file_id', 'summary', 'changes'] } },
    { name: 'list_suggestions', title: 'List suggestions', description: 'See open suggested edits and comments on a file, and whether people accepted or rejected earlier suggestions.',
      inputSchema: { type: 'object', properties: { file_id: str }, required: ['file_id'] }, annotations: { readOnlyHint: true } },
    { name: 'add_comment', title: 'Comment on a file', description: 'Add a comment to a file, shown to everyone who can open it, marked as from this person\'s AI assistant. quote is the text it is about. Emoji work, typed as they are or as :shortcodes: like :tada:.',
      inputSchema: { type: 'object', properties: { file_id: str, body: str, quote: str }, required: ['file_id', 'body'] } },
    { name: 'list_mail', title: 'List mail', description: 'List mail in a Relay folder: inbox (default), sent, drafts, archive, starred.',
      inputSchema: { type: 'object', properties: { folder: { type: 'string', enum: ['inbox', 'sent', 'drafts', 'archive', 'starred'] }, query: str } }, annotations: { readOnlyHint: true } },
    { name: 'read_mail', title: 'Read a mail thread', description: 'Read every message in a mail thread, by the thread id from list_mail.',
      inputSchema: { type: 'object', properties: { thread_id: str }, required: ['thread_id'] }, annotations: { readOnlyHint: true } },
    { name: 'draft_mail', title: 'Save a mail draft', description: 'Save a draft in the person\'s Relay drafts for them to check and send. It is never sent by the assistant. body is Markdown or plain text, and can hold emoji, typed as they are or as :shortcodes: like :tada: or :white_check_mark:. reply_to is a message id to answer.',
      inputSchema: { type: 'object', properties: { to: { type: 'array', items: str }, cc: { type: 'array', items: str }, subject: str, body: str, reply_to: str }, required: ['subject', 'body'] } },
    { name: 'list_events', title: 'List calendar events', description: 'List Cadence events from start to end (ISO dates). Defaults to the next 14 days.',
      inputSchema: { type: 'object', properties: { start: str, end: str } }, annotations: { readOnlyHint: true } },
    { name: 'list_call_notes', title: 'List call notes', description: 'List Huddle calls that had notes turned on and that the person may read (they are in the channel, or turned notes on), newest first.',
      inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    { name: 'read_call_notes', title: 'Read call notes', description: 'Read what was said in a call (speech-to-text lines with speaker names and times) and the chat during it, by the notes id from list_call_notes. Speech-to-text can mishear words, and muted people or people on browsers without speech-to-text are missing.',
      inputSchema: { type: 'object', properties: { notes_id: str }, required: ['notes_id'] }, annotations: { readOnlyHint: true } },
    { name: 'save_call_notes', title: 'Save call notes as a document', description: 'Save meeting notes you wrote from read_call_notes as a new document in the person\'s Vault, linked to that call. Write content in Markdown with sections for a short summary, decisions, and action items (who, what, by when when said). Only state what the transcript or chat supports, and say where the transcript was unclear.',
      inputSchema: { type: 'object', properties: { notes_id: str, title: str, content: str }, required: ['notes_id', 'content'] } },
    { name: 'list_channels', title: 'List chat channels', description: 'List the Huddle channels and direct messages the person is in.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    { name: 'read_channel', title: 'Read a chat channel', description: 'Read the latest messages in a Huddle channel the person is in.',
      inputSchema: { type: 'object', properties: { channel_id: str, limit: { type: 'number', description: 'How many of the latest messages, up to 60.' } }, required: ['channel_id'] }, annotations: { readOnlyHint: true } },
    // approve-first admin: an agent proposes, a person approves in Nexa (server/proposals.js)
    { name: 'list_people', title: 'List people', description: 'List the people in the workspace with their id, name, email, role and job title, and whether their account is on. Use the id to propose a change with propose_person_change.',
      inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    { name: 'propose_invite', title: 'Propose inviting someone', description: 'Propose inviting a person to the workspace. Nothing happens until an owner or admin approves it in Nexa; then they get the invite link to send. Proposals expire after 7 days. Only works for changes the person you act for could make themselves. reason says why in one line.',
      inputSchema: { type: 'object', properties: { email: str, role: { type: 'string', enum: ['admin', 'member', 'guest'] }, reason: str }, required: ['email', 'reason'] } },
    { name: 'propose_person_change', title: 'Propose a change to a person', description: 'Propose changing someone\'s role, turning their account off or back on (status disabled or active), or fixing their name or job title. Nothing changes until an owner or admin approves it in Nexa. Proposals expire after 7 days. Only works for changes the person you act for could make themselves. Get user_id from list_people. reason says why in one line.',
      inputSchema: { type: 'object', properties: { user_id: str, role: { type: 'string', enum: ['owner', 'admin', 'member', 'guest'] }, status: { type: 'string', enum: ['active', 'disabled'] }, name: str, title: str, reason: str }, required: ['user_id', 'reason'] } },
    { name: 'list_my_proposals', title: 'List my proposals', description: 'See the people changes you proposed and whether each is waiting, approved, rejected (with the note) or expired.',
      inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  ];
  // Hints for clients that ask before acting (ChatGPT asks before tools that aren't read-only). Nothing here
  // deletes, and nothing reaches outside the workspace: mail is only ever saved as a draft.
  for (const t of TOOLS) t.annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...(t.annotations || {}) };

  const call = async (user, method, url, body) => {
    const r = await inject(user.id, method, url, body);
    if (r.status >= 400) throw new Error((r.body && r.body.error) || `Nexa said ${r.status}.`);
    return r.body;
  };
  const fileLine = (f) => `- ${f.title} (${KIND_NAME[f.kind] || f.kind}, id ${f.id}${f.owner_name ? ', owner ' + f.owner_name : ''}, updated ${new Date(f.updated_at).toISOString().slice(0, 16).replace('T', ' ')} UTC${f.perm ? ', you can ' + (f.perm === 'view' ? 'view' : 'edit') : ''})`;
  // A link a person can open in Nexa (ChatGPT cites search results by url)
  const ROUTE = { doc: 'write', sheet: 'grid', deck: 'deck', folder: 'vault', upload: 'vault' };
  const linkFor = (ctx, kind, id) => `${(ctx && ctx.base) || ''}/#/${kind === 'channel' ? 'huddle' : ROUTE[kind] || 'vault'}/${encodeURIComponent(id)}`;
  const isoOr = (v, d) => { const t = Date.parse(v); return Number.isFinite(t) ? t : d; };

  const HANDLERS = {
    async list_files(user, a) {
      const q = a.folder_id ? `parent=${encodeURIComponent(a.folder_id)}` : `view=${encodeURIComponent(a.view || 'recent')}`;
      const r = await call(user, 'GET', `/api/files?${q}${a.kind ? '&kind=' + encodeURIComponent(a.kind) : ''}`);
      return r.files.length ? r.files.slice(0, 100).map(fileLine).join('\n') : 'No files here.';
    },
    async search(user, a, ctx) {
      const r = await call(user, 'GET', '/api/search?q=' + encodeURIComponent(String(a.query || '')));
      const lines = r.files.map((f) => `- ${f.title} (${KIND_NAME[f.kind]}, id ${f.id})${f.snippet ? ': ' + f.snippet : ''}`)
        .concat(r.messages.map((m) => `- #${m.channel} (channel id ${m.channel_id}), ${m.user_name || 'Nexa'}: ${m.body.slice(0, 300)}`));
      // the same results as data, in the shape ChatGPT deep research reads; one per channel
      const results = r.files.map((f) => ({ id: f.id, title: f.title, url: linkFor(ctx, f.kind, f.id) }));
      for (const m of r.messages) if (!results.some((x) => x.id === 'channel:' + m.channel_id)) results.push({ id: 'channel:' + m.channel_id, title: '#' + m.channel, url: linkFor(ctx, 'channel', m.channel_id) });
      return { text: lines.length ? lines.join('\n') : 'Nothing found.', structured: { results } };
    },
    async fetch(user, a, ctx) {
      const id = String(a.id || '').trim();
      if (!id) throw new Error('Give the id of a search result.');
      let out;
      if (id.startsWith('channel:')) {
        const cid = id.slice(8);
        const ch = ((await call(user, 'GET', '/api/channels')).channels || []).find((c) => c.id === cid);
        if (!ch) throw new Error('Channel not found.');
        const title = ch.kind === 'dm' ? 'Direct message with ' + ((ch.people || []).map((p) => p.name).join(', ') || 'someone') : '#' + ch.name;
        out = { id, title, text: await HANDLERS.read_channel(user, { channel_id: cid, limit: 60 }), url: linkFor(ctx, 'channel', cid), metadata: { kind: 'channel' } };
      } else {
        const f = (await call(user, 'GET', '/api/files/' + encodeURIComponent(id))).file;
        out = { id, title: f.title, text: await HANDLERS.read_file(user, { file_id: id }), url: linkFor(ctx, f.kind, id), metadata: { kind: KIND_NAME[f.kind] || f.kind } };
      }
      return { text: JSON.stringify(out), structured: out };
    },
    async read_file(user, a) {
      const r = await call(user, 'GET', '/api/files/' + encodeURIComponent(a.file_id));
      const f = r.file;
      let body;
      if (f.kind === 'doc') body = a.format === 'html' ? r.content.html : htmlToText(r.content.html);
      else if (f.kind === 'sheet') body = sheetText(r.content || {});
      else if (f.kind === 'deck') body = deckText(r.content || {});
      else if (f.kind === 'folder') return HANDLERS.list_files(user, { folder_id: f.id });
      else body = `This is an uploaded ${f.mime || 'file'} of ${f.size} bytes. Nexa can show its name and details, not its contents.`;
      const open = one("SELECT COUNT(*) AS n FROM file_suggestions WHERE file_id = ? AND status = 'open'", f.id).n;
      return clip(`# ${f.title}\n(${KIND_NAME[f.kind]}, id ${f.id}, version ${f.version}, you can ${['owner', 'edit'].includes(f.perm) ? 'edit' : 'view'} it${open ? `, ${open} suggested edit${open > 1 ? 's' : ''} waiting` : ''})\n\n${body}`);
    },
    async create_file(user, a) {
      let content;
      if (a.kind === 'doc') content = { html: toDocHtml(a.content || '') };
      else if (a.kind === 'sheet') {
        const cells = {};
        if (Array.isArray(a.rows)) a.rows.slice(0, 5000).forEach((row, r) => (Array.isArray(row) ? row : [row]).slice(0, 200).forEach((v, c) => { if (v !== null && v !== undefined && v !== '') cells[NexaFormula.numToCol(c + 1) + (r + 1)] = String(v); }));
        if (a.cells && typeof a.cells === 'object') for (const [k, v] of Object.entries(a.cells)) if (CELL.test(String(k).toUpperCase())) cells[String(k).toUpperCase()] = String(v);
        content = { sheets: [{ name: 'Sheet1', cells }] };
      } else if (a.kind === 'deck') {
        const slides = (Array.isArray(a.slides) && a.slides.length ? a.slides : [{ title: a.title }]).slice(0, 200).map((s, i) => newSlide(i, s || {}));
        content = { theme: 'aurora', slides };
      } else throw new Error('kind must be doc, sheet or deck.');
      const r = await call(user, 'POST', '/api/files', { kind: a.kind, title: a.title, parent_id: a.folder_id || undefined, content });
      if (agentId(user)) run('UPDATE files SET agent_id = ? WHERE id = ?', agentId(user), r.file.id);
      return `Made the ${KIND_NAME[a.kind]} "${r.file.title}" (id ${r.file.id}). It's in ${user.name}'s Vault${a.folder_id ? ' folder' : ''}.`;
    },
    async suggest_edit(user, a) {
      const f = one('SELECT * FROM files WHERE id = ?', String(a.file_id || ''));
      const perm = filePerm(user, f);
      if (!f || perm === 'none') throw new Error('File not found.');
      if (PERM_RANK[perm] < PERM_RANK.edit) throw new Error(`${user.name} can only view this file. Add a comment instead.`);
      if (!['doc', 'sheet', 'deck'].includes(f.kind)) throw new Error('Only documents, sheets and decks take suggested edits.');
      const summary = String(a.summary || '').trim().slice(0, 300);
      if (!summary) throw new Error('Add a one-line summary of the change.');
      if (one("SELECT COUNT(*) AS n FROM file_suggestions WHERE file_id = ? AND status = 'open'", f.id).n >= 20) throw new Error('This file has 20 suggestions waiting already. Ask the person to review them first.');
      const { preview } = applyOps(f.kind, JSON.parse(f.content || '{}'), a.changes); // checks every change fits now
      const id = A.id('sg');
      run('INSERT INTO file_suggestions (id, file_id, user_id, agent_id, via, summary, ops, preview, base_version, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, f.id, user.id, agentId(user), user.via || 'AI assistant', summary, JSON.stringify(a.changes), JSON.stringify(preview.slice(0, 200).map((p) => ({ what: p.what, before: String(p.before).slice(0, 2000), after: String(p.after).slice(0, 2000) }))), f.version, Date.now());
      huddle.notifyFile(f.id, { t: 'file.review', id: f.id });
      return `Suggested ${preview.length} change${preview.length > 1 ? 's' : ''} to "${f.title}". Nothing changed yet: anyone who can edit it sees the suggested change in Nexa and accepts or rejects it. Suggestion id ${id}.`;
    },
    async list_suggestions(user, a) {
      const r = await call(user, 'GET', `/api/files/${encodeURIComponent(a.file_id)}/review`);
      const decided = all("SELECT summary, status, decided_at FROM file_suggestions WHERE file_id = ? AND status != 'open' ORDER BY decided_at DESC LIMIT 10", String(a.file_id));
      const out = [];
      out.push(r.suggestions.length ? 'Waiting for review:\n' + r.suggestions.map((s) => `- ${s.summary} (${s.changes.length} changes, by ${s.by || 'someone'} via ${s.via})`).join('\n') : 'No suggestions are waiting.');
      if (decided.length) out.push('Decided:\n' + decided.map((s) => `- ${s.status}: ${s.summary}`).join('\n'));
      const open = r.comments.filter((c) => !c.resolved);
      out.push(open.length ? 'Open comments:\n' + open.map((c) => `- ${c.by}${c.via ? ' (via ' + c.via + ')' : ''}: ${c.body}${c.quote ? ` [about "${c.quote}"]` : ''}`).join('\n') : 'No open comments.');
      return out.join('\n\n');
    },
    async add_comment(user, a) {
      const f = one('SELECT * FROM files WHERE id = ?', String(a.file_id || ''));
      if (!f || filePerm(user, f) === 'none') throw new Error('File not found.');
      addComment(user, f, { ...a, body: NexaEmoji.shortcodes(a.body) }, user.via || 'AI assistant');
      return `Comment added to "${f.title}".`;
    },
    async list_mail(user, a) {
      const r = await call(user, 'GET', `/api/mail?folder=${encodeURIComponent(a.folder || 'inbox')}${a.query ? '&q=' + encodeURIComponent(a.query) : ''}`);
      const items = r.threads || r.messages || [];
      if (!items.length) return 'No mail here.';
      return items.slice(0, 50).map((m) => `- ${m.subject || '(no subject)'} from ${m.from_name || m.from_addr || m.from || 'someone'}${m.created_at || m.last_at ? ', ' + new Date(m.last_at || m.created_at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : ''}${m.is_read ? '' : ', unread'} (thread id ${m.thread_id || m.id})`).join('\n');
    },
    async read_mail(user, a) {
      const r = await call(user, 'GET', '/api/mail/threads/' + encodeURIComponent(a.thread_id));
      const msgs = r.messages || [];
      return clip(msgs.map((m) => `## ${m.subject || '(no subject)'}\nFrom: ${m.from_name ? m.from_name + ' <' + m.from_addr + '>' : m.from_addr}\nTo: ${(m.to || []).join(', ')}\nDate: ${new Date(m.created_at).toISOString()}\nMessage id: ${m.id}\n\n${htmlToText(m.body_html)}`).join('\n\n---\n\n'));
    },
    async draft_mail(user, a) {
      const list = (v) => (Array.isArray(v) ? v : v ? String(v).split(/[,;]/) : []).map((x) => String(x).trim()).filter(Boolean).join(', ');
      const d = await call(user, 'POST', '/api/mail', { draft: true, to: list(a.to), cc: list(a.cc), subject: NexaEmoji.shortcodes(a.subject), body_html: toDocHtml(a.body || ''), reply_to: a.reply_to || undefined });
      if (agentId(user) && d && d.id) run('UPDATE mail_messages SET agent_id = ? WHERE id = ?', agentId(user), d.id);
      audit({ user, ip: null }, 'claude.mail_drafted', null, { subject: String(a.subject || '').slice(0, 120) });
      return `Saved the draft "${a.subject}" in ${user.name}'s Relay drafts. It has not been sent: they check it and click Send.`;
    },
    async list_events(user, a) {
      const from = isoOr(a.start, Date.now()), to = isoOr(a.end, from + 14 * 86400000);
      const r = await call(user, 'GET', `/api/events?from=${from}&to=${to}`);
      const ev = r.events || [];
      if (!ev.length) return 'No events in that time.';
      return ev.slice(0, 200).map((e) => `- ${new Date(e.start_at).toISOString().slice(0, 16).replace('T', ' ')} to ${new Date(e.end_at).toISOString().slice(11, 16)} UTC: ${e.title}${e.location ? ' @ ' + e.location : ''}${e.owner_name ? ' (organizer ' + e.owner_name + ')' : ''}`).join('\n');
    },
    async list_call_notes(user) {
      if (!callNotes) return 'Call notes are not available here.';
      const r = callNotes.list(user);
      if (!r.length) return 'No calls with notes yet. Someone in a call turns them on with the Notes button.';
      return r.map((n) => `- ${n.channel}, ${new Date(n.started_at).toISOString().slice(0, 16).replace('T', ' ')} UTC${n.live ? ' (call still going)' : ''}: ${n.lines} lines, notes turned on by ${n.started_by || 'a former member'}${n.doc_id ? ', notes document id ' + n.doc_id : ''} (notes id ${n.id})`).join('\n');
    },
    async read_call_notes(user, a) {
      if (!callNotes) throw new Error('Call notes are not available here.');
      return clip(callNotes.asText(callNotes.get(user, a.notes_id)));
    },
    async save_call_notes(user, a) {
      if (!callNotes) throw new Error('Call notes are not available here.');
      const f = callNotes.saveDoc(user, a.notes_id, { title: a.title, html: toDocHtml(a.content || '') });
      if (agentId(user)) run('UPDATE files SET agent_id = ? WHERE id = ?', agentId(user), f.id);
      return `Saved "${f.title}" (document id ${f.id}) in ${user.name}'s Vault. Only ${user.name} can see it until they share it.`;
    },
    async list_channels(user) {
      const r = await call(user, 'GET', '/api/channels');
      const ch = r.channels || [];
      return ch.length ? ch.map((c) => `- ${c.kind === 'dm' ? 'Direct message with ' + ((c.people || []).map((p) => p.name).join(', ') || 'someone') : '#' + c.name} (id ${c.id}${c.unread ? ', ' + c.unread + ' unread' : ''})`).join('\n') : 'No channels.';
    },
    async list_people(user) {
      const r = await call(user, 'GET', '/api/users');
      return (r.users || []).map((u) => `- ${u.name} (id ${u.id}, ${u.email}, ${u.role}${u.title ? ', ' + u.title : ''}${u.status === 'disabled' ? ', account turned off' : ''})`).join('\n') || 'No one yet.';
    },
    async propose_invite(user, a) {
      if (!proposals) throw new Error('Proposals are not available here.');
      const p = proposals.propose(user, 'invite', a);
      return `Proposed: ${p.summary}. Nothing has changed yet: an owner or admin approves or rejects it on the People page in Nexa. It expires in 7 days. Proposal id ${p.id}.`;
    },
    async propose_person_change(user, a) {
      if (!proposals) throw new Error('Proposals are not available here.');
      const p = proposals.propose(user, 'person', a);
      return `Proposed: ${p.summary}. Nothing has changed yet: an owner or admin approves or rejects it on the People page in Nexa. It expires in 7 days. Proposal id ${p.id}.`;
    },
    async list_my_proposals(user) {
      if (!proposals) return 'Proposals are not available here.';
      const r = proposals.listForAgent(user);
      if (!r.length) return 'You have not proposed any changes.';
      return r.map((p) => `- ${p.summary}: ${p.status === 'open' ? 'waiting for approval' : p.status}${p.decided_by ? ' by ' + p.decided_by : ''}${p.note ? ' (note: ' + p.note + ')' : ''} (id ${p.id})`).join('\n');
    },
    async read_channel(user, a) {
      const r = await call(user, 'GET', `/api/channels/${encodeURIComponent(a.channel_id)}/messages`);
      const ms = (r.messages || []).slice(-Math.min(60, Math.max(1, +a.limit || 50)));
      return ms.length ? clip(ms.map((m) => `[${new Date(m.created_at).toISOString().slice(0, 16).replace('T', ' ')}] ${m.user_name || m.name || 'Nexa'}: ${m.body}`).join('\n')) : 'No messages yet.';
    },
  };

  // ---------- tools an add-on adds (its hooks.mcp), for the people it chooses ----------
  // extra = { tools(user) -> [tool], call(user, name, args, ctx) -> text or { text, structured }, instructions(user) -> text }
  const extraTools = (user) => {
    if (!extra || typeof extra.tools !== 'function') return [];
    let list = [];
    try { list = extra.tools(user) || []; } catch { list = []; }
    return list.filter((t) => t && typeof t.name === 'string' && !HANDLERS[t.name])
      .map((t) => ({ ...t, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...(t.annotations || {}) } }));
  };
  const toolsFor = (user) => [...TOOLS, ...extraTools(user)];
  const extraNote = (user) => {
    if (!extra || typeof extra.instructions !== 'function') return '';
    try { const t = String(extra.instructions(user) || '').trim(); return t ? ' ' + t : ''; } catch { return ''; }
  };

  // ---------- the MCP endpoint (Streamable HTTP, JSON responses) ----------
  const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  async function handleRpc(user, msg, ctx = {}) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg && msg.id, -32600, 'Invalid request');
    const isNote = msg.id === undefined || msg.id === null;
    const ok = (result) => (isNote ? null : { jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize': {
        const want = msg.params && msg.params.protocolVersion;
        return ok({ protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'astute-nexa', title: `Astute Nexa: ${workspaceName()}`, version: PKG.version },
          instructions: `You are connected to the Astute Nexa workspace "${workspaceName()}" as ${user.name} (${user.role}). Read with list_files, search and read_file. Make new files with create_file. To change an existing document, sheet or deck, use suggest_edit: a person reviews and accepts it in Nexa. Mail is only ever saved as a draft with draft_mail; never say mail was sent. For meeting notes, read a call with list_call_notes and read_call_notes, then save notes with save_call_notes. You can't change people or settings: propose an invite or a change to a person with propose_invite or propose_person_change, and an owner or admin approves it in Nexa; never say a proposed change was made.${extraNote(user)}` });
      }
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: toolsFor(user) });
      case 'tools/call': {
        const name = msg.params && msg.params.name;
        const tool = toolsFor(user).find((t) => t.name === name);
        const h = !tool ? null : HANDLERS[name] || ((u, a, c) => extra.call(u, name, a, c));
        if (!h) return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
        try {
          const args = (msg.params && msg.params.arguments) || {};
          // an add-on's guard, when there is one, checks an AI agent's request first and what it gets back after
          if (guard) await guard.before(user, name, args);
          let got = await h(user, args, ctx);
          if (guard) got = guard.after(user, name, args, got);
          // which files an agent opens or works on, for the "outside its usual area" red flag
          if (proposals && agentId(user)) {
            const fid = args.file_id || (name === 'fetch' && !String(args.id || '').startsWith('channel:') ? args.id : null);
            if (fid) proposals.touch(agentId(user), fid);
          }
          const text = got && typeof got === 'object' ? got.text : got;
          if (!(tool.annotations || {}).readOnlyHint) {
            audit({ user, ip: null }, 'claude.' + name, msg.params.arguments && msg.params.arguments.file_id ? String(msg.params.arguments.file_id) : null);
          }
          return ok({ content: [{ type: 'text', text: String(text) }], ...(got && got.structured ? { structuredContent: got.structured } : {}), isError: false });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: e.message || 'That did not work.' }], isError: true });
        }
      }
      default:
        if (msg.method.startsWith('notifications/')) return null;
        return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  }
  app.post('/mcp', express.json({ limit: '4mb' }), async (req, res, next) => {
    try {
      const origin = req.get('origin');
      if (origin) { try { if (new URL(origin).host !== req.get('host') && !ASSISTANT_ORIGIN.test(origin)) return res.status(403).json({ error: 'Origin not allowed.' }); } catch { return res.status(403).json({ error: 'Bad origin.' }); } }
      const user = userFromBearer(req);
      if (!user) return challenge(req, res, 401);
      if (!mayUse(user)) return challenge(req, res, 403, 'AI assistants are turned off for this person in this workspace.');
      if (!mcpLimit(user.id)) return res.status(429).json({ error: 'Too many requests. Wait a minute.' });
      const body = req.body;
      if (Array.isArray(body)) {
        const out = (await Promise.all(body.slice(0, 20).map((m) => handleRpc(user, m, { base: base(req) })))).filter(Boolean);
        return out.length ? res.json(out) : res.status(202).end();
      }
      const out = await handleRpc(user, body, { base: base(req) });
      return out ? res.json(out) : res.status(202).end();
    } catch (e) { next(e); }
  });
  app.get('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Nexa answers MCP over POST.' }));
  app.delete('/mcp', (req, res) => res.status(405).set('Allow', 'POST').end());

  return { applyOps, inject, TOOLS };
}

module.exports = { attachMcp, applyOps, toDocHtml, htmlToText, makeInject };
