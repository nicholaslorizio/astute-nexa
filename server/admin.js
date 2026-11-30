'use strict';
// The admin page's own routes: what each role may do, pending invites, and a list of people for IT.
// Inviting, changing roles, turning accounts off and removing people use the routes in app.js and account.js.
const { PERMISSIONS, PERM_ROLES, POLICY_CHOICES } = require('./plan');

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // so a spreadsheet never runs it as a formula
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function attachAdmin({ store, auth, audit, HttpError, app, plan, isRemoved }) {
  // ---------- plan and policies ----------
  app.get('/api/plan', auth.requireUser, (req, res) => res.json({ ...plan.features(), policies: plan.policies() }));
  // Who can do what is free; the admin page uses /api/admin/permissions, and this older form still works.
  app.patch('/api/settings/policies', auth.requireRole('owner'), (req, res) => {
    const b = req.body || {};
    const changes = {};
    for (const k of Object.keys(POLICY_CHOICES)) if (b[k] !== undefined) changes[k] = b[k];
    let out;
    try { out = plan.setPolicies(changes); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    audit(req, 'settings.policies', null, changes);
    res.json({ policies: out });
  });

  const { one, all, run } = store;

  const pendingInvites = () => all('SELECT i.token_hash, i.email, i.role, i.created_at, i.expires_at, u.name AS by_name FROM invites i LEFT JOIN users u ON u.id = i.created_by WHERE i.used_at IS NULL AND i.expires_at > ? ORDER BY i.created_at DESC', Date.now())
    .map((i) => ({ id: i.token_hash.slice(0, 24), email: i.email, role: i.role, created_at: i.created_at, expires_at: i.expires_at, invited_by: i.by_name || null }));

  app.get('/api/admin/overview', auth.requireRole('admin'), (req, res) => {
    const people = all('SELECT role, status, email, name, title FROM users').filter((u) => !isRemoved(u));
    const count = (f) => people.filter(f).length;
    res.json({
      can_edit: req.user.role === 'owner',
      roles: PERM_ROLES,
      permissions: PERMISSIONS.map(({ key, label, help }) => ({ key, label, help })),
      matrix: plan.roleMatrix(),
      counts: {
        active: count((u) => u.status === 'active'), disabled: count((u) => u.status === 'disabled'),
        owner: count((u) => u.role === 'owner' && u.status === 'active'), admin: count((u) => u.role === 'admin' && u.status === 'active'),
        member: count((u) => u.role === 'member' && u.status === 'active'), guest: count((u) => u.role === 'guest' && u.status === 'active'),
      },
      invites: pendingInvites(),
    });
  });

  app.patch('/api/admin/permissions', auth.requireRole('owner'), (req, res) => {
    const b = (req.body && req.body.matrix) || req.body || {};
    let out;
    try { out = plan.setRoleMatrix(b); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    audit(req, 'settings.permissions', null, b);
    res.json({ matrix: out });
  });

  app.delete('/api/admin/invites/:id', auth.requireRole('admin'), (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f]{24}$/.test(id)) throw new HttpError(404, 'That invite is gone.');
    const inv = one("SELECT token_hash, email, role FROM invites WHERE substr(token_hash, 1, 24) = ? AND used_at IS NULL", id);
    if (!inv) throw new HttpError(404, 'That invite is gone.');
    if (inv.role === 'admin' && req.user.role !== 'owner') throw new HttpError(403, 'Only an owner can cancel an admin invite.');
    run('DELETE FROM invites WHERE token_hash = ?', inv.token_hash);
    audit(req, 'user.invite_cancelled', inv.email, { role: inv.role });
    res.json({ ok: true });
  });

  // Everyone in the workspace as a spreadsheet, for IT records and audits.
  app.get('/api/admin/people.csv', auth.requireRole('admin'), (req, res) => {
    const rows = all('SELECT name, email, role, title, status, created_at, last_login FROM users ORDER BY name COLLATE NOCASE').filter((u) => !isRemoved(u));
    const iso = (t) => (t ? new Date(t).toISOString() : '');
    const lines = [['Name', 'Email', 'Role', 'Title', 'Status', 'Joined', 'Last sign-in'].join(',')]
      .concat(rows.map((u) => [u.name, u.email, u.role, u.title || '', u.status, iso(u.created_at), iso(u.last_login)].map(csvCell).join(',')));
    audit(req, 'admin.people_exported', null, { people: rows.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="people.csv"');
    res.send('\ufeff' + lines.join('\r\n') + '\r\n');
  });
}

module.exports = { attachAdmin, csvCell };
