'use strict';
// Approve-first admin. Changes to the people in a workspace can be proposed, never made, by two sources:
//  - an AI agent account, through its MCP tools: invite someone, change a role, turn an account off or back on, or edit a
//    name or job title. It can only propose what its person could do themselves, checked when it proposes and again on approval.
//  - Nexa itself, from red-flag checks (server-side, on admins' visits to the queue or when they ask): inactive people and
//    agents, agents whose person is turned off, more admins than the workspace allows, unusual agent activity, and invites
//    left unaccepted. Admins set the thresholds.
// Every proposal waits in a queue on the People page until an owner or admin approves or rejects it, and expires after 7 days.
// Approving runs the change through Nexa's own routes as the person approving, so the same rules, limits, seat confirmation
// and activity log apply as when they make the change by hand. Nothing here applies a change on its own, and no agent can
// approve: these routes refuse any request an agent makes, and the agent's tools have no way to approve.
const A = require('./auth');
const { makeInject } = require('./mcp');

const TTL_MS = 7 * 86400000;
const DAY = 86400000;
const MAX_OPEN_PER_AGENT = 20;

// Red-flag thresholds an admin can change. Invite links expire after 7 days, so a stale invite is flagged before then.
const FLAG_DEFAULTS = { enabled: true, inactive_days: 30, max_admins: 3, spike_per_hour: 100, new_files_per_day: 25, stale_invite_days: 5 };
const FLAG_LIMITS = { inactive_days: [7, 365], max_admins: [1, 100], spike_per_hour: [10, 10000], new_files_per_day: [5, 10000], stale_invite_days: [1, 6] };
const SCAN_EVERY_MS = 10 * 60 * 1000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS admin_proposals (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'agent' CHECK (source IN ('agent','nexa')),
  kind TEXT NOT NULL CHECK (kind IN ('invite','person','agent','cancel_invite')),
  target_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  target_agent_id TEXT,
  email TEXT,
  changes TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  flag TEXT,
  flag_key TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  agent_name TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved','rejected','expired')),
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at INTEGER,
  note TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_proposals_status ON admin_proposals(status, created_at);
CREATE INDEX IF NOT EXISTS admin_proposals_flag ON admin_proposals(flag_key);
-- which files each agent has opened or worked on, for the "outside its usual area" check
CREATE TABLE IF NOT EXISTS agent_file_touches (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, file_id)
);
`;

const FLAG_NAMES = {
  inactive_person: 'Inactive person', inactive_agent: 'Inactive agent', orphaned_agent: 'Agent without an active person',
  too_many_admins: 'More admins than the limit', agent_spike: 'Unusual agent activity', agent_new_area: 'Unusual agent activity',
  stale_invite: 'Invite not accepted',
};
const counted = (role, status) => status === 'active' && role !== 'guest';
const an = (role) => (role === 'admin' || role === 'owner' ? 'an ' : 'a ') + role;

function attachProposals({ store, auth, audit, HttpError, app, wrap, plan, seats, isRemoved, plainText, getMeta, setMeta }) {
  const { one, all, run, tx } = store;
  store.db.exec(SCHEMA);
  const inject = makeInject(app);

  const expireOld = () => run("UPDATE admin_proposals SET status = 'expired', decided_at = expires_at WHERE status = 'open' AND expires_at <= ?", Date.now());
  const nameOf = (uid) => { const u = uid && one('SELECT name FROM users WHERE id = ?', uid); return u ? u.name : 'a former member'; };
  const agentRow = (id) => (id ? one('SELECT g.*, u.name AS user_name, u.status AS user_status FROM agents g JOIN users u ON u.id = g.user_id WHERE g.id = ?', id) : null);

  // ---------- red-flag settings ----------
  function flagSettings() {
    let s = {};
    try { s = JSON.parse(getMeta('red_flags') || '{}'); } catch { /* defaults */ }
    return { ...FLAG_DEFAULTS, ...s };
  }

  /**
   * Throws when an agent's person could not make this change themselves. Checked when the agent proposes and again on
   * approval, since the person's role may have changed. The approver's own rights are checked by the route that applies it.
   */
  function checkPersonMay(person, p) {
    if (p.kind === 'invite') {
      const role = p.changes.role;
      if (!plan.allows('invite', person)) throw new HttpError(403, `${person.name} is not allowed to invite people to this workspace, so their agent can't propose it.`);
      if (role === 'admin' && person.role !== 'owner') throw new HttpError(403, `Only an owner can invite admins, and ${person.name} is not one.`);
      if (person.role === 'member' && !['member', 'guest'].includes(role)) throw new HttpError(403, 'Members can only invite members and guests.');
      if (person.role === 'guest' && role !== 'guest') throw new HttpError(403, 'Guests can only invite other guests.');
      return;
    }
    if (A.RANK[person.role] < A.RANK.admin) throw new HttpError(403, `Only owners and admins can change people, and ${person.name} is ${an(person.role)}, so their agent can't propose it.`);
    const target = one('SELECT * FROM users WHERE id = ?', p.target_user_id);
    if (!target || isRemoved(target)) throw new HttpError(404, 'That person is no longer in the workspace.');
    if (target.role === 'owner' && person.role !== 'owner') throw new HttpError(403, `Only an owner can change an owner, and ${person.name} is not one.`);
    if (['owner', 'admin'].includes(p.changes.role) && person.role !== 'owner') throw new HttpError(403, `Only an owner can grant admin or owner, and ${person.name} is not one.`);
    if (p.changes.status === 'disabled' && target.id === person.id) throw new HttpError(400, 'An agent can\'t propose turning off its own person\'s account.');
  }

  function summarize(r, to) {
    if (r.kind === 'invite') return `Invite ${to.email} as ${an(to.role)}`;
    if (r.kind === 'cancel_invite') return `Cancel the invite for ${to.email}`;
    if (r.kind === 'agent') { const a = agentRow(r.target_agent_id); const n = a ? a.name : to.agent_name || 'an AI agent'; return to.remove ? `Remove ${n}` : `Pause ${n}`; }
    const who = nameOf(r.target_user_id);
    const parts = [];
    if (to.role) parts.push(`make ${who} ${an(to.role)}`);
    if (to.status) parts.push(to.status === 'disabled' ? `turn off ${who}'s account` : `turn ${who}'s account back on`);
    if (to.name !== undefined) parts.push(`rename ${who} to ${to.name}`);
    if (to.title !== undefined) parts.push(to.title ? `set ${who}'s job title to ${to.title}` : `clear ${who}'s job title`);
    const s = parts.join(', ');
    return s[0].toUpperCase() + s.slice(1);
  }

  function insert(p) {
    const id = A.id('ap');
    const now = Date.now();
    run(`INSERT INTO admin_proposals (id, source, kind, target_user_id, target_agent_id, email, changes, reason, flag, flag_key, user_id, agent_id, agent_name, created_at, expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, p.source, p.kind, p.target_user_id || null, p.target_agent_id || null, p.email || null,
    JSON.stringify({ to: p.changes, from: p.before || null }), p.reason, p.flag || null, p.flag_key || null, p.user_id || null, p.agent_id || null, p.agent_name || null, now, now + TTL_MS);
    return { id, created_at: now, expires_at: now + TTL_MS };
  }

  // ---------- proposals from an agent (called by its tools in server/mcp.js) ----------
  /** user is the agent's person as server/mcp.js sees them: user.agent holds the agent's id and name. */
  function propose(user, kind, args) {
    if (!user.agent) throw new Error('Only an AI agent account proposes changes.');
    expireOld();
    const open = one("SELECT COUNT(*) AS n FROM admin_proposals WHERE agent_id = ? AND status = 'open'", user.agent.id).n;
    if (open >= MAX_OPEN_PER_AGENT) throw new Error(`${MAX_OPEN_PER_AGENT} of this agent's proposals are already waiting. Ask an owner or admin to review them first.`);
    const reason = plainText(String(args.reason || ''), 300).trim();
    if (!reason) throw new Error('Say in one line why this change is needed (reason).');
    const p = { source: 'agent', kind, changes: {}, reason, user_id: user.id, agent_id: user.agent.id, agent_name: user.agent.name };
    if (kind === 'invite') {
      const email = String(args.email || '').trim();
      if (!A.validEmail(email)) throw new Error('Give a valid email.');
      const role = args.role || 'member';
      if (!['admin', 'member', 'guest'].includes(role)) throw new Error('role must be admin, member or guest.');
      if (one('SELECT id FROM users WHERE lower(email) = lower(?)', email)) throw new Error('That person already has an account.');
      if (one("SELECT id FROM admin_proposals WHERE kind = 'invite' AND status = 'open' AND lower(email) = lower(?)", email)) throw new Error('An invite for that email is already waiting for approval.');
      p.email = email; p.changes = { email, role };
    } else {
      const target = one('SELECT * FROM users WHERE id = ?', String(args.user_id || ''));
      if (!target || isRemoved(target)) throw new Error('No such person. Find their id with list_people.');
      p.target_user_id = target.id;
      // some assistants send every optional field, empty when unused
      const given = (v) => v !== undefined && v !== null && String(v).trim() !== '';
      if (given(args.role)) { if (!A.ROLES.includes(args.role)) throw new Error('role must be owner, admin, member or guest.'); if (args.role !== target.role) p.changes.role = args.role; }
      if (given(args.status)) { if (!['active', 'disabled'].includes(args.status)) throw new Error('status must be active or disabled.'); if (args.status !== target.status) p.changes.status = args.status; }
      if (given(args.name)) { const n = plainText(String(args.name), 80).trim(); if (!n) throw new Error('A name can\'t be empty.'); if (n !== target.name) p.changes.name = n; }
      if (given(args.title)) { const t = plainText(String(args.title), 80).trim(); if (t !== (target.title || '')) p.changes.title = t; }
      if (!Object.keys(p.changes).length) throw new Error(`Nothing would change: ${target.name} already has those details.`);
      p.before = Object.fromEntries(Object.keys(p.changes).map((k) => [k, target[k] ?? '']));
    }
    try { checkPersonMay(user, p); } catch (e) { throw new Error(e.message); }
    const made = insert(p);
    const summary = summarize(p, p.changes);
    audit({ user, ip: null }, 'admin_proposal.created', made.id, { kind, summary, agent: user.agent.id, agent_name: user.agent.name });
    return { id: made.id, summary, expires_at: made.expires_at };
  }

  // ---------- proposals from Nexa's red-flag checks ----------
  let lastScan = 0;
  /** Looks for red flags and proposes a fix for each new one. Returns how many proposals it added. Never changes anything else. */
  function scan({ force = false } = {}) {
    const s = flagSettings();
    if (!s.enabled) return 0;
    const now = Date.now();
    if (!force && now - lastScan < SCAN_EVERY_MS) return 0;
    lastScan = now;
    expireOld();
    let added = 0;
    // one open proposal per flag, and none again for 30 days after an admin rejected it
    // add() is true when the flag has an open proposal now, so an agent gets one pause proposal, not one per flag
    const add = (p) => {
      if (one("SELECT 1 FROM admin_proposals WHERE flag_key = ? AND status = 'open'", p.flag_key)) return true;
      if (one("SELECT 1 FROM admin_proposals WHERE flag_key = ? AND status = 'rejected' AND decided_at > ?", p.flag_key, now - 30 * DAY)) return false;
      insert({ source: 'nexa', ...p }); added++; return true;
    };
    const cutoff = now - s.inactive_days * DAY;

    tx(() => {
      // inactive people: no sign-in and nothing they did in the activity log or chat for inactive_days. Owners are left alone.
      for (const u of all("SELECT * FROM users WHERE status = 'active' AND role != 'owner' AND created_at < ?", cutoff)) {
        if (isRemoved(u)) continue;
        let lastSeen = Math.max(u.last_login || 0, u.created_at || 0);
        const a = one("SELECT MAX(at) AS t FROM audit WHERE user_id = ? AND NOT (json_valid(detail) AND json_extract(detail, '$.agent') IS NOT NULL)", u.id);
        lastSeen = Math.max(lastSeen, (a && a.t) || 0);
        try { const m = one('SELECT MAX(created_at) AS t FROM messages WHERE user_id = ?', u.id); lastSeen = Math.max(lastSeen, (m && m.t) || 0); } catch { /* no chat table */ }
        if (lastSeen >= cutoff) continue;
        const days = Math.floor((now - lastSeen) / DAY);
        add({ kind: 'person', target_user_id: u.id, changes: { status: 'disabled' }, before: { status: 'active' }, flag: 'inactive_person', flag_key: 'inactive_person:' + u.id,
          reason: `${u.name} hasn't signed in or done anything in ${days} days. Turning the account off ${counted(u.role, u.status) ? 'frees their seat and ' : ''}stops anyone using it; it can be turned back on any time.` });
      }
      for (const g of all("SELECT g.*, u.name AS user_name, u.status AS user_status FROM agents g JOIN users u ON u.id = g.user_id WHERE g.status = 'active'")) {
        // agents whose person is turned off: they can't work, and nobody is looking after them
        if (g.user_status !== 'active') {
          add({ kind: 'agent', target_agent_id: g.id, changes: { remove: true, agent_name: g.name }, flag: 'orphaned_agent', flag_key: 'orphaned_agent:' + g.id,
            reason: `${g.name} belongs to ${g.user_name}, whose account is turned off. Removing it ends its keys and sign-ins; ${g.user_name} can connect it again later.` });
          continue;
        }
        // inactive agents
        const used = g.last_used || g.created_at;
        if (used < cutoff) {
          add({ kind: 'agent', target_agent_id: g.id, changes: { status: 'paused', agent_name: g.name }, flag: 'inactive_agent', flag_key: 'inactive_agent:' + g.id,
            reason: `${g.name} hasn't been used in ${Math.floor((now - used) / DAY)} days. Pausing it frees its seat; ${g.user_name} or an admin can turn it back on.` });
          continue;
        }
        // unusual activity: a burst of changes in the last hour, well above its usual rate
        const hour = one("SELECT COUNT(*) AS n FROM audit WHERE at > ? AND json_valid(detail) AND json_extract(detail, '$.agent') = ?", now - 3600000, g.id).n;
        const week = one("SELECT COUNT(*) AS n FROM audit WHERE at > ? AND at <= ? AND json_valid(detail) AND json_extract(detail, '$.agent') = ?", now - 7 * DAY, now - 3600000, g.id).n;
        if (hour >= s.spike_per_hour && hour > 5 * (week / (7 * 24))) {
          if (add({ kind: 'agent', target_agent_id: g.id, changes: { status: 'paused', agent_name: g.name }, flag: 'agent_spike', flag_key: `agent_spike:${g.id}:${Math.floor(now / DAY)}`,
            reason: `${g.name} made ${hour} changes in the last hour, far above its usual rate. Pausing it stops it while ${g.user_name} checks what it is doing.` })) continue;
        }
        // unusual activity: in the last day it opened or worked on many files it never touched before (it needs a week of history first)
        if (g.created_at < now - 7 * DAY) {
          const fresh = one('SELECT COUNT(*) AS n FROM agent_file_touches WHERE agent_id = ? AND first_at > ?', g.id, now - DAY).n;
          if (fresh >= s.new_files_per_day) {
            add({ kind: 'agent', target_agent_id: g.id, changes: { status: 'paused', agent_name: g.name }, flag: 'agent_new_area', flag_key: `agent_new_area:${g.id}:${Math.floor(now / DAY)}`,
              reason: `${g.name} opened or worked on ${fresh} files in the last day that it had never touched before, outside its usual area. Pausing it stops it while ${g.user_name} checks.` });
          }
        }
      }
      // too many admins: propose making the least recently active admin a member (owners are never proposed)
      const admins = all("SELECT * FROM users WHERE status = 'active' AND role IN ('owner','admin')").filter((u) => !isRemoved(u));
      if (admins.length > s.max_admins) {
        const pick = admins.filter((u) => u.role === 'admin').sort((a, b) => (a.last_login || a.created_at) - (b.last_login || b.created_at))[0];
        if (pick && !one("SELECT 1 FROM admin_proposals WHERE flag = 'too_many_admins' AND status = 'open'")) {
          add({ kind: 'person', target_user_id: pick.id, changes: { role: 'member' }, before: { role: 'admin' }, flag: 'too_many_admins', flag_key: 'too_many_admins:' + pick.id,
            reason: `The workspace has ${admins.length} owners and admins, more than its limit of ${s.max_admins}. ${pick.name} is the admin who signed in least recently. As a member they keep their files and chats.` });
        }
      }
      // invites left unaccepted
      for (const i of all('SELECT * FROM invites WHERE used_at IS NULL AND expires_at > ? AND created_at < ?', now, now - s.stale_invite_days * DAY)) {
        const iid = i.token_hash.slice(0, 24);
        add({ kind: 'cancel_invite', email: i.email, changes: { email: i.email, role: i.role, invite_id: iid }, flag: 'stale_invite', flag_key: 'stale_invite:' + iid,
          reason: `The invite for ${i.email} (${an(i.role)}) hasn't been accepted in ${Math.floor((now - i.created_at) / DAY)} days. Cancelling it means the link can't be used by anyone who finds it.` });
      }
    });
    if (added) audit({ user: null, ip: null }, 'admin_proposal.flagged', null, { added });
    return added;
  }

  /** Called by the MCP tools when an agent reads or works on a file. */
  function touch(agentId, fileId) {
    if (!agentId || !fileId) return;
    const now = Date.now();
    try { run('INSERT INTO agent_file_touches (agent_id, file_id, first_at, last_at) VALUES (?,?,?,?) ON CONFLICT(agent_id, file_id) DO UPDATE SET last_at = excluded.last_at', agentId, String(fileId), now, now); } catch { /* best effort */ }
  }

  function shape(r) {
    const c = JSON.parse(r.changes);
    const agent = r.agent_id && one('SELECT id, name, status, photo_v FROM agents WHERE id = ?', r.agent_id);
    return {
      id: r.id, source: r.source, kind: r.kind, status: r.status, summary: summarize(r, c.to), reason: r.reason,
      flag: r.flag ? { key: r.flag, label: FLAG_NAMES[r.flag] || r.flag } : null,
      changes: c.to, before: c.from, person: r.target_user_id ? { id: r.target_user_id, name: nameOf(r.target_user_id) } : null,
      agent: r.source === 'agent' ? { id: r.agent_id, name: r.agent_name, photo_v: agent ? agent.photo_v : null, removed: !agent, paused: !!agent && agent.status !== 'active' } : null,
      for_user: r.user_id ? { id: r.user_id, name: nameOf(r.user_id) } : null,
      created_at: r.created_at, expires_at: r.expires_at, decided_at: r.decided_at, decided_by: r.decided_by ? nameOf(r.decided_by) : null, note: r.note || null,
    };
  }
  /** What an agent sees of its own proposals. */
  function listForAgent(user) {
    expireOld();
    return all('SELECT * FROM admin_proposals WHERE agent_id = ? ORDER BY created_at DESC LIMIT 50', user.agent ? user.agent.id : '').map(shape);
  }

  // ---------- the approval queue (owners and admins, people only) ----------
  // An agent's requests run as its person, so an admin's agent would pass requireRole. These routes refuse agents.
  const humansOnly = (req) => { if (req.nexaAs) throw new HttpError(403, 'Only a person can review proposed changes.'); };

  app.get('/api/admin/proposals', auth.requireRole('admin'), (req, res) => {
    humansOnly(req);
    try { scan(); } catch { /* the queue still shows */ }
    expireOld();
    res.json({
      open: all("SELECT * FROM admin_proposals WHERE status = 'open' ORDER BY created_at").map(shape),
      recent: all("SELECT * FROM admin_proposals WHERE status != 'open' AND decided_at > ? ORDER BY decided_at DESC LIMIT 20", Date.now() - 30 * DAY).map(shape),
      red_flags: flagSettings(), limits: FLAG_LIMITS,
    });
  });
  app.post('/api/admin/proposals/scan', auth.requireRole('admin'), (req, res) => {
    humansOnly(req);
    res.json({ added: scan({ force: true }) });
  });
  app.patch('/api/admin/red-flags', auth.requireRole('admin'), (req, res) => {
    humansOnly(req);
    const b = req.body || {};
    const s = flagSettings();
    if (b.enabled !== undefined) s.enabled = !!b.enabled;
    for (const [k, [lo, hi]] of Object.entries(FLAG_LIMITS)) {
      if (b[k] === undefined) continue;
      const v = Math.floor(+b[k]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new HttpError(400, `${k.replace(/_/g, ' ')} must be from ${lo} to ${hi}.`);
      s[k] = v;
    }
    setMeta('red_flags', JSON.stringify(s));
    audit(req, 'settings.red_flags', null, s);
    res.json({ red_flags: s });
  });

  function openProposal(id) {
    expireOld();
    const r = one('SELECT * FROM admin_proposals WHERE id = ?', String(id));
    if (!r) throw new HttpError(404, 'No such proposal.');
    if (r.status === 'expired') throw new HttpError(409, 'This proposal expired after 7 days.');
    if (r.status !== 'open') throw new HttpError(409, `This proposal was already ${r.status}.`);
    return r;
  }
  function decide(r, req, status, note) {
    const done = run("UPDATE admin_proposals SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'open'", status, req.user.id, Date.now(), note || null, r.id);
    if (!done.changes) throw new HttpError(409, 'Someone else decided this proposal a moment ago.');
    const s = shape({ ...r, status, decided_by: req.user.id, decided_at: Date.now(), note });
    audit(req, 'admin_proposal.' + status, r.id, { kind: r.kind, summary: s.summary, source: r.source, ...(r.flag ? { flag: r.flag } : {}),
      ...(r.agent_name ? { proposed_by_agent: r.agent_name } : {}), ...(note ? { note } : {}) });
    return s;
  }

  app.post('/api/admin/proposals/:id/approve', auth.requireRole('admin'), wrap(async (req, res) => {
    humansOnly(req);
    const r = openProposal(req.params.id);
    const c = JSON.parse(r.changes).to;
    if (r.source === 'agent') {
      // the agent and its person must still be able to propose this
      const agent = r.agent_id && one('SELECT status FROM agents WHERE id = ?', r.agent_id);
      if (!agent) throw new HttpError(409, 'The agent that proposed this was removed. Reject it, or make the change yourself.');
      if (agent.status !== 'active') throw new HttpError(409, `${r.agent_name} is paused. Turn it back on to approve its proposals, or reject this one.`);
      const person = one('SELECT * FROM users WHERE id = ?', r.user_id);
      if (!person || person.status !== 'active') throw new HttpError(409, 'The person this agent works for is turned off or removed. Reject it, or make the change yourself.');
      try { checkPersonMay(person, { kind: r.kind, changes: c, target_user_id: r.target_user_id }); } catch (e) { throw new HttpError(409, 'This can\'t be approved any more: ' + e.message); }
    }

    // On per-seat Pro, a change that adds a seat waits for the approver to confirm the new count and total, as elsewhere.
    let addsSeat = false;
    if (r.kind === 'invite') addsSeat = c.role !== 'guest';
    else if (r.kind === 'person') {
      const t = one('SELECT role, status FROM users WHERE id = ?', r.target_user_id);
      addsSeat = !!t && !counted(t.role, t.status) && counted(c.role ?? t.role, c.status ?? t.status);
    }
    const confirmed = (req.body || {}).confirm_seat === true;
    const S = seats();
    // seats up to an Enterprise workspace's bought count cost nothing more, so they need no confirm
    if (addsSeat && S && S.perSeat() && !confirmed && S.counts().total + 1 > (S.committed ? S.committed() : 0)) {
      const p = S.price() || {};
      const n = S.counts().total + 1;
      return res.status(409).json({ error: 'This adds a Pro seat. Confirm the new total to go on.',
        seat_confirm: { seats: n, cents: p.cents ?? null, total_cents: p.cents ? p.cents * n : null, interval: p.interval || 'month' } });
    }

    // apply it through Nexa's own routes, as the person approving
    let out;
    if (r.kind === 'invite') out = await inject(req.user.id, 'POST', '/api/invites', { email: c.email, role: c.role });
    else if (r.kind === 'cancel_invite') out = await inject(req.user.id, 'DELETE', '/api/admin/invites/' + encodeURIComponent(c.invite_id));
    else if (r.kind === 'agent') {
      out = c.remove ? await inject(req.user.id, 'DELETE', '/api/agents/' + encodeURIComponent(r.target_agent_id))
        : await inject(req.user.id, 'PATCH', '/api/agents/' + encodeURIComponent(r.target_agent_id), { status: 'paused' });
    } else {
      const body = Object.fromEntries(Object.entries(c).filter(([k]) => ['role', 'status', 'name', 'title'].includes(k)));
      out = await inject(req.user.id, 'PATCH', '/api/users/' + encodeURIComponent(r.target_user_id), { ...body, ...(confirmed ? { confirm_seat: true } : {}) });
    }
    if (out.status >= 400) {
      // nothing changed; the proposal stays open for someone who can approve it, or to be rejected
      return res.status(out.status).json({ error: (out.body && out.body.error) || 'That change did not go through.', ...(out.body && out.body.seat_confirm ? { seat_confirm: out.body.seat_confirm } : {}) });
    }
    const s = decide(r, req, 'approved');
    res.json({ proposal: s, ...(r.kind === 'invite' ? { invite: { path: out.body.path, expiresInDays: out.body.expiresInDays, email: c.email } } : {}) });
  }));

  app.post('/api/admin/proposals/:id/reject', auth.requireRole('admin'), (req, res) => {
    humansOnly(req);
    const r = openProposal(req.params.id);
    const note = plainText(String((req.body || {}).note || ''), 300).trim();
    res.json({ proposal: decide(r, req, 'rejected', note) });
  });

  return { propose, listForAgent, scan, touch, flagSettings, openCount: () => { expireOld(); return one("SELECT COUNT(*) AS n FROM admin_proposals WHERE status = 'open'").n; } };
}

module.exports = { attachProposals, PROPOSAL_TTL_MS: TTL_MS, FLAG_DEFAULTS };
