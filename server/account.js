'use strict';
// Account basics: password reset links an admin makes (no email needed), removing a person,
// deleting your own account, and, on the online version, deleting a whole workspace.
const crypto = require('node:crypto');
const A = require('./auth');

const RESET_TTL_MS = 24 * 60 * 60 * 1000;
const SELF_RESET_TTL_MS = 60 * 60 * 1000; // a link someone asks for by email works for an hour
const forgotLimit = A.rateLimiter(3, 60 * 60 * 1000); // links to one address an hour
// A removed person's row stays so old chat messages keep a name, but nothing in it points to them any more.
const REMOVED_DOMAIN = '@removed.invalid';
const isRemoved = (u) => !!u && String(u.email || '').endsWith(REMOVED_DOMAIN);
const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function attachAccount({ store, auth, audit, HttpError, app, wrap, huddle, linkBase, workspaceName, loginLimit, deleteWorkspace, cloudName, onPaidPlan = () => false,
  twoStep = null, systemMail = null, canSend = null, publicUrl = '' }) {
  const { one, all, run, tx } = store;
  const bad = (m) => new HttpError(400, m);
  const activeOwners = () => one("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND status = 'active'").n;

  // Checks the person typed their password (people who only use Google or Apple have none, so they type their email).
  function confirmIdentity(userId, { password, confirm }) {
    const u = one('SELECT email, pass_hash FROM users WHERE id = ?', userId);
    if (u.pass_hash === A.SSO_ONLY) {
      if (String(confirm || '').trim().toLowerCase() !== u.email.toLowerCase()) throw new HttpError(403, 'Type your email to confirm.');
    } else if (!A.verifyPassword(String(password || ''), u.pass_hash)) throw new HttpError(403, 'Your password is wrong.');
  }

  /** Takes everything of one person out of the workspace. Their past chat messages stay, under "Former member". */
  function removePerson(uid) {
    tx(() => {
      // files other people keep inside this person's folders move to those people's top level, so they aren't lost
      for (let i = 0; i < 32; i++) {
        const r = run('UPDATE files SET parent_id = NULL WHERE owner_id != ? AND parent_id IN (SELECT id FROM files WHERE owner_id = ?)', uid, uid);
        if (!r.changes) break;
      }
      run('UPDATE messages SET file_id = NULL WHERE file_id IN (SELECT id FROM files WHERE owner_id = ?)', uid);
      run('DELETE FROM files WHERE owner_id = ?', uid);
      for (const sql of [
        'DELETE FROM sessions WHERE user_id = ?', 'DELETE FROM file_shares WHERE user_id = ?', 'DELETE FROM channel_members WHERE user_id = ?',
        'DELETE FROM reactions WHERE user_id = ?', 'DELETE FROM mail_boxes WHERE user_id = ?', 'DELETE FROM events WHERE owner_id = ?',
        'DELETE FROM event_attendees WHERE user_id = ?', 'DELETE FROM password_resets WHERE user_id = ?',
        'DELETE FROM app_passwords WHERE user_id = ?', 'DELETE FROM share_links WHERE created_by = ?',
        // their AI agent accounts go with them (their keys and sign-ins too), and so does their photo
        'DELETE FROM agents WHERE user_id = ?', 'DELETE FROM user_photos WHERE user_id = ?',
        // and the phones that approved their sign-ins, and their backup codes
        'DELETE FROM two_step_devices WHERE user_id = ?', 'DELETE FROM backup_codes WHERE user_id = ?',
      ]) run(sql, uid);
      run('UPDATE users SET totp_secret = NULL, totp_pending = NULL WHERE id = ?', uid);
      run("UPDATE mail_messages SET from_user = NULL, from_name = 'Former member' WHERE from_user = ?", uid);
      run("UPDATE users SET email = ?, name = 'Former member', title = '', pass_hash = ?, status = 'disabled', role = 'member', email_checked = 0 WHERE id = ?",
        'removed-' + uid + REMOVED_DOMAIN, A.SSO_ONLY, uid);
    });
    huddle.kick(uid);
  }

  // ---------- password reset links ----------
  app.post('/api/users/:id/reset-link', auth.requireRole('admin'), (req, res) => {
    const target = one('SELECT * FROM users WHERE id = ?', req.params.id);
    if (!target || isRemoved(target)) throw new HttpError(404, 'No such person.');
    if (A.RANK[target.role] >= A.RANK.admin && req.user.role !== 'owner' && target.id !== req.user.id) throw new HttpError(403, 'Only an owner can make a reset link for an admin or owner.');
    if (target.status !== 'active') throw bad('Turn this account back on first.');
    const token = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    tx(() => {
      run('DELETE FROM password_resets WHERE user_id = ?', target.id); // only the newest link works
      run('INSERT INTO password_resets (token_hash, user_id, created_by, created_at, expires_at) VALUES (?,?,?,?,?)', A.sha256(token), target.id, req.user.id, now, now + RESET_TTL_MS);
    });
    audit(req, 'user.reset_link_made', target.id);
    res.json({ path: `${linkBase}/#/reset/${token}`, email: target.email, name: target.name, expiresInHours: RESET_TTL_MS / 3600000 });
  });
  const liveReset = (token) => {
    const r = one('SELECT r.*, u.name, u.email, u.status FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?', A.sha256(String(token || '')));
    return r && !r.used_at && r.expires_at > Date.now() && r.status === 'active' ? r : null;
  };
  app.get('/api/reset/:token', (req, res) => {
    const r = liveReset(req.params.token);
    if (!r) return res.status(404).json({ error: 'This reset link is not valid any more. Ask an owner or admin of this workspace to reset your password.' });
    res.json({ name: r.name, email: r.email, workspace: workspaceName() });
  });
  app.post('/api/reset/:token', wrap(async (req, res) => {
    if (!loginLimit('reset|' + (req.ip || ''))) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
    const p = A.passwordProblem((req.body || {}).password); if (p) throw bad(p);
    const th = A.sha256(String(req.params.token || ''));
    let uid;
    tx(() => {
      const r = liveReset(req.params.token);
      if (!r) throw new HttpError(404, 'This reset link is not valid any more. Ask an owner or admin of this workspace to reset your password.');
      uid = r.user_id;
      const was = one('SELECT pass_hash, must_new_password FROM users WHERE id = ?', uid);
      if (was.must_new_password && A.verifyPassword(String(req.body.password), was.pass_hash)) throw bad('Pick a password that is different from your old one.');
      // a new password also finishes a password change an owner or admin asked for (server/sign-in-rules.js)
      run('UPDATE users SET pass_hash = ?, must_new_password = 0 WHERE id = ?', A.hashPassword(req.body.password), uid);
      run('UPDATE password_resets SET used_at = ? WHERE token_hash = ?', Date.now(), th);
      auth.destroyUserSessions(uid); // anyone signed in with the old password is signed out
    });
    req.user = { id: uid };
    audit(req, 'auth.password_reset', uid);
    // with two-step sign-in on, a new password alone doesn't sign anyone in: they sign in with it and their code
    if (twoStep && twoStep.isOn(uid)) return res.json({ ok: true, signIn: true });
    res.setHeader('Set-Cookie', auth.cookieFor(auth.createSession(uid, req.get('user-agent')), auth.SESSION_TTL_MS));
    res.json({ ok: true });
  }));

  // ---------- forgot password: a reset link by email ----------
  // The answer is the same whether or not the address has an account here, so it can't be used to find out who does.
  const canEmail = () => !!(systemMail && publicUrl && (!canSend || canSend()));
  app.post('/api/password/forgot', wrap(async (req, res) => {
    if (!canEmail()) throw new HttpError(400, 'This workspace can’t send email yet. Ask an owner or admin of this workspace to reset your password.');
    if (!loginLimit('forgot|' + (req.ip || ''))) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
    const email = String((req.body || {}).email || '').trim();
    if (!A.validEmail(email)) throw bad('Type the email you sign in with.');
    const sent = { ok: true, message: `If ${email} has an account here, a link to set a new password is on its way. It works for one hour.` };
    const u = one('SELECT id, email, name, status, pass_hash FROM users WHERE email = ?', email);
    if (!u || u.status !== 'active' || isRemoved(u) || u.pass_hash === A.SSO_ONLY || !forgotLimit(u.id)) return res.json(sent);
    const token = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    tx(() => {
      run('DELETE FROM password_resets WHERE user_id = ?', u.id); // only the newest link works
      run('INSERT INTO password_resets (token_hash, user_id, created_by, created_at, expires_at) VALUES (?,?,?,?,?)', A.sha256(token), u.id, u.id, now, now + SELF_RESET_TTL_MS);
    });
    const link = `${publicUrl}${linkBase}/#/reset/${token}`;
    const ws = escapeHtml(workspaceName());
    const first = escapeHtml(String(u.name).split(' ')[0] || 'there');
    // sent after the answer, so how long the answer takes doesn't show whether the address has an account
    const who = { user: { id: u.id }, ip: req.ip };
    setImmediate(async () => {
      try {
        const ok = await systemMail({ to: u.email, from: `${workspaceName()} on Astute Nexa`, subject: `Set a new password for ${workspaceName()}`,
          html: `<p>Hi ${first},</p><p>Someone asked to set a new password for your ${ws} account on Astute Nexa. To pick a new one, open this link. It works once, for one hour:</p>`
            + `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p><p>If this wasn’t you, ignore this email. Your password stays the same.</p>` });
        audit(who, ok ? 'auth.reset_emailed' : 'auth.reset_email_skipped', u.id);
      } catch (e) {
        try { audit(who, 'auth.reset_email_failed', u.id, { why: String(e && e.message).slice(0, 200) }); } catch { /* the workspace may be gone */ }
      }
    });
    res.json(sent);
  }));

  // ---------- an owner or admin resets someone's password ----------
  // One action: they're signed out everywhere now, and get back in by a link Nexa emails them (or the admin copies),
  // or by a temporary password the admin gives them. Either way they pick their own new password before anything else.
  // A sign-in email that lands in this same workspace's mail can't be read while signed out, so that one gets no email.
  function mailStaysInside(u) {
    const email = String(u.email || '').toLowerCase();
    if (u.domain_addr && String(u.domain_addr).toLowerCase() === email) return true;
    try { return !!one("SELECT 1 AS x FROM mail_domains WHERE domain = ? AND status = 'verified'", email.split('@').pop()); } catch { return false; } // no own domains here
  }
  function resetTarget(req) {
    const target = one('SELECT * FROM users WHERE id = ?', req.params.id);
    if (!target || isRemoved(target)) throw new HttpError(404, 'No such person.');
    if (target.id === req.user.id) throw bad('To change your own password, use Profile and password.');
    if (A.RANK[target.role] >= A.RANK.admin && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can reset the password of an admin or owner.');
    if (target.status !== 'active') throw bad('Turn this account back on first.');
    if (target.pass_hash === A.SSO_ONLY) throw bad(`${target.name} signs in with Google, Apple or your company’s sign-in, so their password is set there.`);
    return target;
  }
  const resetOptions = (t) => ({ name: t.name, email: t.email, can_email: canEmail() && !mailStaysInside(t), mail_inside: mailStaysInside(t), two_step: !!(twoStep && twoStep.isOn(t.id)) });
  app.get('/api/users/:id/reset-password', auth.requireRole('admin'), (req, res) => res.json(resetOptions(resetTarget(req))));
  app.post('/api/users/:id/reset-password', auth.requireRole('admin'), wrap(async (req, res) => {
    const t = resetTarget(req);
    const how = String((req.body || {}).how || '');
    if (!['email', 'link', 'temporary'].includes(how)) throw bad('Pick how they get back in: an emailed link, a link you send, or a temporary password.');
    const signOutAndAsk = () => { run('DELETE FROM password_resets WHERE user_id = ?', t.id); run('UPDATE users SET must_new_password = 1 WHERE id = ?', t.id); auth.destroyUserSessions(t.id); };
    if (how === 'temporary') {
      const pw = String((req.body || {}).password || '');
      const p = A.passwordProblem(pw); if (p) throw bad(p);
      tx(() => { signOutAndAsk(); run('UPDATE users SET pass_hash = ? WHERE id = ?', A.hashPassword(pw), t.id); });
      huddle.kick(t.id);
      audit(req, 'user.password_reset_by_admin', t.id, { how });
      return res.json({ ok: true, how, name: t.name, email: t.email });
    }
    if (how === 'email' && !resetOptions(t).can_email) {
      throw bad(mailStaysInside(t) ? `${t.name}’s email comes into Nexa, so they can’t read it while signed out. Give them a temporary password instead.` : 'This workspace can’t send email yet. Copy the link or give them a temporary password instead.');
    }
    const token = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    tx(() => {
      signOutAndAsk();
      run('INSERT INTO password_resets (token_hash, user_id, created_by, created_at, expires_at) VALUES (?,?,?,?,?)', A.sha256(token), t.id, req.user.id, now, now + RESET_TTL_MS);
    });
    huddle.kick(t.id);
    const path = `${linkBase}/#/reset/${token}`;
    let sent = false;
    if (how === 'email') {
      const link = `${publicUrl}${path}`;
      const ws = escapeHtml(workspaceName());
      const first = escapeHtml(String(t.name).split(' ')[0] || 'there');
      const by = escapeHtml(String((one('SELECT name FROM users WHERE id = ?', req.user.id) || {}).name || 'An admin'));
      try {
        sent = await systemMail({ to: t.email, from: `${workspaceName()} on Astute Nexa`, subject: `Set a new password for ${workspaceName()}`,
          html: `<p>Hi ${first},</p><p>${by} reset your password for ${ws} on Astute Nexa. To pick a new one, open this link. It works once, for ${RESET_TTL_MS / 3600000} hours:</p>`
            + `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p><p>If you didn’t expect this, tell ${by}.</p>` });
      } catch { sent = false; }
    }
    audit(req, 'user.password_reset_by_admin', t.id, { how, sent });
    res.json({ ok: true, how, sent, name: t.name, email: t.email, path, expiresInHours: RESET_TTL_MS / 3600000 });
  }));

  // ---------- removing a person, or yourself ----------
  app.delete('/api/users/:id', auth.requireRole('admin'), (req, res) => {
    const target = one('SELECT * FROM users WHERE id = ?', req.params.id);
    if (!target || isRemoved(target)) throw new HttpError(404, 'No such person.');
    if (target.id === req.user.id) throw bad('To delete your own account, use Profile and password.');
    if (A.RANK[target.role] >= A.RANK.admin && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can remove an admin or owner.');
    if (target.role === 'owner' && target.status === 'active' && activeOwners() <= 1) throw new HttpError(409, 'The workspace needs at least one owner.');
    removePerson(target.id);
    audit(req, 'user.removed', target.id);
    res.json({ ok: true });
  });
  app.delete('/api/me', auth.requireUser, (req, res) => {
    if (!loginLimit('medel|' + req.user.id)) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
    confirmIdentity(req.user.id, req.body || {});
    if (req.user.role === 'owner' && activeOwners() <= 1) {
      throw new HttpError(409, deleteWorkspace ? 'You are the only owner. Make someone else an owner first, or delete the whole workspace.' : 'You are the only owner. Make someone else an owner first.');
    }
    removePerson(req.user.id);
    audit(req, 'user.deleted_self', req.user.id);
    res.setHeader('Set-Cookie', auth.cookieFor('', 0));
    res.json({ ok: true });
  });

  // ---------- deleting the whole workspace (online version only) ----------
  app.post('/api/workspace/delete', auth.requireRole('owner'), (req, res) => {
    if (!deleteWorkspace) throw new HttpError(404, 'Not found.');
    const b = req.body || {};
    if (!loginLimit('wsdel|' + req.user.id)) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
    if (String(b.name || '').trim().toLowerCase() !== cloudName) throw bad(`Type ${cloudName} to confirm.`);
    confirmIdentity(req.user.id, b);
    // a paid workspace keeps a Stripe subscription; deleting the workspace first would leave the card being charged
    if (onPaidPlan()) throw new HttpError(409, 'This workspace is on Pro. Cancel Pro from Manage billing on People first, so the card stops being charged, then delete the workspace.');
    const cookies = deleteWorkspace(res); // the host removes it once this answer has gone out
    res.setHeader('Set-Cookie', [auth.cookieFor('', 0), ...[].concat(cookies || [])]);
    res.json({ ok: true });
  });

  return { isRemoved, removePerson, canEmail };
}

module.exports = { attachAccount, isRemoved, REMOVED_DOMAIN };
