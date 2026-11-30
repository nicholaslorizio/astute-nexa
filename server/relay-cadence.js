'use strict';
// Relay (mail) and Cadence (calendar).
// Mail between workspace members is delivered instantly inside Nexa.
// Mail to outside addresses goes through an SMTP server the owner configures
// (NEXA_SMTP_URL); without one, outside addresses are refused with a clear message.
// Mail from outside comes in through an inbound mail service (Postmark's inbound webhook),
// set with NEXA_INBOUND_ADDRESS and NEXA_INBOUND_SECRET. Each person gets their own address,
// like inbox+team.k3x9q2@inbound.postmarkapp.com, so no domain of your own is needed. See deploy/MAIL.md.
const A = require('./auth');
const crypto = require('node:crypto');
const { sanitizeDocHtml, plainText } = require('./sanitize');
const TZ = require('./tz');
const { normalizeInbound } = require('./inbound-format');

const DAY = 86400000;

const ATTACH_OUT_MAX = 10 * 1024 * 1024; // what most mail servers accept, counted before encoding
const ALIAS = /^[a-z0-9]{6,24}$/;

function attachRelayCadence({ store, auth, filePerm, audit, HttpError, app, wrap, huddle, smtpUrl, smtpFrom, transport: injected = null, inbound = null,
  mailbox = null, plan = null, insertFile = null, vaultRef = () => null, maxUpload = 100 * 1024 * 1024, domains = null }) {
  const { one, all, run, tx } = store;
  let transport = injected;
  if (!transport && smtpUrl) {
    const nodemailer = require('nodemailer');
    transport = nodemailer.createTransport(smtpUrl);
  }
  const metaGet = (k) => (one('SELECT v FROM meta WHERE k = ?', k) || {}).v;
  const metaSet = (k, v) => run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, String(v));
  const today = () => new Date().toISOString().slice(0, 10);
  const usedToday = (key) => { const [d, n] = String(metaGet(key) || '').split(':'); return d === today() ? +n || 0 : 0; };
  const addToday = (key, n) => metaSet(key, `${today()}:${usedToday(key) + n}`);
  const mailCap = () => (plan ? plan.limits().mailPerDay : 0) || 0;

  // ---------- each person's outside address ----------
  const inboundAddr = inbound && A.validEmail(String(inbound.address || '')) ? String(inbound.address).toLowerCase() : null;
  function aliasFor(uid) {
    const u = one('SELECT mail_alias FROM users WHERE id = ?', uid);
    if (u && u.mail_alias) return u.mail_alias;
    let a;
    do { a = [...crypto.randomBytes(10)].map((x) => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join(''); } while (one('SELECT 1 AS x FROM users WHERE mail_alias = ?', a));
    run('UPDATE users SET mail_alias = ? WHERE id = ?', a, uid);
    return a;
  }
  function addressFor(uid) {
    if (!inboundAddr) return null;
    const [local, domain] = inboundAddr.split('@');
    return `${local.split('+')[0]}+${mailbox ? mailbox + '.' : ''}${aliasFor(uid)}@${domain}`;
  }
  const idDomain = () => String(smtpFrom || inboundAddr || 'nexa.local').split('@').pop().replace(/[^a-z0-9.-]/gi, '') || 'nexa.local';

  const splitAddrs = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,;]/)).map((s) => String(s).trim()).filter(Boolean).slice(0, 100);
  const validAddr = (a) => A.validEmail(a);

  // ---------- Relay ----------
  function mailRow(m, box) {
    const atts = all('SELECT f.id, f.title, f.kind, f.size FROM mail_attachments a JOIN files f ON f.id = a.file_id WHERE a.message_id = ?', m.id);
    return {
      id: m.id, thread_id: m.thread_id, from_addr: m.from_addr, from_name: m.from_name, subject: m.subject,
      to: JSON.parse(m.to_list), cc: JSON.parse(m.cc_list), body_html: m.body_html, created_at: m.created_at,
      external_status: m.external_status, folder: box && box.folder, is_read: box ? !!box.is_read : true, starred: box ? !!box.starred : false,
      attachments: atts,
    };
  }

  app.get('/api/mail', auth.requireUser, (req, res) => {
    const folder = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'starred'].includes(req.query.folder) ? req.query.folder : 'inbox';
    const where = folder === 'starred' ? 'b.starred = 1 AND b.folder != \'trash\'' : 'b.folder = ?';
    const params = folder === 'starred' ? [req.user.id] : [req.user.id, folder];
    const q = String(req.query.q || '').trim().toLowerCase();
    let rows = all(`SELECT m.*, b.folder, b.is_read, b.starred FROM mail_boxes b JOIN mail_messages m ON m.id = b.message_id
      WHERE b.user_id = ? AND ${where} ORDER BY m.created_at DESC LIMIT 500`, ...params);
    if (q) rows = rows.filter((m) => (m.subject + ' ' + m.from_name + ' ' + m.from_addr + ' ' + m.body_html.replace(/<[^>]+>/g, ' ')).toLowerCase().includes(q));
    // collapse to newest message per thread
    const seen = new Set();
    const threads = [];
    for (const m of rows) {
      if (seen.has(m.thread_id)) continue;
      seen.add(m.thread_id);
      const count = one('SELECT COUNT(*) AS n FROM mail_boxes b JOIN mail_messages mm ON mm.id = b.message_id WHERE b.user_id = ? AND mm.thread_id = ? AND b.folder != \'trash\'', req.user.id, m.thread_id).n;
      threads.push({ id: m.id, thread_id: m.thread_id, subject: m.subject, from_name: m.from_name, from_addr: m.from_addr, to: JSON.parse(m.to_list),
        created_at: m.created_at, is_read: !!m.is_read, starred: !!m.starred, count,
        preview: m.body_html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) });
    }
    const unread = one("SELECT COUNT(*) AS n FROM mail_boxes WHERE user_id = ? AND folder = 'inbox' AND is_read = 0", req.user.id).n;
    const own = domains ? domains.fromFor(req.user) : null;
    res.json({ folder, threads, unread, external: !!transport, my_address: req.user.role === 'guest' ? null : own || addressFor(req.user.id),
      own_domain: !!own,
      outside_left: transport && mailCap() ? Math.max(0, mailCap() - usedToday('mail_out_day')) : null });
  });

  app.get('/api/mail/threads/:thread', auth.requireUser, (req, res) => {
    const rows = all(`SELECT m.*, b.folder, b.is_read, b.starred FROM mail_boxes b JOIN mail_messages m ON m.id = b.message_id
      WHERE b.user_id = ? AND m.thread_id = ? ORDER BY m.created_at`, req.user.id, req.params.thread);
    if (!rows.length) throw new HttpError(404, 'Conversation not found.');
    run('UPDATE mail_boxes SET is_read = 1 WHERE user_id = ? AND message_id IN (SELECT id FROM mail_messages WHERE thread_id = ?)', req.user.id, req.params.thread);
    res.json({ messages: rows.map((m) => mailRow(m, m)) });
  });

  app.post('/api/mail', auth.requireUser, wrap(async (req, res) => {
    const b = req.body || {};
    const to = splitAddrs(b.to), cc = splitAddrs(b.cc), bcc = splitAddrs(b.bcc);
    const subject = plainText(b.subject, 300).trim();
    const body = sanitizeDocHtml(b.body_html || '');
    const draft = !!b.draft;
    const all3 = [...to, ...cc, ...bcc];
    if (!draft && !all3.length) throw new HttpError(400, 'Add at least one recipient.');
    const badAddr = all3.find((a) => !validAddr(a));
    if (badAddr) throw new HttpError(400, `"${badAddr}" isn't a valid email address.`);
    const internal = new Map();
    const external = [];
    for (const a of all3) {
      // a colleague's address on the workspace's own domain stays inside Nexa too
      const u = one("SELECT id, email, role FROM users WHERE email = ? AND status = 'active'", a) || (domains && domains.userByAddress(a));
      // Mail to your own address goes out by email when outside mail is set up, so it reaches your real inbox
      // (people often test that way). Inside Nexa it would only sit in Sent.
      if (u && u.id === req.user.id && transport && req.user.role !== 'guest') external.push(a);
      else if (u) internal.set(u.id, u); else external.push(a);
    }
    // who got it inside Nexa instead of by email, so Relay can say so
    const inside = [...internal.values()].filter((u) => u.id !== req.user.id).map((u) => u.email);
    const selfOnly = !external.length && !inside.length && internal.has(req.user.id);
    if (!draft && external.length && !transport) {
      throw new HttpError(400, `Outside email isn't set up on this workspace yet, so Nexa can't reach ${external.join(', ')}. An owner can add an SMTP server in Settings.`);
    }
    if (req.user.role === 'guest' && external.length) throw new HttpError(403, 'Guests can only email people in this workspace.');
    if (!draft && external.length && plan && !plan.allows('outside_mail', req.user)) throw new HttpError(403, 'Your role is not allowed to email people outside this workspace.');
    if (!draft && external.length && mailCap() && usedToday('mail_out_day') + external.length > mailCap()) {
      const left = Math.max(0, mailCap() - usedToday('mail_out_day'));
      throw new HttpError(429, `This workspace can email ${mailCap()} outside addresses a day${plan && !plan.isPro() ? ' on Free' : ''}, and has ${left} left today. The count resets at midnight UTC.`);
    }
    const atts = Array.isArray(b.attachments) ? b.attachments.slice(0, 20) : [];
    // Sending a file gives the people it goes to view access, so only its owner or an editor can do that,
    // the same rule as sharing a file in a Huddle channel. Someone who can only view a file can still
    // send it to people who can already open it.
    const canShare = new Set();
    for (const fid of atts) {
      const f = one('SELECT * FROM files WHERE id = ?', fid);
      const perm = filePerm(req.user, f);
      if (!f || perm === 'none') throw new HttpError(404, 'An attachment was not found.');
      if (perm === 'owner' || perm === 'edit') { canShare.add(fid); continue; }
      if (draft) continue;
      for (const [uid, u] of internal) {
        if (uid !== req.user.id && filePerm(u, f) === 'none') throw new HttpError(403, `You can view "${f.title}" but not share it, and ${u.email} can't open it. Ask its owner to share it, or remove the attachment.`);
      }
    }
    let threadId = A.id('t');
    let parentMsgId = null;
    if (b.reply_to) {
      const parent = one('SELECT m.thread_id, m.msg_id FROM mail_messages m JOIN mail_boxes x ON x.message_id = m.id AND x.user_id = ? WHERE m.id = ?', req.user.id, b.reply_to);
      if (parent) { threadId = parent.thread_id; parentMsgId = parent.msg_id; }
    }
    const mid = A.id('ml');
    const msgId = `<${mid}.${crypto.randomBytes(6).toString('hex')}@${idDomain()}>`;
    const now = Date.now();
    tx(() => {
      if (b.draft_id) {
        const d = one("SELECT message_id FROM mail_boxes WHERE message_id = ? AND user_id = ? AND folder = 'drafts'", b.draft_id, req.user.id);
        if (d) run('DELETE FROM mail_messages WHERE id = ?', d.message_id);
      }
      run(`INSERT INTO mail_messages (id, thread_id, from_user, from_addr, from_name, subject, body_html, to_list, cc_list, created_at, external_status, msg_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, mid, threadId, req.user.id, req.user.email, req.user.name, subject || '(no subject)', body,
        JSON.stringify(to), JSON.stringify(cc), now, !draft && external.length ? 'sending' : null, msgId);
      run('INSERT INTO mail_boxes (message_id, user_id, folder, is_read) VALUES (?,?,?,1)', mid, req.user.id, draft ? 'drafts' : 'sent');
      for (const fid of atts) run('INSERT OR IGNORE INTO mail_attachments (message_id, file_id) VALUES (?,?)', mid, fid);
      if (!draft) {
        for (const [uid] of internal) {
          if (uid === req.user.id) continue;
          run("INSERT OR IGNORE INTO mail_boxes (message_id, user_id, folder) VALUES (?,?, 'inbox')", mid, uid);
          for (const fid of atts) {
            if (!canShare.has(fid)) continue;
            const f = one('SELECT * FROM files WHERE id = ?', fid);
            if (filePerm(internal.get(uid), f) === 'none') run('INSERT OR IGNORE INTO file_shares (file_id, user_id, perm) VALUES (?,?,?)', fid, uid, 'view');
          }
        }
      }
    });
    if (!draft) {
      for (const [uid] of internal) if (uid !== req.user.id) huddle.sendTo(uid, { t: 'mail.new', from: req.user.name, subject: subject || '(no subject)', thread_id: threadId });
      audit(req, 'mail.sent', mid, { internal: internal.size, external: external.length });
      if (external.length) {
        // Files uploaded to Vault go with the mail. Docs, sheets and slides stay in Nexa (outside people can't open them).
        const attachments = [];
        const left = [];
        let total = 0;
        for (const fid of atts) {
          const f = one('SELECT title, kind, blob, mime, size FROM files WHERE id = ?', fid);
          if (!f) continue;
          if (f.kind === 'upload' && f.blob && total + f.blob.length <= ATTACH_OUT_MAX) { total += f.blob.length; attachments.push({ filename: f.title, content: Buffer.from(f.blob), contentType: f.mime || undefined }); }
          else left.push(f.title);
        }
        // On Pro, someone with an address on the workspace's own domain sends from it, and replies come back to it.
        const own = domains ? domains.fromFor(req.user) : null;
        const replyTo = own || addressFor(req.user.id) || req.user.email;
        const name = String(req.user.name).replace(/["\\\r\n]/g, '');
        const fallbackFrom = smtpFrom ? `"${name}" <${smtpFrom}>` : `"${name}" <${req.user.email}>`;
        const msg = { from: own ? `"${name}" <${own}>` : fallbackFrom, replyTo,
          to: to.filter((a) => external.includes(a)), cc: cc.filter((a) => external.includes(a)), bcc: bcc.filter((a) => external.includes(a)),
          subject: subject || '(no subject)', html: body, messageId: msgId, attachments,
          ...(parentMsgId ? { inReplyTo: parentMsgId, references: [parentMsgId] } : {}) };
        try {
          try { await transport.sendMail(msg); } catch (e) {
            // If the mail service won't send from the domain address (say, it wants each sender added by hand),
            // the mail still goes, from the workspace's usual address, with replies still coming back to the domain.
            if (!own || !/sender/i.test(String(e && e.message))) throw e;
            await transport.sendMail({ ...msg, from: fallbackFrom });
            audit(req, 'mail.domain_sender_refused', mid, { address: own, why: String(e.message).slice(0, 200) });
          }
          run("UPDATE mail_messages SET external_status = 'sent' WHERE id = ?", mid);
          addToday('mail_out_day', external.length);
          if (left.length) return res.status(201).json({ id: mid, thread_id: threadId, not_attached: left, inside, emailed: external });
        } catch (e) {
          run("UPDATE mail_messages SET external_status = 'failed' WHERE id = ?", mid);
          return res.status(502).json({ error: 'The outside mail server refused the message: ' + String(e.message).slice(0, 200), id: mid });
        }
      }
    }
    res.status(201).json(draft ? { id: mid, thread_id: threadId } : { id: mid, thread_id: threadId, inside, emailed: external, ...(selfOnly ? { self_only: true } : {}) });
  }));

  app.patch('/api/mail/:id', auth.requireUser, (req, res) => {
    const box = one('SELECT * FROM mail_boxes WHERE message_id = ? AND user_id = ?', req.params.id, req.user.id);
    if (!box) throw new HttpError(404, 'Message not found.');
    const { folder, is_read, starred, whole_thread } = req.body || {};
    const ids = whole_thread
      ? all('SELECT b.message_id FROM mail_boxes b JOIN mail_messages m ON m.id = b.message_id WHERE b.user_id = ? AND m.thread_id = (SELECT thread_id FROM mail_messages WHERE id = ?)', req.user.id, req.params.id).map((r) => r.message_id)
      : [req.params.id];
    for (const id of ids) {
      if (folder !== undefined) {
        if (!['inbox', 'archive', 'trash'].includes(folder)) throw new HttpError(400, 'Unknown folder.');
        const cur = one('SELECT folder FROM mail_boxes WHERE message_id = ? AND user_id = ?', id, req.user.id);
        if (cur && cur.folder !== 'sent' && cur.folder !== 'drafts') run('UPDATE mail_boxes SET folder = ? WHERE message_id = ? AND user_id = ?', folder, id, req.user.id);
        else if (cur && folder === 'trash') run("UPDATE mail_boxes SET folder = 'trash' WHERE message_id = ? AND user_id = ?", id, req.user.id);
      }
      if (is_read !== undefined) run('UPDATE mail_boxes SET is_read = ? WHERE message_id = ? AND user_id = ?', is_read ? 1 : 0, id, req.user.id);
      if (starred !== undefined) run('UPDATE mail_boxes SET starred = ? WHERE message_id = ? AND user_id = ?', starred ? 1 : 0, id, req.user.id);
    }
    res.json({ ok: true });
  });
  app.delete('/api/mail/:id', auth.requireUser, (req, res) => {
    const box = one('SELECT * FROM mail_boxes WHERE message_id = ? AND user_id = ?', req.params.id, req.user.id);
    if (!box || !['trash', 'drafts'].includes(box.folder)) throw new HttpError(400, 'Move the message to the trash first.');
    run('DELETE FROM mail_boxes WHERE message_id = ? AND user_id = ?', req.params.id, req.user.id);
    if (!one('SELECT 1 AS x FROM mail_boxes WHERE message_id = ?', req.params.id)) run('DELETE FROM mail_messages WHERE id = ?', req.params.id);
    res.json({ ok: true });
  });

  // ---------- Cadence ----------
  function eventRow(e, uid) {
    const attendees = all('SELECT a.addr, a.user_id, a.response, u.name FROM event_attendees a LEFT JOIN users u ON u.id = a.user_id WHERE a.event_id = ?', e.id);
    const owner = one('SELECT name, email FROM users WHERE id = ?', e.owner_id);
    const mine = attendees.find((a) => a.user_id === uid);
    return { id: e.id, title: e.title, description: e.description, location: e.location, start_at: e.start_at, end_at: e.end_at, all_day: !!e.all_day,
      recurrence: e.recurrence, repeat_until: e.repeat_until, tz: e.tz || null, color: e.color, huddle: !!e.huddle, owner_id: e.owner_id, owner_name: owner && owner.name,
      owner_email: owner && owner.email, attendees, my_response: e.owner_id === uid ? 'owner' : (mine ? mine.response : null), can_edit: e.owner_id === uid };
  }
  function visibleEvent(req, id) {
    const e = one('SELECT * FROM events WHERE id = ?', id);
    if (!e) throw new HttpError(404, 'Event not found.');
    if (e.owner_id !== req.user.id && !one('SELECT 1 AS x FROM event_attendees WHERE event_id = ? AND user_id = ?', e.id, req.user.id)) throw new HttpError(404, 'Event not found.');
    return e;
  }
  // Repeats are worked out on the organizer's own clock (the event's time zone), so an evening event
  // keeps its weekday and its hour across daylight saving. Events saved before time zones were kept
  // use the viewer's time zone instead.
  function expand(e, from, to, viewerTz) {
    const dur = e.end_at - e.start_at;
    if (e.recurrence === 'none') return e.end_at >= from && e.start_at <= to ? [{ start_at: e.start_at, end_at: e.end_at }] : [];
    const tz = TZ.validTz(e.tz) ? e.tz : TZ.validTz(viewerTz) ? viewerTz : 'UTC';
    const p = TZ.parts(e.start_at, tz);
    const until = Math.min(to, e.repeat_until || Infinity);
    const monthly = e.recurrence === 'monthly';
    const step = e.recurrence === 'weekly' ? 7 : 1;
    // Start a little before the range asked for, so old repeating events still show.
    let i = 0;
    if (from - dur > e.start_at) i = Math.max(0, Math.floor((from - dur - e.start_at) / ((monthly ? 31 : step) * DAY)) - 2);
    const out = [];
    for (let n = 0; n < 3000; n++, i++) {
      let y, m, d;
      if (monthly) {
        const k = p.m - 1 + i;
        y = p.y + Math.floor(k / 12); m = (k % 12) + 1; d = p.d;
        if (d > TZ.daysInMonth(y, m)) { if (TZ.toMs(y, m, 1, 0, 0, 0, 0, tz) > until) break; continue; } // no 31st this month: skip it
      } else {
        const x = new Date(Date.UTC(p.y, p.m - 1, p.d + i * step));
        y = x.getUTCFullYear(); m = x.getUTCMonth() + 1; d = x.getUTCDate();
      }
      const t = TZ.toMs(y, m, d, p.h, p.mi, p.s, p.ms, tz);
      if (t > until) break;
      if (e.recurrence === 'weekdays') { const w = TZ.weekday(y, m, d); if (w === 0 || w === 6) continue; }
      if (t + dur >= from) out.push({ start_at: t, end_at: t + dur, occurrence: i });
    }
    return out;
  }
  const eventsFor = (uid, from, to) => all(`SELECT DISTINCT e.* FROM events e LEFT JOIN event_attendees a ON a.event_id = e.id
      WHERE (e.owner_id = ? OR (a.user_id = ? AND a.response != 'declined')) AND e.start_at <= ? AND (e.recurrence != 'none' OR e.end_at >= ?)`, uid, uid, to, from);

  app.get('/api/events', auth.requireUser, (req, res) => {
    const from = +req.query.from || Date.now() - 31 * DAY;
    const to = +req.query.to || Date.now() + 62 * DAY;
    if (to - from > 400 * DAY) throw new HttpError(400, 'Ask for a shorter range.');
    const out = [];
    for (const e of eventsFor(req.user.id, from, to)) {
      const base = eventRow(e, req.user.id);
      for (const occ of expand(e, from, to, req.query.tz)) out.push({ ...base, ...occ });
    }
    const pending = all(`SELECT e.* FROM events e JOIN event_attendees a ON a.event_id = e.id WHERE a.user_id = ? AND a.response = 'pending' AND e.end_at >= ?`, req.user.id, Date.now())
      .map((e) => eventRow(e, req.user.id));
    res.json({ events: out.sort((a, b) => a.start_at - b.start_at), pending });
  });

  function saveAttendees(eventId, list, ownerId) {
    const addrs = splitAddrs(list);
    const bad = addrs.find((a) => !validAddr(a));
    if (bad) throw new HttpError(400, `"${bad}" isn't a valid email address.`);
    const existing = new Map(all('SELECT addr, response FROM event_attendees WHERE event_id = ?', eventId).map((r) => [r.addr.toLowerCase(), r.response]));
    run('DELETE FROM event_attendees WHERE event_id = ?', eventId);
    const invited = [];
    for (const a of addrs) {
      const u = one("SELECT id FROM users WHERE email = ? AND status = 'active'", a);
      if (u && u.id === ownerId) continue;
      run('INSERT OR IGNORE INTO event_attendees (event_id, user_id, addr, response) VALUES (?,?,?,?)', eventId, u ? u.id : null, a, existing.get(a.toLowerCase()) || 'pending');
      if (u && !existing.has(a.toLowerCase())) invited.push(u.id);
    }
    return invited;
  }
  function readEventBody(b) {
    const title = plainText(b.title, 200).trim() || 'New event';
    const start = +b.start_at, end = +b.end_at;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new HttpError(400, 'The end time must be after the start time.');
    if (end - start > 60 * DAY) throw new HttpError(400, 'Events can last up to 60 days.');
    const recurrence = ['none', 'daily', 'weekdays', 'weekly', 'monthly'].includes(b.recurrence) ? b.recurrence : 'none';
    return { title, start, end, recurrence, description: plainText(b.description, 8000), location: plainText(b.location, 300),
      all_day: b.all_day ? 1 : 0, repeat_until: b.repeat_until ? +b.repeat_until : null, tz: TZ.validTz(b.tz) ? b.tz : null, color: typeof b.color === 'string' ? b.color.slice(0, 9) : null, huddle: b.huddle ? 1 : 0 };
  }

  app.post('/api/events', auth.requireUser, (req, res) => {
    const v = readEventBody(req.body || {});
    const eid = A.id('ev');
    const now = Date.now();
    let invited = [];
    tx(() => {
      run(`INSERT INTO events (id, owner_id, title, description, location, start_at, end_at, all_day, recurrence, repeat_until, tz, color, huddle, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, eid, req.user.id, v.title, v.description, v.location, v.start, v.end, v.all_day, v.recurrence, v.repeat_until, v.tz, v.color, v.huddle, now, now);
      invited = saveAttendees(eid, (req.body || {}).attendees, req.user.id);
    });
    for (const uid of invited) huddle.sendTo(uid, { t: 'event.invite', from: req.user.name, title: v.title, id: eid });
    audit(req, 'event.created', eid, { attendees: invited.length });
    res.status(201).json({ event: eventRow(one('SELECT * FROM events WHERE id = ?', eid), req.user.id) });
  });

  app.patch('/api/events/:id', auth.requireUser, (req, res) => {
    const e = visibleEvent(req, req.params.id);
    if (e.owner_id !== req.user.id) throw new HttpError(403, 'Only the organizer can change this event.');
    const v = readEventBody({ ...eventRow(e, req.user.id), ...req.body });
    let invited = [];
    tx(() => {
      run(`UPDATE events SET title = ?, description = ?, location = ?, start_at = ?, end_at = ?, all_day = ?, recurrence = ?, repeat_until = ?, tz = ?, color = ?, huddle = ?, updated_at = ? WHERE id = ?`,
        v.title, v.description, v.location, v.start, v.end, v.all_day, v.recurrence, v.repeat_until, v.tz, v.color, v.huddle, Date.now(), e.id);
      if (req.body.attendees !== undefined) invited = saveAttendees(e.id, req.body.attendees, req.user.id);
    });
    for (const uid of invited) huddle.sendTo(uid, { t: 'event.invite', from: req.user.name, title: v.title, id: e.id });
    res.json({ event: eventRow(one('SELECT * FROM events WHERE id = ?', e.id), req.user.id) });
  });

  app.delete('/api/events/:id', auth.requireUser, (req, res) => {
    const e = visibleEvent(req, req.params.id);
    if (e.owner_id !== req.user.id) throw new HttpError(403, 'Only the organizer can cancel this event.');
    const attendees = all('SELECT user_id FROM event_attendees WHERE event_id = ? AND user_id IS NOT NULL', e.id);
    run('DELETE FROM events WHERE id = ?', e.id);
    for (const a of attendees) huddle.sendTo(a.user_id, { t: 'event.cancelled', title: e.title });
    res.json({ ok: true });
  });

  app.post('/api/events/:id/rsvp', auth.requireUser, (req, res) => {
    const e = visibleEvent(req, req.params.id);
    const r = (req.body || {}).response;
    if (!['accepted', 'declined', 'tentative'].includes(r)) throw new HttpError(400, 'Answer accepted, declined or tentative.');
    const changed = run('UPDATE event_attendees SET response = ? WHERE event_id = ? AND user_id = ?', r, e.id, req.user.id);
    if (!changed.changes) throw new HttpError(400, 'You are the organizer of this event.');
    huddle.sendTo(e.owner_id, { t: 'event.rsvp', from: req.user.name, title: e.title, response: r });
    res.json({ ok: true });
  });

  app.get('/api/freebusy', auth.requireUser, (req, res) => {
    const from = +req.query.from, to = +req.query.to;
    if (!from || !to || to - from > 31 * DAY) throw new HttpError(400, 'Ask for up to 31 days.');
    const ids = String(req.query.users || '').split(',').filter(Boolean).slice(0, 30);
    const out = {};
    for (const uid of ids) {
      const busy = [];
      for (const e of eventsFor(uid, from, to)) for (const occ of expand(e, from, to, req.query.tz)) if (!e.all_day) busy.push({ start_at: occ.start_at, end_at: occ.end_at });
      out[uid] = busy.sort((a, b) => a.start_at - b.start_at);
    }
    res.json({ busy: out });
  });

  app.get('/api/events/:id/ics', auth.requireUser, (req, res) => {
    const e = visibleEvent(req, req.params.id);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="event.ics"`);
    res.end(toIcs([eventRow(e, req.user.id)]));
  });
  app.get('/api/calendar.ics', auth.requireUser, (req, res) => {
    const list = eventsFor(req.user.id, Date.now() - 365 * DAY, Date.now() + 365 * DAY).map((e) => eventRow(e, req.user.id));
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="cadence.ics"');
    res.end(toIcs(list));
  });
  app.post('/api/calendar/import', auth.requireUser, (req, res) => {
    const text = String((req.body || {}).ics || '');
    if (text.length > 5_000_000) throw new HttpError(413, 'That calendar file is too big.');
    const evs = parseIcs(text).slice(0, 2000);
    const now = Date.now();
    tx(() => {
      for (const v of evs) {
        run(`INSERT INTO events (id, owner_id, title, description, location, start_at, end_at, all_day, recurrence, tz, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, A.id('ev'), req.user.id, plainText(v.title, 200) || 'Event', plainText(v.description, 8000), plainText(v.location, 300),
          v.start_at, v.end_at, v.all_day ? 1 : 0, v.recurrence, v.tz || null, now, now);
      }
    });
    audit(req, 'calendar.imported', null, { count: evs.length });
    res.json({ imported: evs.length });
  });

  // ---------- mail from outside (Postmark or CloudMailin inbound webhook) ----------
  // The service posts each message as JSON (CloudMailin's is turned into Postmark's shape first, see inbound-format.js). The part of the address after "+" (MailboxHash) says who it is for:
  // "<workspace>.<alias>" on Nexa Cloud, or "<alias>" on a server with one workspace.
  const header = (p, name) => { const h = (p.Headers || []).find((x) => String(x.Name).toLowerCase() === name); return h ? String(h.Value) : ''; };
  const inboundCap = () => +(inbound && inbound.perDay) || 500;
  function receiveMail(p, alias) {
    if (!p || typeof p !== 'object') return { ok: false, status: 400, reason: 'not a message' };
    alias = String(alias ?? p.MailboxHash ?? '').toLowerCase();
    if (mailbox && alias.startsWith(mailbox + '.')) alias = alias.slice(mailbox.length + 1);
    let targets;
    // "d-<token>": mail forwarded from one of the workspace's own domains (server/mail-domains.js)
    const dm = /^d-([a-z0-9]{10})$/.exec(alias);
    if (dm) {
      const r = domains ? domains.routeForwarded(dm[1], p) : null;
      if (!r) return { ok: true, dropped: 'no such address' };
      if (!r.users.length) return { ok: true, dropped: 'no one has that address' };
      targets = r.users;
    } else {
      const u = ALIAS.test(alias) && one("SELECT id, name, email, role FROM users WHERE mail_alias = ? AND status = 'active'", alias);
      if (!u || u.role === 'guest') return { ok: true, dropped: 'no such address' };
      targets = [u];
    }
    const spamScore = parseFloat(header(p, 'x-spam-score'));
    const limit = inbound && inbound.spamScore !== undefined ? +inbound.spamScore : 5;
    if (/^yes/i.test(header(p, 'x-spam-status')) || (Number.isFinite(spamScore) && spamScore >= limit)) return { ok: true, dropped: 'spam' };
    if (usedToday('mail_in_day') >= inboundCap()) return { ok: true, dropped: 'daily limit' };
    const from = (p.FromFull && p.FromFull.Email) || p.From || '';
    if (!A.validEmail(String(from))) return { ok: true, dropped: 'no sender' };
    const fromName = plainText((p.FromFull && p.FromFull.Name) || p.FromName || '', 120) || String(from);
    const subject = plainText(p.Subject || '', 300).trim() || '(no subject)';
    let body = p.HtmlBody ? sanitizeDocHtml(String(p.HtmlBody).slice(0, 2_000_000)) : '';
    if (!body.trim()) {
      const esc = String(p.TextBody || '').slice(0, 500_000).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      body = esc.split(/\r?\n\r?\n/).map((para) => `<p>${para.replace(/\r?\n/g, '<br>')}</p>`).join('');
    }
    const list = (full, plain) => (Array.isArray(full) ? full.map((x) => x.Email) : String(plain || '').split(',')).map((a) => String(a).trim()).filter(A.validEmail).slice(0, 100);
    const msgId = header(p, 'message-id').slice(0, 300) || null;
    // a reply to mail sent from Nexa joins that conversation
    const refs = (`${header(p, 'in-reply-to')} ${header(p, 'references')}`.match(/<[^<>\s]{1,300}>/g) || []).reverse();
    const results = targets.map((u) => deliver(u, { p, from, fromName, subject, body, list, msgId, refs }));
    if (results.some((r) => r.id)) addToday('mail_in_day', 1);
    return results.length === 1 ? results[0] : { ok: true, delivered: results.filter((r) => r.id).length, results };
  }
  function deliver(u, { p, from, fromName, subject, body, list, msgId, refs }) {
    let threadId = null;
    for (const r of refs) {
      const m = one('SELECT m.thread_id FROM mail_messages m JOIN mail_boxes b ON b.message_id = m.id AND b.user_id = ? WHERE m.msg_id = ?', u.id, r);
      if (m) { threadId = m.thread_id; break; }
    }
    if (msgId && one('SELECT 1 AS x FROM mail_messages m JOIN mail_boxes b ON b.message_id = m.id AND b.user_id = ? WHERE m.msg_id = ?', u.id, msgId)) return { ok: true, dropped: 'already delivered' };
    const mid = A.id('ml');
    const saved = [];
    const skipped = [];
    tx(() => {
      run(`INSERT INTO mail_messages (id, thread_id, from_user, from_addr, from_name, subject, body_html, to_list, cc_list, created_at, external_status, msg_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, mid, threadId || A.id('t'), null, String(from).toLowerCase(), fromName, subject, body,
        JSON.stringify(list(p.ToFull, p.To)), JSON.stringify(list(p.CcFull, p.Cc)), Date.now(), 'received', msgId);
      run("INSERT INTO mail_boxes (message_id, user_id, folder) VALUES (?,?, 'inbox')", mid, u.id);
      // attachments become files in the person's Vault, in a folder called Mail attachments
      const vault = vaultRef();
      let folder = null;
      for (const a of (Array.isArray(p.Attachments) ? p.Attachments : []).slice(0, 20)) {
        const name = plainText(a.Name || 'attachment', 200) || 'attachment';
        const buf = Buffer.from(String(a.Content || ''), 'base64');
        if (!insertFile || !buf.length || buf.length > maxUpload) { skipped.push(name); continue; }
        try { if (vault) vault.checkQuota(u.id, buf.length); } catch { skipped.push(name); continue; }
        if (!folder) folder = one("SELECT * FROM files WHERE owner_id = ? AND kind = 'folder' AND parent_id IS NULL AND title = 'Mail attachments' AND trashed = 0", u.id)
          || insertFile(u, { kind: 'folder', title: 'Mail attachments' });
        const mime = /^[\w.+-]+\/[\w.+-]+$/.test(String(a.ContentType || '')) ? String(a.ContentType) : 'application/octet-stream';
        const f = insertFile(u, { kind: 'upload', title: name, parent_id: folder.id, blob: buf, mime, size: buf.length });
        run('INSERT OR IGNORE INTO mail_attachments (message_id, file_id) VALUES (?,?)', mid, f.id);
        saved.push(name);
      }
    });
    const m = one('SELECT thread_id FROM mail_messages WHERE id = ?', mid);
    huddle.sendTo(u.id, { t: 'mail.new', from: fromName, subject, thread_id: m.thread_id });
    audit({ user: u, ip: null }, 'mail.received', mid, { attachments: saved.length, skipped: skipped.length });
    return { ok: true, id: mid, thread_id: m.thread_id, attachments: saved.length, skipped };
  }
  // The webhook address carries a secret, so only the mail service (or whoever has the secret) can deliver mail.
  const secretOk = (given) => {
    const want = String((inbound && inbound.secret) || '');
    if (want.length < 16) return false;
    const a = crypto.createHash('sha256').update(String(given)).digest(), b = crypto.createHash('sha256').update(want).digest();
    return crypto.timingSafeEqual(a, b);
  };
  app.post('/mail/inbound/:secret', require('express').json({ limit: '40mb' }), (req, res) => {
    if (!inboundAddr || !secretOk(req.params.secret)) return res.status(403).json({ error: 'Not allowed.' });
    const p = normalizeInbound(req.body, inboundAddr);
    if (!p) return res.status(400).json({ error: 'Not a message Nexa can read. Use Postmark JSON or CloudMailin JSON (Normalized).' });
    const r = receiveMail(p);
    res.status(r.status || 200).json(r);
  });

  return { receiveMail, secretOk, addressFor };
}

// ---------- iCalendar helpers ----------
const icsLocal = (ms, tz) => {
  const p = TZ.parts(ms, tz);
  const z = (n) => String(n).padStart(2, '0');
  return `${p.y}${z(p.m)}${z(p.d)}T${z(p.h)}${z(p.mi)}${z(p.s)}`;
};
const icsDate = (ms, allDay) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  if (allDay) return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
};
const icsText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {
  const out = [];
  while (line.length > 74) { out.push(line.slice(0, 74)); line = ' ' + line.slice(74); }
  out.push(line);
  return out.join('\r\n');
}
function toIcs(events) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Astute//Nexa Cadence//EN', 'CALSCALE:GREGORIAN'];
  const rr = { daily: 'FREQ=DAILY', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'FREQ=WEEKLY', monthly: 'FREQ=MONTHLY' };
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.id}@nexa`, `DTSTAMP:${icsDate(Date.now())}`);
    // A repeating event keeps its own time zone, so other calendars repeat it on the same local days and hours.
    const zoned = !e.all_day && rr[e.recurrence] && TZ.validTz(e.tz);
    const dt = (ms) => (zoned ? `;TZID=${e.tz}:${icsLocal(ms, e.tz)}` : `:${icsDate(ms)}`);
    lines.push(e.all_day ? `DTSTART;VALUE=DATE:${icsDate(e.start_at, true)}` : `DTSTART${dt(e.start_at)}`);
    lines.push(e.all_day ? `DTEND;VALUE=DATE:${icsDate(e.end_at, true)}` : `DTEND${dt(e.end_at)}`);
    lines.push(`SUMMARY:${icsText(e.title)}`);
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    if (e.location) lines.push(`LOCATION:${icsText(e.location)}`);
    if (rr[e.recurrence]) lines.push(`RRULE:${rr[e.recurrence]}${e.repeat_until ? ';UNTIL=' + icsDate(e.repeat_until) : ''}`);
    if (e.owner_email) lines.push(`ORGANIZER;CN=${icsText(e.owner_name)}:mailto:${e.owner_email}`);
    for (const a of e.attendees || []) lines.push(`ATTENDEE;PARTSTAT=${({ accepted: 'ACCEPTED', declined: 'DECLINED', tentative: 'TENTATIVE' })[a.response] || 'NEEDS-ACTION'}:mailto:${a.addr}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
function parseIcsDate(v, params) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v.trim());
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0', z] = m;
  if (!m[4] || /VALUE=DATE/.test(params)) return { ms: Date.UTC(+y, +mo - 1, +d), allDay: true };
  if (z) return { ms: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s), allDay: false };
  const tzid = (/(?:^|;)TZID=("?)([^;":]+)\1/.exec(params) || [])[2];
  if (TZ.validTz(tzid)) return { ms: TZ.toMs(+y, +mo, +d, +h, +mi, +s, 0, tzid), allDay: false, tz: tzid };
  return { ms: new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime(), allDay: false };
}
function parseIcs(text) {
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const out = [];
  let cur = null;
  const un = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') {
      if (cur && cur.start) {
        const end = cur.end || { ms: cur.start.ms + (cur.start.allDay ? DAY : 3600000), allDay: cur.start.allDay };
        out.push({ title: cur.title || 'Event', description: cur.description || '', location: cur.location || '', start_at: cur.start.ms, end_at: end.ms, all_day: cur.start.allDay, recurrence: cur.recurrence || 'none', tz: cur.start.tz || null });
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const [name, ...params] = line.slice(0, i).split(';');
    const value = line.slice(i + 1);
    const p = params.join(';');
    if (name === 'SUMMARY') cur.title = un(value);
    else if (name === 'DESCRIPTION') cur.description = un(value);
    else if (name === 'LOCATION') cur.location = un(value);
    else if (name === 'DTSTART') cur.start = parseIcsDate(value, p);
    else if (name === 'DTEND') cur.end = parseIcsDate(value, p);
    else if (name === 'RRULE') {
      if (/BYDAY=MO,TU,WE,TH,FR/.test(value)) cur.recurrence = 'weekdays';
      else if (/FREQ=DAILY/.test(value)) cur.recurrence = 'daily';
      else if (/FREQ=WEEKLY/.test(value)) cur.recurrence = 'weekly';
      else if (/FREQ=MONTHLY/.test(value)) cur.recurrence = 'monthly';
    }
  }
  return out;
}

module.exports = { attachRelayCadence, toIcs, parseIcs };
