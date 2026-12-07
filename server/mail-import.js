'use strict';
// Bringing a mailbox over from a file: one message (.eml), a mailbox (.mbox, sent in pieces the browser
// splits at message boundaries) or an Outlook data file (.pst, sent in chunks and read in the background).
// Every message keeps its date, folder, read state and attachments, and goes through relay.importMail,
// which skips a message already in the mailbox, so the same file can be imported twice safely.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { simpleParser } = require('mailparser');

const MB = 1024 * 1024;
const PST_MAX = 4 * 1024 * MB; // an Outlook data file up to 4 GB
const CHUNK_MAX = 16 * MB;

// Where a folder from another mail app lands in Relay: its own folders for the usual ones, and Archive with
// the folder's name as a label for the rest. Spam, the outbox and Outlook's non-mail folders are left out.
const ROOTS = /^(top of (personal folders|outlook data file|information store)|root - (mailbox|public)|ipm_subtree|personal folders|outlook data file|\[gmail\]|\[google mail\]|mailbox)$/i;
const PLACES = {
  inbox: 'inbox', 'sent items': 'sent', sent: 'sent', 'sent mail': 'sent', 'sent messages': 'sent', drafts: 'drafts', draft: 'drafts',
  'deleted items': 'trash', 'deleted messages': 'trash', trash: 'trash', bin: 'trash', archive: 'archive', archives: 'archive', 'all mail': 'archive',
};
const LEAVE_OUT = new Set(['junk email', 'junk e-mail', 'junk', 'spam', 'outbox', 'sync issues', 'conversation history', 'rss feeds', 'rss subscriptions',
  'calendar', 'contacts', 'tasks', 'notes', 'journal', 'quick step settings', 'conflicts', 'local failures', 'server failures', 'search folders',
  'yammer root', 'files', 'social activity notifications', 'suggested contacts', 'externalcontacts', 'recoverable items', 'templates']);
function placeFor(name) {
  const parts = String(name || '').replace(/\\/g, '/').split('/').map((s) => s.trim()).filter(Boolean);
  while (parts.length && ROOTS.test(parts[0])) parts.shift();
  if (!parts.length) return { folder: 'inbox' };
  const top = parts[0].toLowerCase();
  if (LEAVE_OUT.has(top)) return null;
  if (PLACES[top] === 'trash') return { folder: 'trash' };
  if (parts.length === 1 && PLACES[top]) return { folder: PLACES[top] };
  const rest = PLACES[top] ? parts.slice(1) : parts;
  return { folder: 'archive', label: rest.join('/').slice(0, 200) };
}

// A Gmail export says where each message was in an X-Gmail-Labels line.
const GMAIL_SYSTEM = new Set(['important', 'opened', 'unread', 'starred', 'archived', 'inbox', 'sent', 'drafts', 'trash', 'spam', 'chat', 'sent mail']);
function placeFromGmail(labels) {
  const list = String(labels).split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const has = (x) => list.some((l) => l.toLowerCase() === x);
  if (has('spam') || has('chat')) return null;
  const own = list.find((l) => !GMAIL_SYSTEM.has(l.toLowerCase()) && !/^category /i.test(l));
  const folder = has('trash') ? 'trash' : has('drafts') ? 'drafts' : has('sent') ? 'sent' : has('inbox') ? 'inbox' : 'archive';
  return { folder, label: folder === 'archive' && own ? own.slice(0, 200) : null, isRead: !has('unread'), starred: has('starred') };
}

const addrList = (a) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => (x && x.value) || []).map((v) => v.address).filter(Boolean);

