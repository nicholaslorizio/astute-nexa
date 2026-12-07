'use strict';
// Two-step sign-in with an authenticator app (TOTP, RFC 6238), and one-time backup codes for a lost phone.
// People who sign in with Google, Apple or the workspace's own single sign-on get their second step there.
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

function attachTwoStep({ store, auth, audit, HttpError, app, wrap, loginLimit, secretKey, issuer = () => 'Astute Nexa' }) {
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
  const lock = locker(secretKey);
  const bad = (m) => new HttpError(400, m);
  const tickets = new Map(); // hash of ticket -> { uid, exp, tries }

  const isOn = (uid) => !!(one('SELECT totp_secret FROM users WHERE id = ?', uid) || {}).totp_secret;
  const backupLeft = (uid) => one('SELECT COUNT(*) AS n FROM backup_codes WHERE user_id = ? AND used_at IS NULL', uid).n;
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
    if (!u || !u.totp_secret) return false;
    const secret = lock.open(u.totp_secret);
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
  function needPassword(uid, password) {
    const u = one('SELECT pass_hash FROM users WHERE id = ?', uid);
    if (u.pass_hash === A.SSO_ONLY) throw bad('You sign in with Google, Apple or your company’s sign-in, so turn on two-step sign-in there.');
    if (!A.verifyPassword(String(password || ''), u.pass_hash)) throw new HttpError(403, 'Your password is wrong.');
  }

  // ---------- at sign-in ----------
  /** Called once the password is right. Returns a ticket when the person still has to type a code, or null. */
  function startLogin(uid) {
    if (!isOn(uid)) return null;
    const now = Date.now();
    if (tickets.size > 5000) for (const [k, t] of tickets) if (t.exp < now) tickets.delete(k);
    const ticket = crypto.randomBytes(24).toString('base64url');
    tickets.set(A.sha256(ticket), { uid, exp: now + TICKET_MS, tries: 0 });
    return ticket;
  }
  app.post('/api/login/two-step', wrap(async (req, res) => {
    const { ticket, code } = req.body || {};
    const key = A.sha256(String(ticket || ''));
    const t = tickets.get(key);
    if (!t || t.exp < Date.now()) { tickets.delete(key); throw new HttpError(401, 'That took too long. Sign in again.'); }
    if (!loginLimit('2step|' + t.uid) || ++t.tries > 5) { tickets.delete(key); throw new HttpError(429, 'Too many wrong codes. Sign in again in 15 minutes.'); }
    const how = checkCode(t.uid, code);
    if (!how) {
      req.user = { id: t.uid };
      audit(req, 'auth.two_step_failed', t.uid);
      throw new HttpError(401, 'That code is wrong. Check the time on your phone, or use a backup code.');
    }
    tickets.delete(key);
    const u = one('SELECT * FROM users WHERE id = ?', t.uid);
    if (!u || u.status !== 'active') throw new HttpError(401, 'Sign in again.');
    req.user = u;
    audit(req, 'auth.login', u.id, { two_step: how });
    res.setHeader('Set-Cookie', auth.cookieFor(auth.createSession(u.id, req.get('user-agent')), auth.SESSION_TTL_MS));
    const left = how === 'backup' ? backupLeft(u.id) : null;
    res.json({ ok: true, backupLeft: left });
  }));

  // ---------- your own settings ----------
  app.get('/api/me/two-step', auth.requireUser, (req, res) => {
    const u = one('SELECT pass_hash FROM users WHERE id = ?', req.user.id);
    res.json({ on: isOn(req.user.id), backupLeft: backupLeft(req.user.id), canUse: u.pass_hash !== A.SSO_ONLY });
  });
  app.post('/api/me/two-step/start', auth.requireUser, (req, res) => {
    if (!loginLimit('2stepset|' + req.user.id)) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
    needPassword(req.user.id, (req.body || {}).password);
    if (isOn(req.user.id)) throw bad('Two-step sign-in is already on.');
    const secret = base32(crypto.randomBytes(20));
    run('UPDATE users SET totp_pending = ? WHERE id = ?', lock.seal(secret), req.user.id);
    const label = encodeURIComponent(`${issuer()}:${req.user.email}`);
    const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer())}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_MS / 1000}`;
    res.json({ secret: secret.replace(/(.{4})/g, '$1 ').trim(), uri });
  });
  app.post('/api/me/two-step/on', auth.requireUser, (req, res) => {
    if (!loginLimit('2stepset|' + req.user.id)) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
    const u = one('SELECT totp_pending FROM users WHERE id = ?', req.user.id);
    const secret = u && u.totp_pending ? lock.open(u.totp_pending) : null;
    if (!secret) throw bad('Start again: the setup ran out.');
    const step = matchStep(secret, (req.body || {}).code);
    if (step === null) throw bad('That code doesn’t match. Type the 6 digits your app shows now.');
    run('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = ? WHERE id = ?', step, req.user.id);
    const codes = saveBackupCodes(req.user.id);
    // everyone else signed in as this person has to sign in again, now with a code
    const keep = A.parseCookies(req.headers.cookie)[auth.COOKIE];
    run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', req.user.id, A.sha256(String(keep || '')));
    audit(req, 'auth.two_step_on', req.user.id);
    res.json({ ok: true, backupCodes: codes });
  });
  app.post('/api/me/two-step/off', auth.requireUser, (req, res) => {
    if (!loginLimit('2stepset|' + req.user.id)) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
    const b = req.body || {};
    needPassword(req.user.id, b.password);
    if (!isOn(req.user.id)) return res.json({ ok: true });
    if (!checkCode(req.user.id, b.code)) throw new HttpError(403, 'That code is wrong.');
    turnOff(req.user.id);
    audit(req, 'auth.two_step_off', req.user.id);
    res.json({ ok: true });
  });
  app.post('/api/me/two-step/backup-codes', auth.requireUser, (req, res) => {
    if (!loginLimit('2stepset|' + req.user.id)) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
    needPassword(req.user.id, (req.body || {}).password);
    if (!isOn(req.user.id)) throw bad('Turn on two-step sign-in first.');
    const codes = saveBackupCodes(req.user.id);
    audit(req, 'auth.two_step_new_codes', req.user.id);
    res.json({ backupCodes: codes });
  });
  function turnOff(uid) {
    tx(() => {
      run('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = ?', uid);
      run('DELETE FROM backup_codes WHERE user_id = ?', uid);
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

  return { startLogin, isOn };
}

module.exports = { attachTwoStep, totp, matchStep, base32, unbase32, locker, newBackupCodes, STEP_MS };
