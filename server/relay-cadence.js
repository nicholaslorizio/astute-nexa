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
const { sanitizeDocHtml, plainText, htmlText } = require('./sanitize');
const TZ = require('./tz');
const { normalizeInbound } = require('./inbound-format');
const INV = require('./invites');

const DAY = 86400000;
const HOUR = 3600000;

const ATTACH_OUT_MAX = 10 * 1024 * 1024; // what most mail servers accept, counted before encoding
const ALIAS = /^[a-z0-9]{6,24}$/;

function attachRelayCadence({ store, auth, filePerm, audit, HttpError, app, wrap, huddle, crews = null, smtpUrl, smtpFrom, transport: injected = null, inbound = null,
  mailbox = null, plan = null, insertFile = null, vaultRef = () => null, maxUpload = 100 * 1024 * 1024, domains = null,
  siteUrl = (req) => `${req.protocol}://${req.get('host')}`, linkBase = '', accounts = null }) {
  const { one, all, run, tx } = store;
  // A connected outside account (the add-on's mail and calendar sync) can send mail and invites for someone,
  // and hears about changes made in Nexa so it can copy them back. Without one, nothing here changes.
  const linkedSender = (user) => (accounts && accounts.sender && user.role !== 'guest' ? accounts.sender(user) : null);
  const calendarSends = (uid) => (accounts && accounts.sendsInvites ? accounts.sendsInvites(uid) : null);
  const tellAccount = (user, change) => { if (accounts && accounts.changed) { try { accounts.changed(user, change); } catch { /* sync catches up on its next run */ } } };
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

  // Who outside mail from this person comes from, and where replies go. On Pro, someone with an address on
  // the workspace's own domain sends from it; someone without one sends from the workspace's own address on its
  // domain (domains.workspaceFrom), with replies to their Relay address; with no domain, from the usual address.
  function senderFor(user) {
    const own = domains ? domains.fromFor(user) : null;
    const ws = !own && domains && typeof domains.workspaceFrom === 'function' ? domains.workspaceFrom() : null;
    const replyTo = own || addressFor(user.id) || user.email;
    const name = String(user.name).replace(/["\\\r\n]/g, '');
    const fallbackFrom = smtpFrom ? `"${name}" <${smtpFrom}>` : `"${name}" <${user.email}>`;
    const domainAddr = own || ws;
    return { own, domainAddr, replyTo, fallbackFrom, from: domainAddr ? `"${name}" <${domainAddr}>` : fallbackFrom };
  }
  async function sendOut(msg, sender, req, ref) {
    // spirit animal faces (:bear-happy:) go out as their plain emoji pair, since outside mail apps can't show Nexa's own pictures
    const P = require('../shared/stickers').plain;
    msg = { ...msg, ...(msg.subject != null ? { subject: P(msg.subject) } : {}), ...(msg.html != null ? { html: P(msg.html) } : {}), ...(msg.text != null ? { text: P(msg.text) } : {}) };
    try { await transport.sendMail(msg); } catch (e) {
      // If the mail service won't send from the domain address (say, it wants each sender added by hand),
      // the mail still goes, from the workspace's usual address, with replies still coming back to the same place.
      if (!sender.domainAddr || !/sender/i.test(String(e && e.message))) throw e;
      await transport.sendMail({ ...msg, from: sender.fallbackFrom });
      audit(req, 'mail.domain_sender_refused', ref, { address: sender.domainAddr, why: String(e.message).slice(0, 200) });
    }
  }

  // ---------- Relay ----------
  function mailRow(m, box, viewer) {
    const atts = all('SELECT f.id, f.title, f.kind, f.size FROM mail_attachments a JOIN files f ON f.id = a.file_id WHERE a.message_id = ?', m.id);
    return {
      id: m.id, thread_id: m.thread_id, from_addr: m.from_addr, from_name: m.from_name, subject: m.subject,
      to: JSON.parse(m.to_list), cc: JSON.parse(m.cc_list), body_html: m.body_html, created_at: m.created_at,
      external_status: m.external_status, folder: box && box.folder, is_read: box ? !!box.is_read : true, starred: box ? !!box.starred : false,
      attachments: atts, mine: !!viewer && m.from_user === viewer,
      invite: viewer && m.from_user === viewer && m.invite_json ? JSON.parse(m.invite_json) : null,
    };
  }

  app.get('/api/mail', auth.requireUser, (req, res) => {
    const asked = String(req.query.folder || '');
    const label = asked.startsWith('label:') ? asked.slice(6).slice(0, 200) : null;
    const folder = label ? asked : ['inbox', 'sent', 'drafts', 'archive', 'trash', 'starred'].includes(asked) ? asked : 'inbox';
    // Custom folders (from an imported mailbox or a connected account) are labels on archived mail.
    const where = label ? 'b.label = ? AND b.folder != \'trash\''
      : folder === 'starred' ? 'b.starred = 1 AND b.folder != \'trash\''
      : folder === 'archive' ? 'b.folder = ? AND b.label IS NULL' : 'b.folder = ?';
    const params = folder === 'starred' ? [req.user.id] : [req.user.id, label || folder];
    const q = String(req.query.q || '').trim().toLowerCase();
    let rows = all(`SELECT m.*, b.folder, b.is_read, b.starred FROM mail_boxes b JOIN mail_messages m ON m.id = b.message_id
      WHERE b.user_id = ? AND ${where} ORDER BY m.created_at DESC LIMIT 500`, ...params);
    if (q) rows = rows.filter((m) => (m.subject + ' ' + m.from_name + ' ' + m.from_addr + ' ' + htmlText(m.body_html)).toLowerCase().includes(q));
    // collapse to newest message per thread
    const seen = new Set();
    const threads = [];
    for (const m of rows) {
      if (seen.has(m.thread_id)) continue;
      seen.add(m.thread_id);
      const count = one('SELECT COUNT(*) AS n FROM mail_boxes b JOIN mail_messages mm ON mm.id = b.message_id WHERE b.user_id = ? AND mm.thread_id = ? AND b.folder != \'trash\'', req.user.id, m.thread_id).n;
      threads.push({ id: m.id, thread_id: m.thread_id, subject: m.subject, from_name: m.from_name, from_addr: m.from_addr, to: JSON.parse(m.to_list),
        created_at: m.created_at, is_read: !!m.is_read, starred: !!m.starred, count,
        preview: htmlText(m.body_html).slice(0, 140) });
    }
    const unread = one("SELECT COUNT(*) AS n FROM mail_boxes WHERE user_id = ? AND folder = 'inbox' AND is_read = 0", req.user.id).n;
    const own = domains ? domains.fromFor(req.user) : null;
    const linked = linkedSender(req.user);
    res.json({ folder, threads, unread, labels: labelsOf(req.user.id), external: !!transport || !!linked,
      my_address: req.user.role === 'guest' ? null : (linked && linked.address) || own || addressFor(req.user.id),
      own_domain: !!own, connected: linked ? { label: linked.label, address: linked.address } : null,
      outside_left: transport && mailCap() ? Math.max(0, mailCap() - usedToday('mail_out_day')) : null });
  });

  const labelsOf = (uid) => all(`SELECT label, COUNT(*) AS count, SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread FROM mail_boxes
    WHERE user_id = ? AND label IS NOT NULL AND folder != 'trash' GROUP BY label ORDER BY label COLLATE NOCASE`, uid);
  app.get('/api/mail/folders', auth.requireUser, (req, res) => res.json({ labels: labelsOf(req.user.id) }));

  app.get('/api/mail/threads/:thread', auth.requireUser, (req, res) => {
    const rows = all(`SELECT m.*, b.folder, b.is_read, b.starred FROM mail_boxes b JOIN mail_messages m ON m.id = b.message_id
      WHERE b.user_id = ? AND m.thread_id = ? ORDER BY m.created_at`, req.user.id, req.params.thread);
    if (!rows.length) throw new HttpError(404, 'Conversation not found.');
    run('UPDATE mail_boxes SET is_read = 1 WHERE user_id = ? AND message_id IN (SELECT id FROM mail_messages WHERE thread_id = ?)', req.user.id, req.params.thread);
    res.json({ messages: rows.map((m) => mailRow(m, m, req.user.id)) });
  });

  app.post('/api/mail', auth.requireUser, wrap(async (req, res) => {
    const b = req.body || {};
    // "@design" sends to everyone in that crew (server/crews.js)
    const ex = (l) => (crews ? crews.expandAddrs(l, req.user) : l);
    const to = ex(splitAddrs(b.to)), cc = ex(splitAddrs(b.cc)), bcc = ex(splitAddrs(b.bcc));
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
    const linked = linkedSender(req.user);
    // the address this mail goes out from, so Sent shows the same address the people it reaches see
    const fromAddr = (linked && linked.address) || (domains ? domains.fromFor(req.user) : null) || req.user.email;
    if (!draft && external.length && !transport && !linked) {
      throw new HttpError(400, `Outside email isn't set up on this workspace yet, so Nexa can't reach ${external.join(', ')}. An owner can add an SMTP server in Settings.`);
    }
    if (req.user.role === 'guest' && external.length) throw new HttpError(403, 'Guests can only email people in this workspace.');
    if (!draft && external.length && plan && !plan.allows('outside_mail', req.user)) throw new HttpError(403, 'Your role is not allowed to email people outside this workspace.');
    // Mail sent through someone's own connected account doesn't count toward the workspace's daily limit.
    if (!draft && external.length && !linked && mailCap() && usedToday('mail_out_day') + external.length > mailCap()) {
      const left = Math.max(0, mailCap() - usedToday('mail_out_day'));
      throw new HttpError(429, `This workspace can email ${mailCap()} outside addresses a day${plan && !plan.isPro() ? ' on Free' : ''}, and has ${left} left today. The count resets at midnight UTC.`);
    }
    // a Cadence invite for a Huddle call, from Share in the call: checked in full only when the mail is sent
    const invite = readInvite(req, b.invite, { strict: !draft });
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
      run(`INSERT INTO mail_messages (id, thread_id, from_user, from_addr, from_name, subject, body_html, to_list, cc_list, created_at, external_status, msg_id, invite_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, mid, threadId, req.user.id, fromAddr, req.user.name, subject || '(no subject)', body,
        JSON.stringify(to), JSON.stringify(cc), now, !draft && external.length ? 'sending' : null, msgId, draft && invite ? JSON.stringify(invite) : null);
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
    // The invite goes on the sender's Cadence calendar, and on the calendars of the people from the workspace it reaches.
    const shared = !draft && invite ? shareInvite(req, invite, [...to, ...cc]) : null;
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
        const sender = senderFor(req.user);
        const msg = { from: sender.from, replyTo: sender.replyTo,
          to: to.filter((a) => external.includes(a)), cc: cc.filter((a) => external.includes(a)), bcc: bcc.filter((a) => external.includes(a)),
          subject: subject || '(no subject)', html: body, messageId: msgId, attachments,
          // outside calendars (Google, Outlook, Apple) show it as an invite with Yes, Maybe and No
          ...(shared && shared.ics ? { icalEvent: { method: 'REQUEST', filename: 'invite.ics', content: shared.ics } } : {}),
          ...(parentMsgId ? { inReplyTo: parentMsgId, references: [parentMsgId] } : {}) };
        try {
          if (linked) {
            // from the person's own mailbox, so it lands in their Sent there too
            const name = String(req.user.name).replace(/["\\\r\n]/g, '');
            await linked.send({ ...msg, from: `"${name}" <${linked.address}>`, replyTo: undefined }, { messageId: mid, threadId });
          } else {
            await sendOut(msg, sender, req, mid);
            addToday('mail_out_day', external.length);
          }
          run("UPDATE mail_messages SET external_status = 'sent' WHERE id = ?", mid);
          if (left.length) return res.status(201).json({ id: mid, thread_id: threadId, not_attached: left, inside, emailed: external, ...(shared ? { invite: shared.out } : {}) });
        } catch (e) {
          run("UPDATE mail_messages SET external_status = 'failed' WHERE id = ?", mid);
          const where = linked ? `${linked.label} refused the message: ` : 'The outside mail server refused the message: ';
          return res.status(502).json({ error: where + String(e.message).slice(0, 200), id: mid });
        }
      }
    }
    res.status(201).json(draft ? { id: mid, thread_id: threadId } : { id: mid, thread_id: threadId, inside, emailed: external, ...(selfOnly ? { self_only: true } : {}), ...(shared ? { invite: shared.out } : {}) });
  }));

  app.patch('/api/mail/:id', auth.requireUser, (req, res) => {
    const box = one('SELECT * FROM mail_boxes WHERE message_id = ? AND user_id = ?', req.params.id, req.user.id);
    if (!box) throw new HttpError(404, 'Message not found.');
    const { folder, is_read, starred, whole_thread } = req.body || {};
    const label = (req.body || {}).label === undefined ? undefined : (plainText((req.body || {}).label, 200).trim() || null);
    const ids = whole_thread
      ? all('SELECT b.message_id FROM mail_boxes b JOIN mail_messages m ON m.id = b.message_id WHERE b.user_id = ? AND m.thread_id = (SELECT thread_id FROM mail_messages WHERE id = ?)', req.user.id, req.params.id).map((r) => r.message_id)
      : [req.params.id];
    for (const id of ids) {
      if (label) {
        // into a custom folder
        const cur = one('SELECT folder FROM mail_boxes WHERE message_id = ? AND user_id = ?', id, req.user.id);
        if (cur && cur.folder !== 'drafts') run("UPDATE mail_boxes SET folder = CASE WHEN folder = 'sent' THEN 'sent' ELSE 'archive' END, label = ? WHERE message_id = ? AND user_id = ?", label, id, req.user.id);
      } else if (folder !== undefined) {
        if (!['inbox', 'archive', 'trash'].includes(folder)) throw new HttpError(400, 'Unknown folder.');
        const cur = one('SELECT folder FROM mail_boxes WHERE message_id = ? AND user_id = ?', id, req.user.id);
        if (cur && cur.folder !== 'sent' && cur.folder !== 'drafts') run('UPDATE mail_boxes SET folder = ?, label = NULL WHERE message_id = ? AND user_id = ?', folder, id, req.user.id);
        else if (cur && folder === 'trash') run("UPDATE mail_boxes SET folder = 'trash' WHERE message_id = ? AND user_id = ?", id, req.user.id);
      }
      if (is_read !== undefined) run('UPDATE mail_boxes SET is_read = ? WHERE message_id = ? AND user_id = ?', is_read ? 1 : 0, id, req.user.id);
      if (starred !== undefined) run('UPDATE mail_boxes SET starred = ? WHERE message_id = ? AND user_id = ?', starred ? 1 : 0, id, req.user.id);
    }
    tellAccount(req.user, { type: 'mail.state', ids, folder: label ? 'archive' : folder, label: label === undefined && folder === undefined ? undefined : label || null,
      is_read: is_read === undefined ? undefined : !!is_read, starred: starred === undefined ? undefined : !!starred });
    res.json({ ok: true });
  });
  app.delete('/api/mail/:id', auth.requireUser, (req, res) => {
    const box = one('SELECT * FROM mail_boxes WHERE message_id = ? AND user_id = ?', req.params.id, req.user.id);
    if (!box || !['trash', 'drafts'].includes(box.folder)) throw new HttpError(400, 'Move the message to the trash first.');
    tellAccount(req.user, { type: 'mail.deleted', ids: [req.params.id] });
    run('DELETE FROM mail_boxes WHERE message_id = ? AND user_id = ?', req.params.id, req.user.id);
    if (!one('SELECT 1 AS x FROM mail_boxes WHERE message_id = ?', req.params.id)) run('DELETE FROM mail_messages WHERE id = ?', req.params.id);
    res.json({ ok: true });
  });

  // A Huddle call link to put in an email. It opens a new private call room, so each email's guests only
  // meet the people from that email. The room shows up in Huddle for the sender, who joins the call there.
  // The link works for a week, and stops a little after a call it was used in ends.
  const RELAY_LINK_TTL = 7 * DAY;
  app.post('/api/mail/call-link', auth.requireUser, (req, res) => {
    const L = huddle.links;
    if (!L) throw new HttpError(404, 'Calls are not available here.');
    L.mayMakeLinks(req.user);
    if (!L.linkMade(req.user.id)) throw new HttpError(429, 'Too many call links. Wait a while, then try again.');
    const subject = plainText((req.body || {}).subject, 120).replace(/\s+/g, ' ').trim();
    const room = L.makeRoom({ ownerId: req.user.id, prefix: 'call', topic: subject ? `Call: ${subject}` : 'Call from Relay' });
    const l = L.makeLink(room.id, req.user.id, { ttlMs: RELAY_LINK_TTL });
    audit(req, 'call.link_made', room.id, { from: 'relay' });
    res.json({ url: siteUrl(req) + l.path, path: l.path, channel_id: room.id, channel_name: room.name, expiresAt: l.expiresAt });
  });

  // ---------- Share in a Huddle call: a Relay email with a Cadence invite ----------
  // Share opens a new email in Relay with a join link and a Cadence invite for the call. The person adds who
  // it goes to and sends it themselves. When it's sent, the invite goes on their Cadence calendar (and the
  // calendars of people in the workspace it reaches), and outside people get it as a calendar invite.
  const isMember = (cid, uid) => !!one('SELECT 1 AS x FROM channel_members WHERE channel_id = ? AND user_id = ?', cid, uid);
  // When the call is a Cadence event's own call that this person organizes and that hasn't ended, the invite is for that event.
  const callEvent = (cid, uid) => one("SELECT * FROM events WHERE call_channel = ? AND owner_id = ? AND ext_readonly = 0 AND recurrence = 'none' AND end_at > ? ORDER BY start_at LIMIT 1", cid, uid, Date.now());
  app.post('/api/mail/call-invite', auth.requireUser, (req, res) => {
    const L = huddle.links;
    if (!L) throw new HttpError(404, 'Calls are not available here.');
    const cid = String((req.body || {}).channel_id || '');
    const c = one('SELECT id, archived FROM channels WHERE id = ?', cid);
    if (!c || !isMember(cid, req.user.id)) throw new HttpError(404, 'Channel not found.');
    if (c.archived) throw new HttpError(400, 'This channel is archived.');
    L.mayMakeLinks(req.user);
    if (!L.linkMade(req.user.id)) throw new HttpError(429, 'Too many call links. Wait a while, then try again.');
    const e = callEvent(cid, req.user.id);
    const now = Date.now();
    // a call happening now is booked from this minute for an hour
    const start = e ? e.start_at : Math.floor(now / 60000) * 60000;
    const end = e ? e.end_at : start + HOUR;
    const l = e ? L.makeLink(cid, req.user.id, { ttlMs: Math.max(e.end_at + DAY - now, DAY), reusable: true }) : L.makeLink(cid, req.user.id);
    audit(req, 'call.link_made', cid, { from: 'share' });
    res.json({ url: siteUrl(req) + l.path, channel_id: cid, title: e ? e.title : `Video call with ${req.user.name}`, start_at: start, end_at: end,
      event_id: e ? e.id : null, now: !e, expiresAt: l.expiresAt });
  });
  /**
   * The invite from a Relay email, or null. strict (when the mail is sent): its call link must still work,
   * and the sender must be in the call's channel. A draft keeps whatever invite it had, so it can be sent later.
   */
  function readInvite(req, v, { strict }) {
    if (!v || typeof v !== 'object') return null;
    const url = String(v.url || '').slice(0, 500);
    const base = siteUrl(req) + linkBase + '/call/';
    const token = url.startsWith(base) ? url.slice(base.length) : '';
    if (!/^[A-Za-z0-9_-]{30,64}$/.test(token)) throw new HttpError(400, 'The invite\'s call link isn\'t right. Remove the invite, then press Invite in the call again.');
    const start = +v.start_at, end = +v.end_at;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > DAY) throw new HttpError(400, 'The invite needs an end time after its start time, on the same day.');
    const out = { channel_id: String(v.channel_id || '').slice(0, 64), url, title: plainText(v.title, 200).trim() || `Video call with ${req.user.name}`,
      start_at: start, end_at: end, tz: TZ.validTz(v.tz) ? v.tz : null, event_id: typeof v.event_id === 'string' ? v.event_id.slice(0, 64) : null, now: !!v.now };
    if (!strict) return out;
    const L = huddle.links;
    const cid = L && L.linkChannel ? L.linkChannel(token) : null;
    if (!cid || cid !== out.channel_id) throw new HttpError(400, 'The call link in this invite has ended. Remove the invite, then press Invite in the call again.');
    if (!isMember(cid, req.user.id)) throw new HttpError(403, 'You are not in this call\'s channel any more, so you can\'t invite people to it.');
    if (out.event_id) {
      const e = callEvent(cid, req.user.id);
      if (!e || e.id !== out.event_id) out.event_id = null;
    }
    return out;
  }
  /**
   * Puts the invite on Cadence: on the call's own event when it has one, otherwise as a new event, with the
   * people the mail goes to (To and Cc, never Bcc) as its guests. Returns the calendar invite for the outside
   * mail, unless a connected calendar (Outlook or Google) sends invites itself.
   */
  function shareInvite(req, inv, addrs) {
    let eid = inv.event_id, invited = [];
    const now = Date.now();
    tx(() => {
      if (eid) {
        const had = all('SELECT addr FROM event_attendees WHERE event_id = ?', eid).map((r) => r.addr);
        const seen = new Set();
        const both = [...had, ...addrs].filter((a) => { const k = a.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
        invited = saveAttendees(eid, both, req.user.id);
      } else {
        eid = A.id('ev');
        run(`INSERT INTO events (id, owner_id, title, description, location, start_at, end_at, all_day, recurrence, repeat_until, tz, color, huddle, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,0,'none',NULL,?,NULL,0,?,?)`, eid, req.user.id, inv.title, '', `Huddle video call: ${inv.url}`, inv.start_at, inv.end_at, inv.tz, now, now);
        invited = saveAttendees(eid, addrs, req.user.id);
      }
    });
    const e = one('SELECT * FROM events WHERE id = ?', eid);
    // the people from the workspace join a scheduled call from its own channel
    if (inv.event_id && e.huddle && e.call_channel && huddle.links) huddle.links.addToRoom(e.call_channel, invited);
    for (const uid of invited) huddle.sendTo(uid, { t: 'event.invite', from: req.user.name, title: e.title, id: eid });
    audit(req, inv.event_id ? 'event.shared' : 'event.created', eid, { attendees: invited.length, from: 'call_share' });
    const via = calendarSends(req.user.id);
    tellAccount(req.user, { type: 'event.saved', id: eid, callUrl: inv.url, notify: !!via });
    const out = { event_id: eid, ...(via ? { via } : {}) };
    if (via) return { out, ics: null };
    const everyone = all('SELECT a.addr, a.response, u.name FROM event_attendees a LEFT JOIN users u ON u.id = a.user_id WHERE a.event_id = ?', eid);
    const ics = INV.inviteIcs(e, { method: 'REQUEST', organizer: { name: req.user.name, email: senderFor(req.user).replyTo }, attendees: everyone, callUrl: inv.url });
    return { out, ics };
  }

  // ---------- Cadence ----------
  function eventRow(e, uid) {
    const attendees = all('SELECT a.addr, a.user_id, a.response, u.name FROM event_attendees a LEFT JOIN users u ON u.id = a.user_id WHERE a.event_id = ?', e.id);
    const owner = one('SELECT name, email FROM users WHERE id = ?', e.owner_id);
    const mine = attendees.find((a) => a.user_id === uid);
    // An invitation from someone else's calendar, copied in by a connected account: it's answered, not edited.
    const readonly = !!e.ext_readonly;
    return { id: e.id, source: e.ext_source || null, readonly, organizer: readonly ? e.ext_organizer || null : null, title: e.title, description: e.description, location: e.location, start_at: e.start_at, end_at: e.end_at, all_day: !!e.all_day,
      recurrence: e.recurrence, repeat_until: e.repeat_until, tz: e.tz || null, color: e.color, huddle: !!e.huddle, owner_id: e.owner_id, owner_name: owner && owner.name,
      owner_email: owner && owner.email, attendees: attendees.map((a) => ({ ...a, outside: !a.user_id })), my_response: e.owner_id === uid ? (readonly ? e.ext_response || 'pending' : 'owner') : (mine ? mine.response : null),
      can_edit: e.owner_id === uid && !readonly, call_channel: e.call_channel || null,
      // only the organizer sees the guest link; guests get it in their invite
      call_path: e.owner_id === uid && e.call_token && huddle.links && huddle.links.linkLive(e.call_token) ? huddle.links.linkPath(e.call_token) : null };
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
      WHERE ((e.owner_id = ? AND (e.ext_readonly = 0 OR COALESCE(e.ext_response, '') != 'declined')) OR (a.user_id = ? AND a.response != 'declined')) AND e.start_at <= ? AND (e.recurrence != 'none' OR e.end_at >= ?)`, uid, uid, to, from);

  app.get('/api/events', auth.requireUser, (req, res) => {
    const from = +req.query.from || Date.now() - 31 * DAY;
    const to = +req.query.to || Date.now() + 62 * DAY;
    if (to - from > 400 * DAY) throw new HttpError(400, 'Ask for a shorter range.');
    const out = [];
    for (const e of eventsFor(req.user.id, from, to)) {
      const base = eventRow(e, req.user.id);
      for (const occ of expand(e, from, to, req.query.tz)) out.push({ ...base, ...occ });
    }
    const pending = all(`SELECT e.* FROM events e JOIN event_attendees a ON a.event_id = e.id WHERE a.user_id = ? AND a.response = 'pending' AND e.end_at >= ?
      UNION SELECT e.* FROM events e WHERE e.owner_id = ? AND e.ext_readonly = 1 AND COALESCE(e.ext_response, 'pending') = 'pending' AND e.end_at >= ?`,
    req.user.id, Date.now(), req.user.id, Date.now()).map((e) => eventRow(e, req.user.id));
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

  // ---------- invites to people outside the workspace ----------
  // Outside guests get a standard calendar invite by email (see invites.js), with a Huddle call link when the
  // event is a video call. Answers come back to the organizer's Relay address, or through the Yes/Maybe/No page.
  function rsvpSecret() {
    let s = metaGet('rsvp_secret');
    if (!s) { s = crypto.randomBytes(32).toString('base64url'); metaSet('rsvp_secret', s); }
    return s;
  }
  const outsideOf = (eventId) => all('SELECT addr, response FROM event_attendees WHERE event_id = ? AND user_id IS NULL', eventId);
  const insideOf = (eventId) => all('SELECT user_id FROM event_attendees WHERE event_id = ? AND user_id IS NOT NULL', eventId).map((r) => r.user_id);
  // when the event's last meeting ends; a repeat with no end date keeps its link for a bit over a year
  const lastEnd = (e) => (e.recurrence === 'none' ? e.end_at : e.repeat_until ? e.repeat_until + (e.end_at - e.start_at) : Date.now() + 400 * DAY);
  const MATERIAL = ['title', 'description', 'location', 'start_at', 'end_at', 'all_day', 'recurrence', 'repeat_until', 'tz', 'huddle'];

  /**
   * A video-call event gets its own private Huddle channel (the organizer and the people from the workspace
   * it invites), and, when outside guests are invited, a guest link that works until a day after the last meeting.
   * Returns the guest link's full address, or null.
   */
  function syncCall(req, e, { newLink = false } = {}) {
    const L = huddle.links;
    if (!L) return null;
    if (!e.huddle) {
      if (e.call_channel) L.archiveRoom(e.call_channel);
      run('UPDATE events SET call_channel = NULL, call_token = NULL WHERE id = ?', e.id);
      return null;
    }
    let cid = e.call_channel;
    const room = cid && one('SELECT archived FROM channels WHERE id = ?', cid);
    if (!room || room.archived) {
      cid = L.makeRoom({ ownerId: e.owner_id, memberIds: insideOf(e.id), prefix: e.title, topic: `Call for ${e.title}` }).id;
      run('UPDATE events SET call_channel = ?, call_token = NULL WHERE id = ?', cid, e.id);
      e.call_token = null;
    } else L.addToRoom(cid, insideOf(e.id));
    if (!outsideOf(e.id).length) return null;
    try { L.mayMakeLinks(req.user); } catch { return null; }
    const until = lastEnd(e) + DAY;
    let token = e.call_token;
    if (token && (newLink || !L.linkLive(token))) { L.endLinkToken(token); token = null; }
    if (token) L.setLinkExpiry(token, until);
    else {
      token = L.makeLink(cid, e.owner_id, { ttlMs: Math.max(until - Date.now(), DAY), reusable: true }).token;
      run('UPDATE events SET call_token = ? WHERE id = ?', token, e.id);
    }
    return siteUrl(req) + L.linkPath(token);
  }

  /**
   * Emails an invite (REQUEST) or a cancellation (CANCEL) to each outside guest in `to`, one mail each so
   * each gets their own answer buttons. Returns { sent, failed, skipped } for Cadence to show.
   */
  async function emailInvites(req, e, { method = 'REQUEST', to, callUrl = null, updated = false }) {
    const out = { sent: [], failed: [], skipped: null };
    if (!to.length) return out;
    // A connected calendar (Outlook or Google) sends its own invitations when the event is copied there,
    // so Nexa doesn't send a second one.
    const via = calendarSends(req.user.id);
    if (via) { out.via = via; return out; }
    if (!transport) { out.skipped = 'Outside email isn\'t set up on this workspace, so outside guests weren\'t emailed.'; return out; }
    if (req.user.role === 'guest' || (plan && !plan.allows('outside_mail', req.user))) { out.skipped = 'Your role can\'t email people outside this workspace, so outside guests weren\'t emailed.'; return out; }
    if (mailCap() && usedToday('mail_out_day') + to.length > mailCap()) {
      out.skipped = `This workspace can email ${mailCap()} outside addresses a day and has ${Math.max(0, mailCap() - usedToday('mail_out_day'))} left today, so outside guests weren't emailed.`;
      return out;
    }
    const sender = senderFor(req.user);
    const organizer = { name: req.user.name, email: sender.replyTo };
    const everyone = all('SELECT a.addr, a.response, u.name FROM event_attendees a LEFT JOIN users u ON u.id = a.user_id WHERE a.event_id = ?', e.id);
    // a cancellation for someone taken off the guest list names only them
    const attendees = method === 'CANCEL' ? to : everyone;
    const ics = INV.inviteIcs(e, { method, organizer, attendees, callUrl });
    const subject = (method === 'CANCEL' ? 'Cancelled: ' : updated ? 'Updated invitation: ' : 'Invitation: ') + e.title;
    for (const g of to) {
      const rsvpUrl = method === 'CANCEL' ? null : `${siteUrl(req)}${linkBase}/rsvp/${e.id}/${INV.rsvpToken(rsvpSecret(), e.id, g.addr)}`;
      const html = INV.inviteHtml(e, { method, organizerName: req.user.name, callUrl: method === 'CANCEL' ? null : callUrl, rsvpUrl, updated });
      const msg = { from: sender.from, replyTo: sender.replyTo, to: g.addr, subject, html, messageId: `<${A.id('inv')}@${idDomain()}>`,
        icalEvent: { method, filename: 'invite.ics', content: ics } };
      try { await sendOut(msg, sender, req, e.id); out.sent.push(g.addr); addToday('mail_out_day', 1); }
      catch (err) { out.failed.push(g.addr); audit(req, 'event.invite_failed', e.id, { to: g.addr, why: String(err && err.message).slice(0, 200) }); }
    }
    if (out.sent.length) audit(req, method === 'CANCEL' ? 'event.cancel_sent' : 'event.invite_sent', e.id, { count: out.sent.length });
    return out;
  }
  const mergeResults = (...rs) => ({ sent: rs.flatMap((r) => r.sent), failed: rs.flatMap((r) => r.failed), skipped: rs.map((r) => r.skipped).find(Boolean) || null,
    ...(rs.some((r) => r.via) ? { via: rs.find((r) => r.via).via } : {}) });

  app.post('/api/events', auth.requireUser, wrap(async (req, res) => {
    const b = req.body || {};
    const v = readEventBody(b);
    const eid = A.id('ev');
    const now = Date.now();
    let invited = [];
    tx(() => {
      run(`INSERT INTO events (id, owner_id, title, description, location, start_at, end_at, all_day, recurrence, repeat_until, tz, color, huddle, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, eid, req.user.id, v.title, v.description, v.location, v.start, v.end, v.all_day, v.recurrence, v.repeat_until, v.tz, v.color, v.huddle, now, now);
      invited = saveAttendees(eid, b.attendees, req.user.id);
    });
    const e = one('SELECT * FROM events WHERE id = ?', eid);
    const callUrl = syncCall(req, e);
    for (const uid of invited) huddle.sendTo(uid, { t: 'event.invite', from: req.user.name, title: v.title, id: eid });
    audit(req, 'event.created', eid, { attendees: invited.length });
    tellAccount(req.user, { type: 'event.saved', id: eid, callUrl, notify: b.notify !== false });
    const invites = b.notify === false ? null : await emailInvites(req, e, { to: outsideOf(eid), callUrl });
    res.status(201).json({ event: eventRow(one('SELECT * FROM events WHERE id = ?', eid), req.user.id), invites });
  }));

  app.patch('/api/events/:id', auth.requireUser, wrap(async (req, res) => {
    const e = visibleEvent(req, req.params.id);
    if (e.owner_id !== req.user.id) throw new HttpError(403, 'Only the organizer can change this event.');
    if (e.ext_readonly) throw new HttpError(403, `This invitation is from ${e.ext_organizer || 'someone else'}'s calendar, so only they can change it. You can answer it.`);
    const b = req.body || {};
    const v = readEventBody({ ...eventRow(e, req.user.id), ...b });
    const before = new Map(outsideOf(e.id).map((g) => [g.addr.toLowerCase(), g]));
    let invited = [];
    const next = { title: v.title, description: v.description, location: v.location, start_at: v.start, end_at: v.end, all_day: v.all_day,
      recurrence: v.recurrence, repeat_until: v.repeat_until, tz: v.tz, huddle: v.huddle };
    const changed = MATERIAL.some((k) => String(e[k] ?? '') !== String(next[k] ?? ''));
    tx(() => {
      run(`UPDATE events SET title = ?, description = ?, location = ?, start_at = ?, end_at = ?, all_day = ?, recurrence = ?, repeat_until = ?, tz = ?, color = ?, huddle = ?, updated_at = ?, seq = seq + ? WHERE id = ?`,
        v.title, v.description, v.location, v.start, v.end, v.all_day, v.recurrence, v.repeat_until, v.tz, v.color, v.huddle, Date.now(), changed ? 1 : 0, e.id);
      if (b.attendees !== undefined) invited = saveAttendees(e.id, b.attendees, req.user.id);
    });
    const after = outsideOf(e.id);
    const afterSet = new Set(after.map((g) => g.addr.toLowerCase()));
    const removed = [...before.values()].filter((g) => !afterSet.has(g.addr.toLowerCase()));
    const added = after.filter((g) => !before.has(g.addr.toLowerCase()));
    const kept = after.filter((g) => before.has(g.addr.toLowerCase()));
    const fresh = one('SELECT * FROM events WHERE id = ?', e.id);
    // Someone taken off the guest list still has the old link, so it stops and the others get a new one.
    const oldUrl = e.call_token && huddle.links && huddle.links.linkLive(e.call_token) ? siteUrl(req) + huddle.links.linkPath(e.call_token) : null;
    const callUrl = syncCall(req, fresh, { newLink: removed.length > 0 });
    const linkChanged = !!oldUrl && callUrl !== oldUrl;
    for (const uid of invited) huddle.sendTo(uid, { t: 'event.invite', from: req.user.name, title: v.title, id: e.id });
    tellAccount(req.user, { type: 'event.saved', id: e.id, callUrl, notify: b.notify !== false });
    let invites = null;
    if (b.notify !== false) {
      // a cancellation needs a newer SEQUENCE than the invite it takes back
      if (removed.length && !changed) run('UPDATE events SET seq = seq + 1 WHERE id = ?', e.id);
      const now = one('SELECT * FROM events WHERE id = ?', e.id);
      const toUpdate = changed || linkChanged ? kept : [];
      invites = mergeResults(
        await emailInvites(req, now, { method: 'CANCEL', to: removed }),
        await emailInvites(req, now, { to: added, callUrl }),
        await emailInvites(req, now, { to: toUpdate, callUrl, updated: true }));
    }
    res.json({ event: eventRow(one('SELECT * FROM events WHERE id = ?', e.id), req.user.id), invites });
  }));

  app.delete('/api/events/:id', auth.requireUser, wrap(async (req, res) => {
    const e = visibleEvent(req, req.params.id);
    if (e.owner_id !== req.user.id) throw new HttpError(403, 'Only the organizer can cancel this event.');
    if (e.ext_readonly) throw new HttpError(403, `This invitation is from ${e.ext_organizer || 'someone else'}'s calendar, so only they can cancel it. You can decline it.`);
    tellAccount(req.user, { type: 'event.deleted', id: e.id, notify: !(req.query.notify === '0' || (req.body || {}).notify === false) });
    const attendees = all('SELECT user_id FROM event_attendees WHERE event_id = ? AND user_id IS NOT NULL', e.id);
    const guests = outsideOf(e.id);
    if (huddle.links && e.call_channel) huddle.links.archiveRoom(e.call_channel);
    run('DELETE FROM events WHERE id = ?', e.id);
    for (const a of attendees) huddle.sendTo(a.user_id, { t: 'event.cancelled', title: e.title });
    const invites = (req.query.notify === '0' || (req.body || {}).notify === false) ? null
      : await emailInvites(req, { ...e, seq: (e.seq || 0) + 1 }, { method: 'CANCEL', to: guests });
    res.json({ ok: true, invites });
  }));

  app.post('/api/events/:id/rsvp', auth.requireUser, (req, res) => {
    const e = visibleEvent(req, req.params.id);
    const r = (req.body || {}).response;
    if (!['accepted', 'declined', 'tentative'].includes(r)) throw new HttpError(400, 'Answer accepted, declined or tentative.');
    if (e.ext_readonly && e.owner_id === req.user.id) {
      run('UPDATE events SET ext_response = ? WHERE id = ?', r, e.id);
      tellAccount(req.user, { type: 'event.rsvp', id: e.id, response: r });
      return res.json({ ok: true });
    }
    const updated = run('UPDATE event_attendees SET response = ? WHERE event_id = ? AND user_id = ?', r, e.id, req.user.id);
    if (!updated.changes) throw new HttpError(400, 'You are the organizer of this event.');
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

  // ---------- answering an invite from the email's Yes, Maybe and No buttons ----------
  // The link opens a page with buttons; the answer is saved only when one is pressed (a POST), so mail
  // scanners that open every link can't answer for the guest.
  const rsvpLimit = A.rateLimiter(60, 15 * 60 * 1000);
  const ANSWERS = { accepted: 'Yes, I\'ll be there', tentative: 'Maybe', declined: 'No, I can\'t make it' };
  const pageEsc = (x) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function rsvpGuest(req) {
    if (!rsvpLimit(req.ip)) throw new HttpError(429, 'Too many tries. Wait a few minutes.');
    const e = one('SELECT * FROM events WHERE id = ?', String(req.params.eid));
    const token = String(req.params.token);
    const g = e && outsideOf(e.id).find((a) => INV.sameToken(INV.rsvpToken(rsvpSecret(), e.id, a.addr), token));
    if (!g) throw new HttpError(404, 'This invite link isn\'t valid any more. The event may have been cancelled or changed.');
    return { e, g };
  }
  function rsvpPage(res, { e, g, note = '', pick = null }) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const owner = one('SELECT name FROM users WHERE id = ?', e.owner_id);
    const btn = (r) => `<button name="r" value="${r}" style="display:block;width:100%;margin:8px 0;padding:12px;border-radius:8px;border:1px solid #ccc;font:inherit;cursor:pointer;${(pick || g.response) === r ? 'background:#2563eb;color:#fff;border-color:#2563eb' : 'background:#fff'}">${ANSWERS[r]}</button>`;
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${pageEsc(e.title)}</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:420px;margin:40px auto;padding:0 16px;color:#111">
<p style="color:#666;margin:0">${pageEsc(owner ? owner.name : 'Someone')} invited ${pageEsc(g.addr)}</p>
<h1 style="font-size:22px;margin:4px 0 8px">${pageEsc(e.title)}</h1><p style="margin:0 0 16px">${pageEsc(INV.whenText(e))}</p>
${note ? `<p style="padding:10px 12px;background:#ecfdf5;border-radius:8px">${pageEsc(note)}</p>` : ''}
<form method="post">${btn('accepted')}${btn('tentative')}${btn('declined')}</form></body></html>`);
  }
  const formBody = require('express').urlencoded({ extended: false, limit: '4kb' });
  app.get('/rsvp/:eid/:token', (req, res) => {
    const x = rsvpGuest(req);
    rsvpPage(res, { ...x, pick: ANSWERS[req.query.r] ? req.query.r : null });
  });
  app.post('/rsvp/:eid/:token', formBody, (req, res) => {
    const x = rsvpGuest(req);
    const r = String((req.body || {}).r || '');
    if (!ANSWERS[r]) throw new HttpError(400, 'Pick Yes, Maybe or No.');
    run('UPDATE event_attendees SET response = ? WHERE event_id = ? AND addr = ? AND user_id IS NULL', r, x.e.id, x.g.addr);
    huddle.sendTo(x.e.owner_id, { t: 'event.rsvp', from: x.g.addr, title: x.e.title, response: r });
    audit({ user: { id: x.e.owner_id }, ip: req.ip }, 'event.rsvp_by_link', x.e.id, { from: x.g.addr, response: r });
    rsvpPage(res, { e: x.e, g: { ...x.g, response: r }, note: `Thanks. Your answer is saved: ${ANSWERS[r]}.` });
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
    // "d-<token>": mail forwarded from one of the workspace's own domains (an add-on's mailDomains, see server/addon.js)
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
    // an answer to a Cadence invite (METHOD:REPLY) marks the guest's answer on the event
    const rsvp = calendarReply(p, String(from).toLowerCase(), targets);
    const results = targets.map((u) => deliver(u, { p, from, fromName, subject, body, list, msgId, refs, skipIcs: !!rsvp }));
    if (rsvp) for (const r of results) r.rsvp = rsvp;
    if (results.some((r) => r.id)) addToday('mail_in_day', 1);
    return results.length === 1 ? results[0] : { ok: true, delivered: results.filter((r) => r.id).length, results };
  }
  /**
   * Reads a guest's answer from their calendar. Only an answer for the address the mail came from counts,
   * and only for an event that the person it was sent to organizes.
   */
  function calendarReply(p, from, targets) {
    const raw = INV.calendarPart(p);
    const r = raw && INV.parseReply(raw);
    const eid = r && INV.eventIdFromUid(r.uid);
    if (!eid) return null;
    const e = one('SELECT id, owner_id, title FROM events WHERE id = ?', eid);
    if (!e || !targets.some((u) => u.id === e.owner_id)) return null;
    const mine = r.attendees.find((a) => a.addr === from);
    if (!mine) return null;
    const ch = run('UPDATE event_attendees SET response = ? WHERE event_id = ? AND addr = ? AND user_id IS NULL', mine.response, e.id, from);
    if (!ch.changes) return null;
    huddle.sendTo(e.owner_id, { t: 'event.rsvp', from, title: e.title, response: mine.response });
    audit({ user: { id: e.owner_id }, ip: null }, 'event.rsvp_by_email', e.id, { from, response: mine.response });
    return { event_id: e.id, response: mine.response };
  }
  function deliver(u, { p, from, fromName, subject, body, list, msgId, refs, skipIcs = false }) {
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
        // the calendar file in an answer to an invite has done its job
        if (skipIcs && (/^text\/calendar|application\/ics/i.test(String(a.ContentType || '')) || /\.ics$/i.test(name))) continue;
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

  /**
   * Mail from the workspace itself (a password reset link), from its usual address, or from the workspace's own
   * address on its domain when an add-on gives one (domains.workspaceFrom). It counts toward the daily outside-mail
   * limit. Returns false when this workspace can't send outside mail.
   */
  async function systemMail({ to, subject, html, from }) {
    if (!transport || !A.validEmail(to)) return false;
    if (mailCap() && usedToday('mail_out_day') + 1 > mailCap()) return false;
    const name = String(from || 'Astute Nexa').replace(/["\\\r\n]/g, '');
    const usual = `"${name}" <${smtpFrom || 'no-reply@' + idDomain()}>`;
    const own = domains && typeof domains.workspaceFrom === 'function' ? domains.workspaceFrom() : null;
    const msg = { from: own ? `"${name}" <${own}>` : usual, to, subject, html };
    try { await transport.sendMail(msg); } catch (e) {
      // the mail service won't send from the domain address: it still goes, from the usual address
      if (!own || !/sender/i.test(String(e && e.message))) throw e;
      await transport.sendMail({ ...msg, from: usual });
    }
    addToday('mail_out_day', 1);
    return true;
  }
  // ---------- mail and events brought in from another service ----------
  // Used by the add-on's account sync and by mailbox imports (.eml, .mbox, .pst). Nothing here sends mail
  // or tells anyone: it files what the person already had elsewhere.
  const FOLDERS = ['inbox', 'sent', 'drafts', 'archive', 'trash'];
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const textHtml = (t) => String(t || '').split(/\r?\n\r?\n+/).map((p) => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join('');
  function attachmentsFolder(u) {
    return one("SELECT * FROM files WHERE owner_id = ? AND kind = 'folder' AND parent_id IS NULL AND title = 'Mail attachments' AND trashed = 0", u.id)
      || insertFile(u, { kind: 'folder', title: 'Mail attachments' });
  }
  function importMail(u, m, { notify = false } = {}) {
    const msgId = m.msgId ? String(m.msgId).trim().slice(0, 400) : null;
    if (msgId) {
      const dup = one('SELECT m.id, m.thread_id FROM mail_messages m JOIN mail_boxes b ON b.message_id = m.id AND b.user_id = ? WHERE m.msg_id = ?', u.id, msgId);
      if (dup) return { id: dup.id, thread_id: dup.thread_id, duplicate: true };
    }
    const threadKey = m.threadKey ? String(m.threadKey).slice(0, 300) : null;
    let threadId = null;
    for (const r of (m.refs || []).slice(-50).reverse()) {
      const t = one('SELECT m.thread_id FROM mail_messages m JOIN mail_boxes b ON b.message_id = m.id AND b.user_id = ? WHERE m.msg_id = ?', u.id, String(r));
      if (t) { threadId = t.thread_id; break; }
    }
    if (!threadId && threadKey) {
      const t = one('SELECT m.thread_id FROM mail_messages m JOIN mail_boxes b ON b.message_id = m.id AND b.user_id = ? WHERE m.ext_thread = ?', u.id, threadKey);
      if (t) threadId = t.thread_id;
    }
    const folder = FOLDERS.includes(m.folder) ? m.folder : 'inbox';
    const label = m.label ? plainText(m.label, 200).trim() || null : null;
    const body = m.html ? sanitizeDocHtml(String(m.html).slice(0, 2_000_000)) : textHtml(String(m.text || '').slice(0, 1_000_000));
    const vault = vaultRef();
    if (vault) vault.checkQuota(u.id, Buffer.byteLength(body)); // throws when storage is full
    const fromAddr = String(m.from || '').trim().toLowerCase().slice(0, 300);
    const date = Number.isFinite(+m.date) && +m.date > 0 ? Math.min(+m.date, Date.now()) : Date.now();
    const addrs = (v) => (Array.isArray(v) ? v : splitAddrs(v)).map((x) => String(x).trim()).filter(Boolean).slice(0, 100);
    const mid = A.id('ml');
    const saved = [], skipped = [];
    tx(() => {
      run(`INSERT INTO mail_messages (id, thread_id, from_user, from_addr, from_name, subject, body_html, to_list, cc_list, created_at, external_status, msg_id, ext_thread)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, mid, threadId || A.id('t'), folder === 'sent' || folder === 'drafts' ? u.id : null, fromAddr,
        plainText(m.fromName || '', 120) || fromAddr, plainText(m.subject || '', 300).trim() || '(no subject)', body,
        JSON.stringify(addrs(m.to)), JSON.stringify(addrs(m.cc)), date, folder === 'sent' ? 'sent' : folder === 'drafts' ? null : 'received', msgId, threadKey);
      run('INSERT INTO mail_boxes (message_id, user_id, folder, is_read, starred, label) VALUES (?,?,?,?,?,?)', mid, u.id,
        folder, m.isRead || folder === 'sent' ? 1 : 0, m.starred ? 1 : 0, label);
      let dir = null;
      for (const a of (m.attachments || []).slice(0, 50)) {
        const name = plainText(a.name || 'attachment', 200) || 'attachment';
        const buf = Buffer.isBuffer(a.buf) ? a.buf : Buffer.from(a.buf || '');
        if (!insertFile || !buf.length || buf.length > maxUpload) { skipped.push(name); continue; }
        try { if (vault) vault.checkQuota(u.id, buf.length); } catch { skipped.push(name); continue; }
        if (!dir) dir = attachmentsFolder(u);
        const mime = /^[\w.+-]+\/[\w.+-]+$/.test(String(a.mime || '')) ? String(a.mime) : 'application/octet-stream';
        const f = insertFile(u, { kind: 'upload', title: name, parent_id: dir.id, blob: buf, mime, size: buf.length });
        run('INSERT OR IGNORE INTO mail_attachments (message_id, file_id) VALUES (?,?)', mid, f.id);
        saved.push(name);
      }
    });
    const row = one('SELECT thread_id FROM mail_messages WHERE id = ?', mid);
    if (notify && folder === 'inbox' && !m.isRead) huddle.sendTo(u.id, { t: 'mail.new', from: m.fromName || fromAddr, subject: m.subject || '(no subject)', thread_id: row.thread_id });
    return { id: mid, thread_id: row.thread_id, attachments: saved.length, skipped };
  }
  function setMailState(u, id, { folder, label, isRead, starred } = {}) {
    if (!one('SELECT 1 AS x FROM mail_boxes WHERE message_id = ? AND user_id = ?', id, u.id)) return false;
    if (label !== undefined || folder !== undefined) {
      const f = FOLDERS.includes(folder) ? folder : label ? 'archive' : null;
      if (f) run('UPDATE mail_boxes SET folder = ?, label = ? WHERE message_id = ? AND user_id = ?', f, f === 'trash' || f === 'drafts' ? null : label || null, id, u.id);
    }
    if (isRead !== undefined) run('UPDATE mail_boxes SET is_read = ? WHERE message_id = ? AND user_id = ?', isRead ? 1 : 0, id, u.id);
    if (starred !== undefined) run('UPDATE mail_boxes SET starred = ? WHERE message_id = ? AND user_id = ?', starred ? 1 : 0, id, u.id);
    return true;
  }
  function removeMail(u, id) {
    run('DELETE FROM mail_boxes WHERE message_id = ? AND user_id = ?', id, u.id);
    if (!one('SELECT 1 AS x FROM mail_boxes WHERE message_id = ?', id)) run('DELETE FROM mail_messages WHERE id = ?', id);
  }
  // An event from a connected calendar. Its guests are kept as addresses only, so it never lands in a
  // colleague's Nexa calendar (their own connected calendar brings it in for them).
  function upsertEvent(u, ev) {
    const start = +ev.start_at;
    // Nexa events last up to 60 days; a longer one (a sabbatical) is kept to its first 60.
    const v = readEventBody({ ...ev, start_at: start, end_at: Math.min(+ev.end_at, start + 60 * DAY) });
    const now = Date.now();
    const cur = ev.id ? one('SELECT * FROM events WHERE id = ? AND owner_id = ?', ev.id, u.id) : null;
    const eid = cur ? cur.id : A.id('ev');
    const ro = ev.readonly ? 1 : 0;
    tx(() => {
      if (cur) {
        run(`UPDATE events SET title = ?, description = ?, location = ?, start_at = ?, end_at = ?, all_day = ?, recurrence = ?, repeat_until = ?, tz = ?,
          updated_at = ?, ext_source = ?, ext_readonly = ?, ext_response = ?, ext_organizer = ? WHERE id = ?`, v.title, v.description, v.location, v.start, v.end, v.all_day,
          v.recurrence, v.repeat_until, v.tz, now, ev.source || cur.ext_source, ro, ro ? ev.response || 'pending' : null, ro ? plainText(ev.organizer || '', 200) : null, eid);
      } else {
        run(`INSERT INTO events (id, owner_id, title, description, location, start_at, end_at, all_day, recurrence, repeat_until, tz, color, huddle, created_at, updated_at,
          ext_source, ext_readonly, ext_response, ext_organizer) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, eid, u.id, v.title, v.description, v.location, v.start, v.end,
          v.all_day, v.recurrence, v.repeat_until, v.tz, null, 0, now, now, ev.source || null, ro, ro ? ev.response || 'pending' : null, ro ? plainText(ev.organizer || '', 200) : null);
      }
      if (Array.isArray(ev.attendees)) {
        const keep = new Map(all('SELECT addr, user_id FROM event_attendees WHERE event_id = ?', eid).map((r) => [r.addr.toLowerCase(), r.user_id]));
        run('DELETE FROM event_attendees WHERE event_id = ?', eid);
        for (const g of ev.attendees.slice(0, 200)) {
          const addr = String(g.addr || '').trim();
          if (!validAddr(addr) || addr.toLowerCase() === String(u.email).toLowerCase()) continue;
          const resp = ['accepted', 'declined', 'tentative', 'pending'].includes(g.response) ? g.response : 'pending';
          run('INSERT OR IGNORE INTO event_attendees (event_id, user_id, addr, response) VALUES (?,?,?,?)', eid, keep.get(addr.toLowerCase()) || null, addr, resp);
        }
      }
    });
    return { id: eid, created: !cur };
  }
  function setAttendeeResponses(eventId, list) {
    for (const g of list || []) {
      if (!['accepted', 'declined', 'tentative', 'pending'].includes(g.response)) continue;
      run('UPDATE event_attendees SET response = ? WHERE event_id = ? AND lower(addr) = lower(?) AND user_id IS NULL', g.response, eventId, String(g.addr || ''));
    }
  }
  function deleteEvent(u, id) {
    const e = one('SELECT * FROM events WHERE id = ? AND owner_id = ?', id, u.id);
    if (!e) return false;
    if (huddle.links && e.call_channel) huddle.links.archiveRoom(e.call_channel);
    run('DELETE FROM events WHERE id = ?', id);
    return true;
  }
  const eventById = (id) => {
    const e = one('SELECT * FROM events WHERE id = ?', id);
    return e ? { ...e, attendees: all('SELECT addr, user_id, response FROM event_attendees WHERE event_id = ?', id) } : null;
  };
  const messageById = (u, id) => {
    const m = one('SELECT m.*, b.folder, b.is_read, b.starred, b.label FROM mail_messages m JOIN mail_boxes b ON b.message_id = m.id AND b.user_id = ? WHERE m.id = ?', u.id, id);
    return m ? { ...m, to: JSON.parse(m.to_list), cc: JSON.parse(m.cc_list) } : null;
  };
  const syncApi = { importMail, setMailState, removeMail, upsertEvent, setAttendeeResponses, deleteEvent, eventById, messageById };

  return { receiveMail, secretOk, addressFor, systemMail, canSend: () => !!transport, syncApi };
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