/** A parsed message in the shape relay.importMail takes. */
function fromParsed(p, place) {
  const refs = [].concat(p.references || [], p.inReplyTo || []).filter(Boolean);
  const from = (p.from && p.from.value && p.from.value[0]) || {};
  return {
    msgId: p.messageId || null,
    refs,
    from: from.address || '',
    fromName: from.name || '',
    to: addrList(p.to),
    cc: addrList(p.cc),
    subject: p.subject || '',
    html: p.html || null,
    text: p.text || '',
    date: p.date ? p.date.getTime() : null,
    folder: place.folder,
    label: place.label || null,
    isRead: place.isRead !== undefined ? place.isRead : place.folder !== 'inbox',
    starred: !!place.starred,
    // pictures shown inside the message body come with it; everything else is kept as an attachment
    attachments: (p.attachments || []).filter((a) => !a.related).map((a) => ({ name: a.filename || 'attachment', buf: a.content, mime: a.contentType })),
  };
}

// Thunderbird's own flags: read, starred, deleted.
function mozillaFlags(raw) {
  const m = /^X-Mozilla-Status:\s*([0-9a-f]{1,4})/im.exec(raw.slice(0, 20000));
  if (!m) return {};
  const n = parseInt(m[1], 16);
  return { isRead: !!(n & 1), starred: !!(n & 4), deleted: !!(n & 8) };
}

