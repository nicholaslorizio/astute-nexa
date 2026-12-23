'use strict';
// Two-step sign-in: a code from an authenticator app (TOTP, RFC 6238), or a yes from a phone that has Nexa open, with a
// number to match. One-time backup codes cover a lost phone. When no signed-in phone can answer, someone with a password
// can finish with a code Nexa emails them. People who sign in with Google or Apple can use it too.
const crypto = require('node:crypto');
const A = require('./auth');

const STEP_MS = 30_000;
const DIGITS = 6;
const TICKET_MS = 5 * 60 * 1000; // how long someone has to type the code after their password
const BACKUP_COUNT = 10;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  const clean = String(s || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch); if (i < 0) throw new Error('not base32');
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
/** The code an authenticator app shows for this secret at this step. */
function totp(secretB32, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', unbase32(secretB32)).update(msg).digest();
  const o = mac[mac.length - 1] & 15;
  const n = (mac.readUInt32BE(o) & 0x7fffffff) % 10 ** DIGITS;
  return String(n).padStart(DIGITS, '0');
}
const stepAt = (ms) => Math.floor(ms / STEP_MS);
/** The step a typed code matches, allowing one step of clock drift either way, or null. */
function matchStep(secretB32, code, now = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const s = stepAt(now);
  for (const d of [0, -1, 1]) {
    const want = Buffer.from(totp(secretB32, s + d));
    if (crypto.timingSafeEqual(want, Buffer.from(c))) return s + d;
  }
  return null;
}

