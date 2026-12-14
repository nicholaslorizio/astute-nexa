'use strict';
// Sign-in rules an owner or admin sets: two-step sign-in for everyone, and a new password for one person.
// Someone who still has a step to do is signed in, but can do only that step (and sign out) until it's done.
// AI agents acting for their person keep working: they use their own keys, not the person's password.
const A = require('./auth');

// what a signed-in person may still reach while they finish a step
const OPEN = [
  ['GET', /^\/api\/state$/], ['GET', /^\/api\/me$/], ['PATCH', /^\/api\/me$/], ['POST', /^\/api\/logout$/],
  ['GET', /^\/api\/me\/two-step$/], ['POST', /^\/api\/me\/two-step\/(start|on|phone)$/],
];

function attachSignInRules({ store, auth, audit, HttpError, app, twoStep, ssoRequired }) {
  const { one, all, run } = store;
  const cols = all('PRAGMA table_info(users)').map((c) => c.name);
  if (!cols.includes('must_new_password')) run('ALTER TABLE users ADD COLUMN must_new_password INTEGER NOT NULL DEFAULT 0');
  const bad = (m) => new HttpError(400, m);

  const twoStepRequired = () => (one("SELECT v FROM meta WHERE k = 'require_two_step'") || {}).v === '1';
  /** The step this person still has to do before using Nexa: 'password', 'two_step' or null. */
  function needs(user) {
    if (!user) return null;
    const u = one('SELECT id, email, role, pass_hash, must_new_password FROM users WHERE id = ?', user.id);
    if (!u || u.pass_hash === A.SSO_ONLY) return null; // Google, Apple or the company's sign-in asks for their own second step
    if (u.must_new_password) return 'password';
    if (twoStepRequired() && !twoStep.isOn(u.id) && !ssoRequired(u.email, u.role)) return 'two_step';
    return null;
  }
  const MESSAGE = {
    password: 'Set a new password first. An owner or admin of this workspace asked you to.',
    two_step: 'Turn on two-step sign-in first. This workspace needs it for everyone.',
  };

  // runs right after the session is read, before anything else can answer
  function gate(req, res, next) {
    if (!req.user || req.nexaAs || !req.path.startsWith('/api/')) return next();
    const step = needs(req.user);
    if (!step || OPEN.some(([m, re]) => m === req.method && re.test(req.path))) return next();
    res.status(403).json({ error: MESSAGE[step], sign_in_step: step });
  }

  /** Called when someone sets a new password themselves, by reset link or in their profile. */
  const passwordChanged = (uid) => run('UPDATE users SET must_new_password = 0 WHERE id = ?', uid);

  // an owner or admin makes someone pick a new password the next time they sign in, and signs them out everywhere now
  app.post('/api/users/:id/new-password', auth.requireRole('admin'), (req, res) => {
    const target = one('SELECT * FROM users WHERE id = ?', req.params.id);
    if (!target || String(target.email).endsWith('@removed.invalid')) throw new HttpError(404, 'No such person.');
    if (target.id === req.user.id) throw bad('To change your own password, use Your profile.');
    if (A.RANK[target.role] >= A.RANK.admin && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can do this for an admin or owner.');
    if (target.pass_hash === A.SSO_ONLY) throw bad(`${target.name} signs in with Google, Apple or your company’s sign-in, so their password is set there.`);
    run('UPDATE users SET must_new_password = 1 WHERE id = ?', target.id);
    auth.destroyUserSessions(target.id);
    audit(req, 'user.new_password_required', target.id);
    res.json({ ok: true });
  });

  // two-step sign-in for everyone: owners and admins can turn it on; only an owner can turn it off again
  app.get('/api/settings/two-step', auth.requireRole('admin'), (req, res) => {
    const people = all("SELECT id, email, pass_hash FROM users WHERE status = 'active'").filter((u) => !String(u.email).endsWith('@removed.invalid'));
    const without = people.filter((u) => u.pass_hash !== A.SSO_ONLY && !twoStep.isOn(u.id)).length;
    res.json({ required: twoStepRequired(), without, can_turn_off: req.user.role === 'owner' });
  });
  app.put('/api/settings/two-step', auth.requireRole('admin'), (req, res) => {
    const on = !!(req.body || {}).required;
    if (on === twoStepRequired()) return res.json({ ok: true, required: on });
    if (!on && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can stop requiring two-step sign-in.');
    if (on && !twoStep.isOn(req.user.id) && one('SELECT pass_hash FROM users WHERE id = ?', req.user.id).pass_hash !== A.SSO_ONLY) throw bad('Turn on your own two-step sign-in first: open your account menu and choose Two-step sign-in.');
    run("INSERT OR REPLACE INTO meta (k, v) VALUES ('require_two_step', ?)", on ? '1' : '0');
    audit(req, 'settings.two_step_required', null, { required: on });
    res.json({ ok: true, required: on });
  });

  return { gate, needs, passwordChanged, twoStepRequired };
}

module.exports = { attachSignInRules };
