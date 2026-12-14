'use strict';
// Crews: small groups of people in a workspace, such as Design or Night shift. Each crew has a color shown as a tag
// next to its members' names, an @handle that reaches all of them in Huddle, Relay and Helm, an always-open Huddle
// room its members can drop into, and an invite link an owner can share, turn off and reset. A link only ever makes
// someone a member of the workspace and of that crew, never an admin.
const crypto = require('node:crypto');
const A = require('./auth');

const COLORS = ['blue', 'teal', 'green', 'amber', 'orange', 'red', 'pink', 'purple'];
const MAX_CREWS = 100;
const MENTION = /(^|[^\w@.])@([a-z0-9][a-z0-9-]{0,29})(?![\w-])/gi;

const handleFor = (name) => String(name || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '');

/** The @handles written in a piece of text, lowercase and each once. */
function handlesIn(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(MENTION)) out.add(m[2].toLowerCase());
  return [...out];
}

function attachCrews({ store, auth, audit, HttpError, app, wrap, huddle, plainText, signUpByLink, workspaceName, getMeta, loginLimit, log = console }) {
  const { one, all, run, tx } = store;
  const bad = (m) => new HttpError(400, m);

  const activeMembers = (crewId) => all(`SELECT u.id, u.name, u.email FROM crew_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.crew_id = ? AND u.status = 'active' AND u.role != 'guest' ORDER BY u.name COLLATE NOCASE`, crewId);
  const byHandle = (h) => one('SELECT * FROM crews WHERE handle = ?', String(h || '').toLowerCase());
  const crewFor = (req) => {
    const c = one('SELECT * FROM crews WHERE id = ?', req.params.id);
    if (!c) throw new HttpError(404, 'That crew is gone.');
    return c;
  };
  const tellEveryone = () => huddle.broadcastAll({ t: 'crews.changed' });

  function publicCrew(c, viewer) {
    const out = { id: c.id, name: c.name, handle: c.handle, color: c.color, channel_id: c.channel_id || null,
      member_ids: activeMembers(c.id).map((m) => m.id) };
    if (viewer && viewer.role === 'owner') out.link = { enabled: !!c.link_enabled, token: c.link_token || null };
    return out;
  }

  // ---------- the crew's room in Huddle ----------
  function roomName(handle) {
    let name = `crew-${handle}`.slice(0, 60), n = 2;
    while (one("SELECT 1 AS x FROM channels WHERE name = ? AND kind != 'dm' AND archived = 0", name)) name = `crew-${handle}`.slice(0, 56) + '-' + n++;
    return name;
  }
  function makeRoom(crew, byId) {
    const cid = A.id('c');
    run("INSERT INTO channels (id, name, topic, kind, created_by, created_at, crew_id) VALUES (?,?,?,'private',?,?,?)",
      cid, roomName(crew.handle), plainText(`Always open for ${crew.name}. Drop in any time.`, 250), byId, Date.now(), crew.id);
    run('UPDATE crews SET channel_id = ? WHERE id = ?', cid, crew.id);
    return cid;
  }
  // the room has exactly the crew's members: people who join get it, people who leave lose it
  function syncRoom(crewId) {
    const crew = one('SELECT * FROM crews WHERE id = ?', crewId);
    if (!crew || !crew.channel_id) return;
    const want = new Set(activeMembers(crewId).map((m) => m.id));
    const have = new Set(all('SELECT user_id FROM channel_members WHERE channel_id = ?', crew.channel_id).map((r) => r.user_id));
    for (const uid of want) if (!have.has(uid)) {
      run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)', crew.channel_id, uid, Date.now());
      huddle.sendTo(uid, { t: 'channels.changed' });
    }
    for (const uid of have) if (!want.has(uid)) {
      run('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?', crew.channel_id, uid);
      huddle.sendTo(uid, { t: 'channels.changed' });
    }
  }

  function addMember(crewId, uid) {
    const u = one("SELECT id FROM users WHERE id = ? AND status = 'active' AND role != 'guest'", uid);
    if (!u) return false;
    const r = run('INSERT OR IGNORE INTO crew_members (crew_id, user_id, joined_at) VALUES (?,?,?)', crewId, uid, Date.now());
    return !!r.changes;
  }
  function setMembers(crewId, ids) {
    const want = new Set((Array.isArray(ids) ? ids : []).map(String));
    for (const r of all('SELECT user_id FROM crew_members WHERE crew_id = ?', crewId)) if (!want.has(r.user_id)) run('DELETE FROM crew_members WHERE crew_id = ? AND user_id = ?', crewId, r.user_id);
    for (const uid of want) addMember(crewId, uid);
  }

  function cleanName(v) {
    const name = plainText(v, 40).trim();
    if (!name) throw bad('Give the crew a name.');
    const handle = handleFor(name);
    if (!handle) throw bad('Use some letters or numbers in the name, so the crew gets an @handle.');
    return { name, handle };
  }
  const cleanColor = (v, dflt) => (v === undefined ? dflt : COLORS.includes(v) ? v : (() => { throw bad('Pick one of the crew colors.'); })());
  const noGuests = (req) => { if (req.user.role === 'guest') throw new HttpError(403, 'Guests are not part of crews.'); };

  // ---------- API ----------
  app.get('/api/crews', auth.requireUser, (req, res) => {
    noGuests(req);
    const rows = all('SELECT * FROM crews ORDER BY name COLLATE NOCASE');
    res.json({ crews: rows.map((c) => publicCrew(c, req.user)), colors: COLORS,
      can_manage: A.RANK[req.user.role] >= A.RANK.admin, can_share_links: req.user.role === 'owner' });
  });

  app.post('/api/crews', auth.requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const { name, handle } = cleanName(b.name);
    const color = cleanColor(b.color, COLORS[one('SELECT COUNT(*) AS n FROM crews').n % COLORS.length]);
    const id = A.id('cr');
    tx(() => {
      if (one('SELECT COUNT(*) AS n FROM crews').n >= MAX_CREWS) throw bad(`A workspace can have up to ${MAX_CREWS} crews.`);
      if (byHandle(handle)) throw new HttpError(409, `Another crew already uses @${handle}. Pick another name.`);
      const now = Date.now();
      run('INSERT INTO crews (id, name, handle, color, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, name, handle, color, req.user.id, now, now);
      setMembers(id, b.member_ids || [req.user.id]);
      makeRoom({ id, name, handle }, req.user.id);
    });
    syncRoom(id);
    audit(req, 'crew.created', id, { name });
    tellEveryone();
    res.status(201).json({ crew: publicCrew(one('SELECT * FROM crews WHERE id = ?', id), req.user) });
  });

  app.patch('/api/crews/:id', auth.requireRole('admin'), (req, res) => {
    const c = crewFor(req);
    const b = req.body || {};
    tx(() => {
      if (b.name !== undefined) {
        const { name, handle } = cleanName(b.name);
        const other = byHandle(handle);
        if (other && other.id !== c.id) throw new HttpError(409, `Another crew already uses @${handle}. Pick another name.`);
        run('UPDATE crews SET name = ?, handle = ? WHERE id = ?', name, handle, c.id);
      }
      if (b.color !== undefined) run('UPDATE crews SET color = ? WHERE id = ?', cleanColor(b.color), c.id);
      if (b.member_ids !== undefined) setMembers(c.id, b.member_ids);
      run('UPDATE crews SET updated_at = ? WHERE id = ?', Date.now(), c.id);
    });
    syncRoom(c.id);
    audit(req, 'crew.updated', c.id, { name: b.name, color: b.color, members: Array.isArray(b.member_ids) ? b.member_ids.length : undefined });
    tellEveryone();
    res.json({ crew: publicCrew(one('SELECT * FROM crews WHERE id = ?', c.id), req.user) });
  });

  app.delete('/api/crews/:id', auth.requireRole('admin'), (req, res) => {
    const c = crewFor(req);
    run('DELETE FROM crews WHERE id = ?', c.id);
    // the room is kept, archived, so what people wrote there is not lost
    if (c.channel_id) { run('UPDATE channels SET crew_id = NULL WHERE id = ?', c.channel_id); huddle.links.archiveRoom(c.channel_id); }
    audit(req, 'crew.deleted', c.id, { name: c.name });
    tellEveryone();
    res.json({ ok: true });
  });

  // the invite link: only an owner turns it on or off, or makes a new one (the old one stops working)
  app.patch('/api/crews/:id/link', auth.requireRole('owner'), (req, res) => {
    const c = crewFor(req);
    const b = req.body || {};
    let token = c.link_token;
    if (b.reset || (b.enabled && !token)) token = crypto.randomBytes(18).toString('base64url');
    const enabled = b.enabled === undefined ? !!c.link_enabled : !!b.enabled;
    run('UPDATE crews SET link_token = ?, link_enabled = ?, updated_at = ? WHERE id = ?', token, enabled ? 1 : 0, Date.now(), c.id);
    audit(req, 'crew.link_changed', c.id, { enabled, reset: !!b.reset });
    res.json({ link: { enabled, token } });
  });

  function crewByToken(token) {
    if (typeof token !== 'string' || token.length < 16 || token.length > 64) return null;
    const c = one('SELECT * FROM crews WHERE link_token = ? AND link_enabled = 1', token);
    if (!c || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(c.link_token))) return null;
    return c;
  }
  const GONE = 'This crew link is not valid any more. Ask the workspace owner for a new one.';

  app.get('/api/crew-join/:token', (req, res) => {
    const c = crewByToken(req.params.token);
    if (!c) return res.status(404).json({ error: GONE });
    const u = req.user;
    res.json({ workspace: workspaceName(), crew: { name: c.name, color: c.color, handle: c.handle }, domain: getMeta('join_domain') || '',
      signed_in: !!u, in_crew: !!(u && one('SELECT 1 AS x FROM crew_members WHERE crew_id = ? AND user_id = ?', c.id, u.id)) });
  });

  app.post('/api/crew-join/:token', wrap(async (req, res) => {
    // someone already in the workspace joins the crew; anyone else makes a member account and joins it
    if (req.user) {
      if (!loginLimit('crewjoin|' + req.user.id)) throw new HttpError(429, 'Too many tries. Try again in 15 minutes.');
      const c = crewByToken(req.params.token);
      if (!c) throw new HttpError(404, GONE);
      if (req.user.role === 'guest') throw new HttpError(403, 'Guests are not part of crews. Ask the owner to make you a member first.');
      addMember(c.id, req.user.id);
      syncRoom(c.id);
      audit(req, 'crew.joined_by_link', c.id);
      tellEveryone();
      return res.json({ ok: true, crew_id: c.id, channel_id: c.channel_id });
    }
    let crew = null;
    signUpByLink(req, res, {
      valid: () => !!(crew = crewByToken(req.params.token)), gone: GONE, auditAs: 'user.joined_by_crew_link',
      after: (uid) => { addMember(crew.id, uid); syncRoom(crew.id); },
    });
    tellEveryone();
    res.status(201).json({ ok: true, crew_id: crew.id, channel_id: crew.channel_id });
  }));

  // ---------- @crew mentions ----------
  /** The crews named by @handle in some text. */
  const crewsIn = (text) => handlesIn(text).map(byHandle).filter(Boolean);

  /** For Relay: "@design" in To, Cc or Bcc becomes the email address of each person in that crew, except the sender. */
  function expandAddrs(list, sender) {
    const out = [];
    for (const a of list) {
      const m = /^@([a-z0-9][a-z0-9-]{0,29})$/i.exec(a);
      if (!m) { out.push(a); continue; }
      const c = byHandle(m[1]);
      if (!c) throw bad(`There's no crew called @${m[1].toLowerCase()}.`);
      for (const p of activeMembers(c.id)) if (!sender || p.id !== sender.id) out.push(p.email);
    }
    return [...new Map(out.map((a) => [a.toLowerCase(), a])).values()].slice(0, 100);
  }

  /** Who a mention of these crews reaches, given who may see the place it was written: everyone in each crew, once, not the writer. */
  function reach(crews, writerId, maySee) {
    const out = new Map();
    for (const c of crews) for (const p of activeMembers(c.id)) {
      if (p.id === writerId || out.has(p.id) || !maySee(p.id)) continue;
      out.set(p.id, c);
    }
    return out;
  }

  // Huddle: a ping to each person in the crew who can read the channel
  huddle.onMessage(({ user, channel, message, body }) => {
    const crews = crewsIn(body);
    if (!crews.length) return;
    const maySee = (uid) => huddle.isMember(channel.id, uid) || (channel.kind === 'public' && !channel.archived);
    for (const [uid, c] of reach(crews, user.id, maySee)) {
      huddle.sendTo(uid, { t: 'mention', app: 'huddle', crew: { id: c.id, name: c.name, handle: c.handle, color: c.color },
        channel_id: channel.id, channel_name: channel.kind === 'dm' ? null : channel.name, message_id: message.id,
        from: user.name, text: String(body).slice(0, 140) });
    }
  });

  // what the add-on uses (Helm's @crew mentions and crew tags)
  return { COLORS, handleFor, handlesIn, crewsIn, reach, expandAddrs, members: activeMembers, byHandle,
    list: () => all('SELECT * FROM crews ORDER BY name COLLATE NOCASE').map((c) => publicCrew(c, null)),
    ping: (uid, msg) => huddle.sendTo(uid, { t: 'mention', ...msg }) };
}

module.exports = { attachCrews, handleFor, handlesIn, COLORS };
