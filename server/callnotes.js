'use strict';
// Call notes: a written record of what was said in a Huddle call, for the people who were there.
//
// Someone in a call turns notes on. Everyone in the call, guests included, then sees "Notes are on" for as long
// as they stay on. While they are on, each person's own browser turns what they say into text with the
// browser's speech-to-text (Chrome, Edge and Safari have it; Firefox does not), and sends finished lines here.
// Nothing is recorded as sound, and no paid AI service is used. Muted people aren't written down.
// The lines, plus the channel's chat during the call, can then be:
//  - saved as a plain transcript document by anyone who may read them, or
//  - read by their own Claude (through MCP, server/mcp.js), which writes a notes document with a summary,
//    decisions and action items.
// Who may read them: members of the call's channel, and the person who turned notes on. Owners can turn call
// notes off for the workspace, and the "Take call notes" permission says which roles may turn them on.
const A = require('./auth');

const MAX_LINE = 1000;
const MAX_LINES = 20000;

function attachCallNotes({ store, auth, audit, HttpError, app, plan, getMeta, setMeta, insertFile }) {
  const { one, all, run, db } = store;
  db.exec(`
    CREATE TABLE IF NOT EXISTS call_notes (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      started_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      lines INTEGER NOT NULL DEFAULT 0,
      doc_id TEXT
    );
    CREATE INDEX IF NOT EXISTS call_notes_channel ON call_notes(channel_id, started_at);
    CREATE TABLE IF NOT EXISTS call_note_lines (
      notes_id TEXT NOT NULL REFERENCES call_notes(id) ON DELETE CASCADE,
      user_id TEXT,
      name TEXT NOT NULL,
      text TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS call_note_lines_notes ON call_note_lines(notes_id, at);`);
  // A server restart ends every call, so any notes left open were cut off.
  run('UPDATE call_notes SET ended_at = ? WHERE ended_at IS NULL', Date.now());

  const turnedOn = () => getMeta('call_notes') !== 'off';
  const mayStart = (user) => !!user && !user.guest && turnedOn() && plan.allows('call_notes', user);
  const live = new Map(); // channelId -> { id, by, byId, started }

  const isMember = (cid, uid) => !!one('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?', cid, uid);
  /** May this person read these notes? Channel members, the person who turned them on, and nobody else. */
  const canRead = (user, n) => !!user && !!n && (n.started_by === user.id || isMember(n.channel_id, user.id));

  // ---------- used by the call code in server/huddle.js ----------
  const state = (cid) => { const n = live.get(cid); return n ? { id: n.id, by: n.by, started: n.started } : null; };
  function start(user, cid) {
    if (live.has(cid)) return { ok: true };
    if (!mayStart(user)) return { error: turnedOn() ? 'Your role is not allowed to take call notes in this workspace.' : 'An owner has turned call notes off in this workspace.' };
    const id = A.id('cn');
    run('INSERT INTO call_notes (id, channel_id, started_by, started_at) VALUES (?,?,?,?)', id, cid, user.id, Date.now());
    live.set(cid, { id, by: user.name, byId: user.id, started: Date.now() });
    audit({ user, ip: null }, 'call.notes_started', cid);
    return { ok: true };
  }
  function stop(user, cid) {
    const n = live.get(cid);
    if (!n) return;
    live.delete(cid);
    run('UPDATE call_notes SET ended_at = ? WHERE id = ?', Date.now(), n.id);
    if (user) audit({ user, ip: null }, 'call.notes_stopped', cid);
  }
  /** A finished line someone said. Only while notes are on, and only from someone in the call (checked by huddle). */
  function line(user, cid, text) {
    const n = live.get(cid);
    if (!n) return false;
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE);
    if (!t) return false;
    const row = one('SELECT lines FROM call_notes WHERE id = ?', n.id);
    if (!row || row.lines >= MAX_LINES) return false;
    run('INSERT INTO call_note_lines (notes_id, user_id, name, text, at) VALUES (?,?,?,?,?)', n.id, user.guest ? null : user.id, String(user.name || 'Guest').slice(0, 80), t, Date.now());
    run('UPDATE call_notes SET lines = lines + 1 WHERE id = ?', n.id);
    return true;
  }

  // ---------- reading notes ----------
  const nameOf = (id) => (id ? (one('SELECT name FROM users WHERE id = ?', id) || {}).name : null);
  const channelName = (cid) => {
    const c = one('SELECT name, kind FROM channels WHERE id = ?', cid);
    if (!c) return 'a call';
    if (c.kind !== 'dm') return '#' + c.name;
    const people = all('SELECT u.name FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ?', cid).map((u) => u.name);
    return 'Direct call: ' + people.join(', ');
  };
  const summary = (n) => ({ id: n.id, channel_id: n.channel_id, channel: channelName(n.channel_id), started_by: nameOf(n.started_by), started_at: n.started_at,
    ended_at: n.ended_at, live: !n.ended_at, lines: n.lines, doc_id: n.doc_id || null });
  /** Calls with notes that this person may read, newest first. */
  function list(user, limit = 30) {
    return all(`SELECT n.* FROM call_notes n WHERE n.started_by = ? OR n.channel_id IN (SELECT channel_id FROM channel_members WHERE user_id = ?)
      ORDER BY n.started_at DESC LIMIT ?`, user.id, user.id, Math.min(100, limit)).map(summary);
  }
  function get(user, id) {
    const n = one('SELECT * FROM call_notes WHERE id = ?', String(id || ''));
    if (!n || !canRead(user, n)) throw new HttpError(404, 'Those call notes were not found.');
    const end = n.ended_at || Date.now();
    const lines = all('SELECT name, text, at FROM call_note_lines WHERE notes_id = ? ORDER BY at, rowid', n.id);
    const chat = all(`SELECT m.body, m.created_at AS at, COALESCE(u.name, 'Nexa') AS name FROM messages m LEFT JOIN users u ON u.id = m.user_id
      WHERE m.channel_id = ? AND m.deleted = 0 AND m.created_at BETWEEN ? AND ? ORDER BY m.created_at LIMIT 2000`, n.channel_id, n.started_at, end);
    const speakers = [...new Set(lines.map((l) => l.name))];
    return { ...summary(n), speakers, transcript: lines, chat };
  }
  function asText(notes) {
    const time = (t) => new Date(t).toISOString().slice(11, 16);
    const head = `${notes.channel}, ${new Date(notes.started_at).toISOString().slice(0, 16).replace('T', ' ')} UTC${notes.ended_at ? ` to ${time(notes.ended_at)}` : ' (still going)'}. Notes turned on by ${notes.started_by || 'a former member'}.`;
    const said = notes.transcript.length ? notes.transcript.map((l) => `[${time(l.at)}] ${l.name}: ${l.text}`).join('\n') : '(Nothing was written down. People may have been muted, or on a browser without speech-to-text.)';
    const chat = notes.chat.length ? notes.chat.map((m) => `[${time(m.at)}] ${m.name}: ${m.body}`).join('\n') : '(No chat messages.)';
    return `${head}\nTimes are UTC.\n\n## What was said\n${said}\n\n## Chat during the call\n${chat}`;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  /** Saves a document in this person's Vault. html is the notes; without it, the plain transcript is saved. */
  function saveDoc(user, id, { title, html } = {}) {
    const notes = get(user, id);
    const t = String(title || `Call notes: ${notes.channel.replace(/^#/, '')} ${new Date(notes.started_at).toISOString().slice(0, 10)}`).slice(0, 200);
    const body = html || `<h1>${esc(t)}</h1>${asText(notes).split('\n\n').map((block) => {
      if (block.startsWith('## ')) { const [h, ...rest] = block.split('\n'); return `<h2>${esc(h.slice(3))}</h2>${rest.map((l) => `<p>${esc(l)}</p>`).join('')}`; }
      return block.split('\n').map((l) => `<p>${esc(l)}</p>`).join('');
    }).join('')}`;
    const f = insertFile(user, { kind: 'doc', title: t, content: { html: body } });
    run('UPDATE call_notes SET doc_id = ? WHERE id = ?', f.id, notes.id);
    audit({ user, ip: null }, 'call.notes_saved', f.id);
    return f;
  }

  // ---------- routes ----------
  app.get('/api/calls/notes', auth.requireUser, (req, res) => {
    res.json({ on: turnedOn(), can_start: mayStart(req.user), notes: list(req.user, +req.query.limit || 30) });
  });
  app.get('/api/calls/notes/:id', auth.requireUser, (req, res) => res.json(get(req.user, req.params.id)));
  app.post('/api/calls/notes/:id/doc', auth.requireUser, (req, res) => {
    const f = saveDoc(req.user, req.params.id, { title: (req.body || {}).title });
    res.status(201).json({ file: { id: f.id, title: f.title } });
  });
  app.delete('/api/calls/notes/:id', auth.requireUser, (req, res) => {
    const n = one('SELECT * FROM call_notes WHERE id = ?', req.params.id);
    if (!n || !canRead(req.user, n)) throw new HttpError(404, 'Those call notes were not found.');
    if (n.started_by !== req.user.id && !['owner', 'admin'].includes(req.user.role)) throw new HttpError(403, 'Only the person who turned notes on, or an admin, can delete them.');
    if (!n.ended_at) throw new HttpError(409, 'Turn notes off first.');
    run('DELETE FROM call_notes WHERE id = ?', n.id);
    audit(req, 'call.notes_deleted', n.channel_id);
    res.json({ ok: true });
  });
  // owners: the workspace switch
  app.patch('/api/admin/call-notes', auth.requireRole('owner'), (req, res) => {
    const on = (req.body || {}).on;
    if (typeof on !== 'boolean') throw new HttpError(400, 'Say on: true or false.');
    setMeta('call_notes', on ? 'on' : 'off');
    if (!on) for (const cid of [...live.keys()]) stopHook(cid);
    audit(req, 'settings.call_notes', null, { on });
    res.json({ on: turnedOn() });
  });
  // huddle sets this so turning notes off for the workspace also tells calls in progress
  let stopHook = (cid) => stop(null, cid);
  const onStop = (fn) => { stopHook = fn; };

  return { start, stop, line, state, list, get, asText, saveDoc, turnedOn, mayStart, onStop, isLive: (cid) => live.has(cid) };
}

module.exports = { attachCallNotes };