// The secret is locked with the server's key when there is one, so a copy of the workspace file alone can't make codes.
function locker(secretKey) {
  const key = secretKey ? crypto.createHash('sha256').update('nexa-two-step|' + String(secretKey)).digest() : null;
  return {
    seal(plain) {
      if (!key) return 'p1:' + plain;
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return 'g1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
    },
    open(stored) {
      const s = String(stored || '');
      if (s.startsWith('p1:')) return s.slice(3);
      if (!s.startsWith('g1:') || !key) return null;
      try {
        const b = Buffer.from(s.slice(3), 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
        d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
      } catch { return null; }
    },
  };
}

const normBackup = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function newBackupCodes() {
  return Array.from({ length: BACKUP_COUNT }, () => {
    const raw = [...crypto.randomBytes(10)].map((x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join('');
    return raw.slice(0, 5) + '-' + raw.slice(5);
  });
}

// How long a "confirm it's you" email code works, and how fresh a Google or Apple sign-in must be to count instead.
const EMAIL_CODE_MS = 10 * 60 * 1000;
const FRESH_SIGN_IN_MS = 30 * 60 * 1000;
// An approval asked of a phone: it waits this long, and the person taps the number the signing-in screen shows.
const ASK_MS = 2 * 60 * 1000;
const MAX_ASKS_PER_TICKET = 5;
// A code emailed at sign-in, for when no signed-in phone can answer: it works this long, and a sign-in can ask for so many.
const LOGIN_EMAIL_MS = 10 * 60 * 1000;
const MAX_EMAILS_PER_TICKET = 3;
// No emailed sign-in code for a day after a password was reset by an emailed link, so the inbox alone can't get in.
const AFTER_RESET_MS = 24 * 60 * 60 * 1000;

/** A QR code for an authenticator app, as an SVG data address an <img> can show. */
function qrDataUrl(text) {
  const qr = require('qrcode-generator')(0, 'M');
  qr.addData(text);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}
/** "Chrome on Windows" from a browser's user agent, for the prompt a phone shows. */
function deviceName(ua) {
  const s = String(ua || '');
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux' : '';
  const br = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\/|CriOS\//.test(s) ? 'Chrome'
    : /Safari\//.test(s) ? 'Safari' : '';
  if (br && os) return `${br} on ${os}`;
  return br || os || 'A web browser';
}

function attachTwoStep({ store, auth, audit, HttpError, app, wrap, loginLimit, secretKey, issuer = () => 'Astute Nexa',
  mail = () => null, push = () => {} }) {
  const { one, all, run, tx } = store;
  const cols = all('PRAGMA table_info(users)').map((c) => c.name);
  if (!cols.includes('totp_secret')) run('ALTER TABLE users ADD COLUMN totp_secret TEXT');
  if (!cols.includes('totp_pending')) run('ALTER TABLE users ADD COLUMN totp_pending TEXT');
  if (!cols.includes('totp_last_step')) run('ALTER TABLE users ADD COLUMN totp_last_step INTEGER');
  run(`CREATE TABLE IF NOT EXISTS backup_codes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at INTEGER,
    PRIMARY KEY (user_id, code_hash))`);
  // phones (or any signed-in Nexa app) that approve this person's sign-ins; each keeps its own key, only its hash is here
  run(`CREATE TABLE IF NOT EXISTS two_step_devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used INTEGER)`);
  const lock = locker(secretKey);
  const bad = (m) => new HttpError(400, m);
  const tickets = new Map(); // hash of ticket -> { uid, exp, tries, asks, ask }
  const emailCodes = new Map(); // user id -> { hash, exp, tries }
  const PENDING = auth.COOKIE + '_2s'; // the ticket after a Google or Apple sign-in, until the code or the phone's yes

  const appOn = (uid) => !!(one('SELECT totp_secret FROM users WHERE id = ?', uid) || {}).totp_secret;
  const phones = (uid) => all('SELECT id, name, created_at, last_used FROM two_step_devices WHERE user_id = ? ORDER BY created_at', uid);
  const phoneOn = (uid) => !!one('SELECT 1 AS x FROM two_step_devices WHERE user_id = ? LIMIT 1', uid);
  /** Two-step sign-in is on when there's an authenticator app or at least one phone that approves sign-ins. */
  const isOn = (uid) => appOn(uid) || phoneOn(uid);
  const backupLeft = (uid) => one('SELECT COUNT(*) AS n FROM backup_codes WHERE user_id = ? AND used_at IS NULL', uid).n;
  const isSsoOnly = (uid) => (one('SELECT pass_hash FROM users WHERE id = ?', uid) || {}).pass_hash === A.SSO_ONLY;
  function saveBackupCodes(uid) {
    const codes = newBackupCodes();
    tx(() => {
      run('DELETE FROM backup_codes WHERE user_id = ?', uid);
      for (const c of codes) run('INSERT INTO backup_codes (user_id, code_hash) VALUES (?,?)', uid, A.sha256(normBackup(c)));
    });
    return codes;
  }
  /** True when the code is the person's current authenticator code (each code works once) or an unused backup code. */
  function checkCode(uid, code, { backup = true } = {}) {
    const u = one('SELECT totp_secret, totp_last_step FROM users WHERE id = ?', uid);
    if (!u) return false;
    const secret = u.totp_secret ? lock.open(u.totp_secret) : null;
    const step = secret ? matchStep(secret, code) : null;
    if (step !== null) {
      if (u.totp_last_step !== null && step <= u.totp_last_step) return false; // a code already used can't be used again
      run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, uid);
      return 'app';
    }
    if (!backup) return false;
    const n = normBackup(code);
    if (n.length !== 10) return false;
    const r = run('UPDATE backup_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL', Date.now(), uid, A.sha256(n));
    return r.changes ? 'backup' : false;
  }
  /** The phone this key belongs to, for this person, or null. */
  function deviceFor(uid, key) {
    if (!key || typeof key !== 'string' || key.length < 20 || key.length > 200) return null;
    return one('SELECT * FROM two_step_devices WHERE key_hash = ? AND user_id = ?', A.sha256(key), uid) || null;
  }

  // ---------- "confirm it's you" before changing two-step sign-in ----------
  // People with a password type it. People who sign in only with Google or Apple have none, so they confirm with a code
  // Nexa emails them, or, when this server can't send email, with a sign-in from the last 30 minutes.
  const canEmail = () => { const m = mail(); return !!(m && m.systemMail && (!m.canSend || m.canSend())); };
  function sessionAge(req) {
    const tok = A.parseCookies(req.headers.cookie)[auth.COOKIE];
    const s = tok ? one('SELECT created_at FROM sessions WHERE token_hash = ?', A.sha256(String(tok))) : null;
    return s ? Date.now() - s.created_at : Infinity;
  }
  async function sendEmailCode(req) {
    const u = one('SELECT email, name FROM users WHERE id = ?', req.user.id);
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    emailCodes.set(req.user.id, { hash: A.sha256(req.user.id + '|' + code), exp: Date.now() + EMAIL_CODE_MS, tries: 0 });
    const first = String(u.name || '').split(' ')[0] || 'there';
    const ok = await mail().systemMail({ to: u.email, from: 'Astute Nexa', subject: `Your Astute Nexa code: ${code}`,
      html: `<p>Hi ${esc(first)},</p><p>Your code to change two-step sign-in is <b style="font-size:20px;letter-spacing:2px">${code}</b>. It works for 10 minutes.</p>`
        + '<p>If you didn&#39;t ask for this, someone may be signed in as you. Change your password from Profile and password in your account menu, and tell your admin.</p>' });
    if (ok === false) throw new HttpError(502, 'We couldn’t send the code. Try again in a minute.');
    audit(req, 'auth.two_step_email_code', req.user.id);
  }
  /**
   * Checks the person confirmed it's them. Answers true, or { emailSent } when a code is on its way and the page should
   * ask for it. Throws when the password or code is wrong.
   */
  async function confirmYou(req, body = {}) {
    const u = one('SELECT pass_hash, email FROM users WHERE id = ?', req.user.id);
    if (u.pass_hash !== A.SSO_ONLY) {
      if (!A.verifyPassword(String(body.password || ''), u.pass_hash)) throw new HttpError(403, 'Your password is wrong.');
      return true;
    }
    if (body.emailCode) {
      const c = emailCodes.get(req.user.id);
      if (!c || c.exp < Date.now()) { emailCodes.delete(req.user.id); throw new HttpError(403, 'That code ran out. Ask for a new one.'); }
      if (++c.tries > 5) { emailCodes.delete(req.user.id); throw new HttpError(429, 'Too many wrong codes. Ask for a new one.'); }
      const typed = String(body.emailCode).replace(/\D/g, '');
      if (!crypto.timingSafeEqual(Buffer.from(c.hash), Buffer.from(A.sha256(req.user.id + '|' + typed)))) throw new HttpError(403, 'That code is wrong. Check the newest email from Astute Nexa.');
      emailCodes.delete(req.user.id);
      return true;
    }
    if (canEmail()) { await sendEmailCode(req); return { emailSent: true, to: u.email }; }
    if (sessionAge(req) <= FRESH_SIGN_IN_MS) return true;
    throw new HttpError(403, 'To keep your account safe, sign out and sign back in with Google or Apple, then do this within 30 minutes.');
  }

  // ---------- at sign-in ----------
  /** Called once the password (or Google or Apple) is right. Returns a ticket when the person still has a second step, or null. */
  function startLogin(uid) {
    if (!isOn(uid)) return null;
    const now = Date.now();
    if (tickets.size > 5000) for (const [k, t] of tickets) if (t.exp < now) tickets.delete(k);
    const ticket = crypto.randomBytes(24).toString('base64url');
    tickets.set(A.sha256(ticket), { uid, exp: now + TICKET_MS, tries: 0, asks: 0, ask: null });
    return ticket;
  }
  /**
   * A code by email at sign-in: only for people with a password (for Google or Apple the inbox is often the same account,
   * so it wouldn't be a second step), only when this server can send mail, and not right after a reset by email.
   */
  function emailOk(uid) {
    if (!canEmail() || isSsoOnly(uid)) return false;
    let reset = null;
    try { reset = one('SELECT 1 AS x FROM password_resets WHERE user_id = ? AND used_at > ? LIMIT 1', uid, Date.now() - AFTER_RESET_MS); } catch { /* no resets table */ }
    return !reset;
  }
  /** What the second-step page can offer: a code from the app (backup codes always work), a yes from a phone, a code by email. */
  const methods = (uid) => ({ app: appOn(uid), phone: phoneOn(uid), email: emailOk(uid) });
  /** The cookie that carries a ticket across the Google or Apple redirect, and the one that clears it. */
  const pendingCookie = (ticket) => auth.namedCookie(PENDING, ticket, TICKET_MS);
  const clearPending = () => auth.namedCookie(PENDING, '', 0);
  function ticketFrom(req) {
    const given = (req.body || {}).ticket || A.parseCookies(req.headers.cookie)[PENDING] || '';
    const key = A.sha256(String(given));
    const t = tickets.get(key);
    if (!t || t.exp < Date.now()) { tickets.delete(key); throw new HttpError(401, 'That took too long. Sign in again.'); }
    return { key, t };
  }
  /** The person passed the second step: open their session. */
  function finish(req, res, key, t, how, extra = {}) {
    tickets.delete(key);
    const u = one('SELECT * FROM users WHERE id = ?', t.uid);
    if (!u || u.status !== 'active') throw new HttpError(401, 'Sign in again.');
    req.user = u;
    audit(req, 'auth.login', u.id, { two_step: how });
    res.setHeader('Set-Cookie', [auth.cookieFor(auth.createSession(u.id, req.get('user-agent')), auth.SESSION_TTL_MS), clearPending()]);
    res.json({ ok: true, ...extra });
  }
  /** After a Google or Apple sign-in, the page asks whether a second step is waiting in this browser. */
  function pendingFor(req) {
    const given = A.parseCookies(req.headers.cookie)[PENDING];
    if (!given) return null;
    const t = tickets.get(A.sha256(String(given)));
    return t && t.exp >= Date.now() ? methods(t.uid) : null;
  }
  app.post('/api/login/two-step', wrap(async (req, res) => {
    const { key, t } = ticketFrom(req);
    const b = req.body || {};
    // this browser is itself a phone that approves this person's sign-ins: its own key is the second step
    if (b.device) {
      const d = deviceFor(t.uid, b.device);
      if (!d) throw new HttpError(401, 'This device can’t approve sign-ins for this account.');
      run('UPDATE two_step_devices SET last_used = ? WHERE id = ?', Date.now(), d.id);
      return finish(req, res, key, t, 'this_phone');
    }
    if (!loginLimit('2step|' + t.uid) || ++t.tries > 5) { tickets.delete(key); throw new HttpError(429, 'Too many wrong codes. Sign in again in 15 minutes.'); }
    if (b.emailCode !== undefined) {
      const e = t.email;
      const typed = String(b.emailCode).replace(/\D/g, '');
      if (e && e.exp >= Date.now() && typed.length === 6 && crypto.timingSafeEqual(Buffer.from(e.hash), Buffer.from(A.sha256(key + '|' + typed)))) {
        return finish(req, res, key, t, 'email');
      }
      req.user = { id: t.uid };
      audit(req, 'auth.two_step_failed', t.uid, { via: 'email' });
      throw new HttpError(401, e && e.exp < Date.now() ? 'That code ran out. Send a new one.' : 'That code is wrong. Check the newest email from Astute Nexa.');
    }
    const how = checkCode(t.uid, b.code);
    if (!how) {
      req.user = { id: t.uid };
      audit(req, 'auth.two_step_failed', t.uid);
      throw new HttpError(401, appOn(t.uid) ? 'That code is wrong. Check the time on your phone, or use a backup code.' : 'That backup code is wrong, or it was used already.');
    }
    finish(req, res, key, t, how, { backupLeft: how === 'backup' ? backupLeft(t.uid) : null });
  }));
  app.get('/api/login/two-step', (req, res) => {
    const m = pendingFor(req);
    res.json(m ? { pending: true, ...m } : { pending: false });
  });

  // ---------- a code by email, when no signed-in phone can answer ----------
  app.post('/api/login/two-step/email', wrap(async (req, res) => {
    const { key, t } = ticketFrom(req);
    if (!emailOk(t.uid)) throw bad('This account can’t get a code by email. Use your phone, your authenticator app or a backup code.');
    if (!loginLimit('2stepmail|' + t.uid) || (t.emails || 0) >= MAX_EMAILS_PER_TICKET) throw new HttpError(429, 'Too many emails. Sign in again in a few minutes.');
    t.emails = (t.emails || 0) + 1;
    const u = one('SELECT email, name FROM users WHERE id = ?', t.uid);
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    // the code belongs to this sign-in only; a newer email replaces it
    t.email = { hash: A.sha256(key + '|' + code), exp: Date.now() + LOGIN_EMAIL_MS };
    t.exp = Math.max(t.exp, t.email.exp); // time to open the email
    const where = deviceName(req.get('user-agent'));
    const first = String(u.name || '').split(' ')[0] || 'there';
    const ok = await mail().systemMail({ to: u.email, from: 'Astute Nexa', subject: `Your Astute Nexa sign-in code: ${code}`,
      html: `<p>Hi ${esc(first)},</p><p>Your code to finish signing in is <b style="font-size:20px;letter-spacing:2px">${code}</b>. It works for 10 minutes.</p>`
        + `<p>It was asked for by ${esc(where)}, right after your password was typed.</p>`
        + '<p>If this wasn&#39;t you, don&#39;t share the code: someone has your password. Change it from Profile and password in your account menu, and tell your admin.</p>' });
    if (ok === false) { t.email = null; throw new HttpError(502, 'We couldn’t send the email. Try again in a minute.'); }
    req.user = { id: t.uid };
    audit(req, 'auth.two_step_email_sent', t.uid, { where });
    // after a Google or Apple sign-in the ticket rides in a cookie: keep it as long as the code works
    if (!(req.body || {}).ticket) res.setHeader('Set-Cookie', auth.namedCookie(PENDING, A.parseCookies(req.headers.cookie)[PENDING], LOGIN_EMAIL_MS));
    res.json({ sent: true, to: maskEmail(u.email), expiresInSeconds: LOGIN_EMAIL_MS / 1000 });
  }));

  // ---------- approve on your phone, with a number to match ----------
  // The signing-in screen shows a number. Every phone of this person that has Nexa open gets the question, with three
  // numbers to choose from. The right number signs the other screen in; a wrong one or "No" turns it away.
  app.post('/api/login/two-step/ask', wrap(async (req, res) => {
    const { t } = ticketFrom(req);
    if (!phoneOn(t.uid)) throw bad('No phone approves sign-ins for this account. Use a code instead.');
    if (++t.asks > MAX_ASKS_PER_TICKET) throw new HttpError(429, 'Too many tries. Sign in again in a few minutes.');
    const number = crypto.randomInt(10, 100);
    const choices = new Set([number]);
    while (choices.size < 3) choices.add(crypto.randomInt(10, 100));
    const shuffled = [...choices].sort(() => crypto.randomInt(0, 3) - 1);
    t.ask = { id: crypto.randomBytes(12).toString('base64url'), number, choices: shuffled, status: 'waiting', exp: Date.now() + ASK_MS,
      where: deviceName(req.get('user-agent')), ip: req.ip || '', at: Date.now() };
    push(t.uid, { t: 'two_step.ask' });
    res.json({ number, expiresInSeconds: ASK_MS / 1000 });
  }));
  app.post('/api/login/two-step/wait', wrap(async (req, res) => {
    const { key, t } = ticketFrom(req);
    const a = t.ask;
    if (!a) return res.json({ status: 'none' });
    if (a.status === 'approved') return finish(req, res, key, t, 'phone');
    if (a.status === 'waiting' && a.exp < Date.now()) a.status = 'expired';
    res.json({ status: a.status });
  }));
  /** Approvals waiting for this person, for a phone that approves their sign-ins. */
  function liveAsks(uid) {
    const now = Date.now();
    const out = [];
    for (const t of tickets.values()) if (t.uid === uid && t.exp >= now && t.ask && t.ask.status === 'waiting' && t.ask.exp >= now) out.push(t.ask);
    return out;
  }
  const phoneKey = (req) => String(req.get('x-nexa-device') || (req.body || {}).device || '');
  app.get('/api/me/two-step/asks', auth.requireUser, (req, res) => {
    const d = deviceFor(req.user.id, phoneKey(req));
    if (!d) return res.json({ asks: [], phone: false });
    res.json({ phone: true, asks: liveAsks(req.user.id).map((a) => ({ id: a.id, choices: a.choices, where: a.where, ip: a.ip, at: a.at })) });
  });
  app.post('/api/me/two-step/asks/:id', auth.requireUser, (req, res) => {
    const d = deviceFor(req.user.id, phoneKey(req));
    if (!d) throw new HttpError(403, 'This device doesn’t approve sign-ins for your account.');
    const a = liveAsks(req.user.id).find((x) => x.id === req.params.id);
    if (!a) throw new HttpError(404, 'That sign-in isn’t waiting any more.');
    const b = req.body || {};
    run('UPDATE two_step_devices SET last_used = ? WHERE id = ?', Date.now(), d.id);
    if (b.deny || Number(b.pick) !== a.number) {
      a.status = 'denied';
      audit(req, 'auth.two_step_phone_denied', req.user.id, { phone: d.name, wrongNumber: !b.deny });
      return res.json({ ok: true, approved: false });
    }
    a.status = 'approved';
    audit(req, 'auth.two_step_phone_approved', req.user.id, { phone: d.name, where: a.where });
    res.json({ ok: true, approved: true });
  });

  // ---------- your own settings ----------
  app.get('/api/me/two-step', auth.requireUser, (req, res) => {
    const uid = req.user.id;
    res.json({ on: isOn(uid), app: appOn(uid), phones: phones(uid), backupLeft: backupLeft(uid), canUse: true,
      password: !isSsoOnly(uid), emailConfirm: isSsoOnly(uid) && canEmail() });
  });
  const limitSet = (req) => { if (!loginLimit('2stepset|' + req.user.id)) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.'); };
  app.post('/api/me/two-step/start', auth.requireUser, wrap(async (req, res) => {
    limitSet(req);
    if (appOn(req.user.id)) throw bad('Your authenticator app is already set up.');
    const ok = await confirmYou(req, req.body || {});
    if (ok !== true) return res.json(ok);
    const secret = base32(crypto.randomBytes(20));
    run('UPDATE users SET totp_pending = ? WHERE id = ?', lock.seal(secret), req.user.id);
    const label = encodeURIComponent(`${issuer()}:${req.user.email}`);
    const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer())}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_MS / 1000}`;
    res.json({ secret: secret.replace(/(.{4})/g, '$1 ').trim(), uri, qr: qrDataUrl(uri) });
  }));
  /** Two-step sign-in has gone on (it was off): everyone else signed in as this person signs in again, now with a second step. */
  function signOthersOut(req) {
    const keep = A.parseCookies(req.headers.cookie)[auth.COOKIE];
    run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', req.user.id, A.sha256(String(keep || '')));
  }
  app.post('/api/me/two-step/on', auth.requireUser, (req, res) => {
    limitSet(req);
    const u = one('SELECT totp_pending FROM users WHERE id = ?', req.user.id);
    const secret = u && u.totp_pending ? lock.open(u.totp_pending) : null;
    if (!secret) throw bad('Start again: the setup ran out.');
    const step = matchStep(secret, (req.body || {}).code);
    if (step === null) throw bad('That code doesn’t match. Type the 6 digits your app shows now.');
    const wasOn = isOn(req.user.id);
    run('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = ? WHERE id = ?', step, req.user.id);
    // backup codes come with the first way to sign in; someone adding the app to a phone they already use keeps theirs
    const codes = wasOn && backupLeft(req.user.id) > 0 ? null : saveBackupCodes(req.user.id);
    if (!wasOn) signOthersOut(req);
    audit(req, 'auth.two_step_on', req.user.id, { method: 'app' });
    res.json({ ok: true, backupCodes: codes });
  });
  // this browser (a phone with Nexa open, most often) becomes one that approves sign-ins; it keeps the key it gets back
  app.post('/api/me/two-step/phone', auth.requireUser, wrap(async (req, res) => {
    limitSet(req);
    const ok = await confirmYou(req, req.body || {});
    if (ok !== true) return res.json(ok);
    if (phones(req.user.id).length >= 10) throw bad('You have 10 phones that approve sign-ins. Remove one first.');
    const wasOn = isOn(req.user.id);
    const key = crypto.randomBytes(32).toString('base64url');
    const id = A.id('dev');
    const name = String((req.body || {}).name || '').trim().slice(0, 60) || deviceName(req.get('user-agent'));
    run('INSERT INTO two_step_devices (id, user_id, key_hash, name, created_at) VALUES (?,?,?,?,?)', id, req.user.id, A.sha256(key), name, Date.now());
    const codes = wasOn && backupLeft(req.user.id) > 0 ? null : saveBackupCodes(req.user.id);
    if (!wasOn) signOthersOut(req);
    audit(req, 'auth.two_step_on', req.user.id, { method: 'phone', phone: name });
    res.json({ ok: true, id, key, name, backupCodes: codes });
  }));
  app.delete('/api/me/two-step/phone/:id', auth.requireUser, (req, res) => {
    const d = one('SELECT * FROM two_step_devices WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
    if (!d) throw new HttpError(404, 'That phone isn’t on your list.');
    if (!appOn(req.user.id) && phones(req.user.id).length === 1) throw bad('This is your only way to finish signing in. To stop using two-step sign-in, choose Turn off.');
    run('DELETE FROM two_step_devices WHERE id = ?', d.id);
    audit(req, 'auth.two_step_phone_removed', req.user.id, { phone: d.name });
    res.json({ ok: true });
  });
  app.post('/api/me/two-step/off', auth.requireUser, wrap(async (req, res) => {
    limitSet(req);
    const b = req.body || {};
    if (!isOn(req.user.id)) return res.json({ ok: true });
    // a password if they have one, then proof of the second step: a code from the app, a backup code, or this phone's key
    if (!isSsoOnly(req.user.id)) await confirmYou(req, { password: b.password });
    const viaPhone = deviceFor(req.user.id, phoneKey(req));
    if (!viaPhone && !checkCode(req.user.id, b.code)) throw new HttpError(403, 'That code is wrong.');
    turnOff(req.user.id);
    audit(req, 'auth.two_step_off', req.user.id);
    res.json({ ok: true });
  }));
  app.post('/api/me/two-step/backup-codes', auth.requireUser, wrap(async (req, res) => {
    limitSet(req);
    if (!isOn(req.user.id)) throw bad('Turn on two-step sign-in first.');
    const ok = await confirmYou(req, req.body || {});
    if (ok !== true) return res.json(ok);
    const codes = saveBackupCodes(req.user.id);
    audit(req, 'auth.two_step_new_codes', req.user.id);
    res.json({ backupCodes: codes });
  }));
  function turnOff(uid) {
    tx(() => {
      run('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = ?', uid);
      run('DELETE FROM backup_codes WHERE user_id = ?', uid);
      run('DELETE FROM two_step_devices WHERE user_id = ?', uid);
    });
  }

  // ---------- an admin helps someone who lost their phone and their backup codes ----------
  app.post('/api/users/:id/two-step/off', auth.requireRole('admin'), (req, res) => {
    const target = one('SELECT * FROM users WHERE id = ?', req.params.id);
    if (!target) throw new HttpError(404, 'No such person.');
    if (target.id === req.user.id) throw bad('To turn off your own two-step sign-in, use Profile and password.');
    if (A.RANK[target.role] >= A.RANK.admin && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can turn this off for an admin or owner.');
    turnOff(target.id);
    auth.destroyUserSessions(target.id);
    audit(req, 'user.two_step_off', target.id);
    res.json({ ok: true });
  });

  return { startLogin, isOn, methods, pendingCookie, clearPending, pendingFor };
}

/** "ni***@gmail.com": enough to know which inbox to open, without showing the whole address to whoever typed the password. */
function maskEmail(e) {
  const [name, dom] = String(e || '').split('@');
  if (!dom) return '';
  return name.slice(0, Math.min(2, Math.max(1, name.length - 1))) + '***@' + dom;
}
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

module.exports = { attachTwoStep, maskEmail, totp, matchStep, base32, unbase32, locker, newBackupCodes, qrDataUrl, deviceName, STEP_MS };