/** Splits mbox text (read as latin1, so every byte is kept) into the raw messages in it. */
function splitMbox(text) {
  const out = [];
  // a separator line names a sender and then a weekday, so a body line that starts "From the desk of" isn't one
  const re = /(?:^|\r?\n)From \S* +(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b[^\r\n]*\r?\n/g;
  let m, start = -1;
  while ((m = re.exec(text))) {
    if (start >= 0) out.push(text.slice(start, m.index));
    start = m.index + m[0].length;
  }
  if (start >= 0) out.push(text.slice(start));
  else if (text.trim()) out.push(text); // a piece with no From line: one message
  return out.map((s) => s.replace(/^>(>*From )/gm, '$1'));
}

function attachMailImport({ app, auth, audit, HttpError, wrap, relay, tmpDir = os.tmpdir() }) {
  const bad = (msg) => new HttpError(400, msg);
  const tally = () => ({ imported: 0, duplicates: 0, left_out: 0, failed: 0, attachments_skipped: 0, full: false, error: null });

  async function importRaw(u, raw, place, t) {
    if (!place) { t.left_out++; return; }
    let parsed;
    try { parsed = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: false }); } catch { t.failed++; return; }
    const r = relay.importMail(u, fromParsed(parsed, place));
    if (r.duplicate) t.duplicates++;
    else { t.imported++; t.attachments_skipped += (r.skipped || []).length; }
  }
  // A full workspace stops the import; anything else wrong with one message only skips that message.
  async function each(t, fn) {
    try { await fn(); } catch (e) {
      if (e && e.status === 507) { t.full = true; t.error = e.message; return false; }
      t.failed++;
    }
    return true;
  }

  // ---------- .eml and pieces of an .mbox ----------
  app.post('/api/mail/import', auth.requireUser, wrap(async (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('The file was empty.');
    const kind = String(req.get('x-kind') || 'eml');
    const source = req.get('x-folder') ? decodeURIComponent(req.get('x-folder')) : '';
    const t = tally();
    if (kind === 'eml') {
      await each(t, () => importRaw(req.user, buf, placeFor(source), t));
    } else if (kind === 'mbox') {
      for (const raw of splitMbox(buf.toString('latin1'))) {
        const head = raw.slice(0, 20000);
        const gl = /^X-Gmail-Labels:\s*(.*(?:\r?\n[ \t].*)*)/im.exec(head);
        const flags = mozillaFlags(head);
        let place = gl ? placeFromGmail(gl[1].replace(/\r?\n[ \t]/g, ' ')) : placeFor(source);
        if (place && !gl && flags.isRead !== undefined) place = { ...place, isRead: flags.isRead, starred: flags.starred };
        if (flags.deleted) place = null;
        if (!(await each(t, () => importRaw(req.user, Buffer.from(raw, 'latin1'), place, t)))) break;
      }
    } else throw bad('Send an .eml or .mbox file.');
    if (t.imported) audit(req, 'mail.imported', null, { kind, count: t.imported });
    res.json(t);
  }));

  // ---------- Outlook data files (.pst) ----------
  const uploads = new Map(); // upload id -> { user, file, size }
  const jobs = new Map(); // job id -> { user, state, ...tally }
  const sweep = () => {
    const old = Date.now() - 6 * 3600 * 1000;
    for (const [id, x] of uploads) if (x.at < old) { fs.rm(x.file, { force: true }, () => {}); uploads.delete(id); }
    for (const [id, j] of jobs) if (j.at < old && j.state !== 'running') jobs.delete(id);
  };
  const mine = (map, id, u) => { const x = map.get(String(id)); if (!x || x.user !== u.id) throw new HttpError(404, 'That import was not found. Start it again.'); return x; };

  app.post('/api/mail/import/pst/start', auth.requireUser, (req, res) => {
    sweep();
    const size = +req.query.size || 0;
    if (size > PST_MAX) throw bad('That Outlook file is over 4 GB. Export a smaller part of the mailbox from Outlook (File > Open & Export > Import/Export) and import that.');
    for (const x of uploads.values()) if (x.user === req.user.id) throw new HttpError(409, 'An Outlook file is already being sent. Wait for it to finish.');
    const id = crypto.randomBytes(12).toString('hex');
    const file = path.join(tmpDir, `nexa-pst-${id}.pst`);
    fs.writeFileSync(file, '');
    uploads.set(id, { user: req.user.id, file, size: 0, at: Date.now() });
    res.json({ upload: id, chunk: 8 * MB });
  });
  app.post('/api/mail/import/pst/:upload/chunk', auth.requireUser, (req, res) => {
    const up = mine(uploads, req.params.upload, req.user);
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('That piece of the file was empty.');
    if (buf.length > CHUNK_MAX) throw bad('That piece of the file is too big.');
    if (+req.query.offset !== up.size) return res.status(409).json({ error: 'Out of order.', size: up.size });
    if (up.size + buf.length > PST_MAX) throw bad('That Outlook file is over 4 GB.');
    fs.appendFileSync(up.file, buf);
    up.size += buf.length; up.at = Date.now();
    res.json({ size: up.size });
  });
  app.delete('/api/mail/import/pst/:upload', auth.requireUser, (req, res) => {
    const up = mine(uploads, req.params.upload, req.user);
    fs.rm(up.file, { force: true }, () => {});
    uploads.delete(req.params.upload);
    res.json({ ok: true });
  });
  app.post('/api/mail/import/pst/:upload/finish', auth.requireUser, (req, res) => {
    const up = mine(uploads, req.params.upload, req.user);
    uploads.delete(req.params.upload);
    const id = crypto.randomBytes(12).toString('hex');
    const job = { user: req.user.id, state: 'running', folder: null, at: Date.now(), ...tally() };
    jobs.set(id, job);
    const u = req.user;
    readPst(u, up.file, job)
      .catch((e) => { job.error = job.error || (e && e.message) || 'The file could not be read.'; job.failedFile = true; })
      .finally(() => {
        fs.rm(up.file, { force: true }, () => {});
        job.state = job.failedFile ? 'failed' : 'done'; job.folder = null; job.at = Date.now();
        if (job.imported) audit({ user: u, ip: req.ip }, 'mail.imported', null, { kind: 'pst', count: job.imported });
      });
    res.status(202).json({ job: id });
  });
  app.get('/api/mail/import/jobs/:id', auth.requireUser, (req, res) => {
    const j = mine(jobs, req.params.id, req.user);
    const { user, at, failedFile, ...out } = j;
    res.json(out);
  });

  async function readPst(u, file, job) {
    let PSTFile, PSTAttachment;
    try { ({ PSTFile, PSTAttachment } = require('pst-extractor')); } catch { throw new Error('Outlook files can’t be read on this server.'); }
    let pst;
    try { pst = new PSTFile(file); } catch { throw new Error('That file isn’t an Outlook data file Nexa can read. It may be damaged or password protected.'); }
    let n = 0;
    const pause = () => new Promise((r) => setImmediate(r)); // keeps the server answering others
    async function walk(folder, trail) {
      if (job.full) return;
      const name = folder.displayName || '';
      const here = trail ? `${trail}/${name}` : name;
      const cls = String(folder.containerClass || '');
      if (folder.contentCount > 0 && (!cls || /^IPF\.Note/i.test(cls))) {
        const place = placeFor(here);
        job.folder = here.replace(/^(Top of [^/]+|Root - Mailbox|IPM_SUBTREE)\/?/i, '') || 'Inbox';
        let msg = folder.getNextChild();
        while (msg && !job.full) {
          const m = msg;
          if (/^IPM\.(Note|Schedule\.Meeting)/i.test(String(m.messageClass || 'IPM.Note'))) {
            if (!place) job.left_out++;
            else await each(job, async () => {
              const r = relay.importMail(u, await fromPst(m, place, PSTAttachment));
              if (r.duplicate) job.duplicates++;
              else { job.imported++; job.attachments_skipped += (r.skipped || []).length; }
            });
          }
          if (++n % 25 === 0) await pause();
          msg = folder.getNextChild();
        }
      }
      if (folder.hasSubfolders) for (const sub of folder.getSubFolders()) await walk(sub, here);
    }
    try { await walk(pst.getRootFolder(), ''); } finally { try { pst.close(); } catch { /* already closed */ } }
  }

  async function fromPst(m, place, PSTAttachment) {
    // the headers the message arrived with say who and when best; Outlook's own fields fill in the rest
    let head = null;
    const th = String(m.transportMessageHeaders || '');
    if (th.trim()) { try { head = await simpleParser(th.replace(/\r?\n\r?\n[\s\S]*$/, '') + '\r\n\r\nx', { skipTextToHtml: true }); } catch { head = null; } }
    const smtp = (a) => (a && !String(a).startsWith('/') && String(a).includes('@') ? String(a) : '');
    const to = [], cc = [];
    for (let i = 0; i < Math.min(m.numberOfRecipients || 0, 200); i++) {
      try {
        const r = m.getRecipient(i);
        const addr = smtp(r && r.smtpAddress) || smtp(r && r.emailAddress);
        if (addr) (r.recipientType === 2 ? cc : r.recipientType === 1 ? to : []).push(addr);
      } catch { /* one unreadable recipient */ }
    }
    const attachments = [];
    for (let i = 0; i < Math.min(m.numberOfAttachments || 0, 50); i++) {
      try {
        const a = m.getAttachment(i);
        if (a.attachMethod !== PSTAttachment.ATTACHMENT_METHOD_BY_VALUE) continue; // links and attached emails aren't files
        const s = a.fileInputStream;
        if (!s) continue;
        const len = Number(s.length);
        if (!len || len > 100 * MB) continue;
        const buf = Buffer.alloc(len);
        s.readCompletely(buf);
        attachments.push({ name: a.longFilename || a.filename || 'attachment', buf, mime: a.mimeTag });
      } catch { /* one unreadable attachment */ }
    }
    const date = (m.clientSubmitTime || m.messageDeliveryTime);
    return {
      msgId: (head && head.messageId) || m.internetMessageId || null,
      refs: head ? [].concat(head.references || [], head.inReplyTo || []).filter(Boolean) : [],
      from: (head && head.from && head.from.value[0] && head.from.value[0].address) || smtp(m.senderEmailAddress) || smtp(m.sentRepresentingEmailAddress),
      fromName: (head && head.from && head.from.value[0] && head.from.value[0].name) || m.senderName || '',
      to: head && addrList(head.to).length ? addrList(head.to) : to,
      cc: head && addrList(head.cc).length ? addrList(head.cc) : cc,
      subject: m.subject || '',
      html: m.bodyHTML || null,
      text: m.body || '',
      date: date ? date.getTime() : head && head.date ? head.date.getTime() : null,
      folder: place.folder,
      label: place.label || null,
      isRead: place.folder === 'inbox' ? !!m.isRead : true,
      starred: false,
      attachments,
    };
  }

  return { placeFor, splitMbox };
}

module.exports = { attachMailImport, placeFor, placeFromGmail, splitMbox };

