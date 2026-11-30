'use strict';
// Turns mail posted by an inbound mail service into the one shape Nexa reads (Postmark's JSON).
// Postmark's JSON passes through as it is. CloudMailin's "JSON (Normalized)" format is translated:
//   { envelope: { to, recipients, from }, headers: { From, To, Subject, Message-ID, ... },
//     plain, html, attachments: [{ file_name, content_type, content (base64) }] }
// The part of the address after "+" says who the mail is for, so it is read from the address the
// mail was delivered to (the envelope), not from anything the sender wrote in the message.

const isPostmark = (p) => !!p && typeof p === 'object' && (p.MailboxHash !== undefined || p.FromFull !== undefined || Array.isArray(p.Headers));
const isCloudMailin = (p) => !!p && typeof p === 'object' && !isPostmark(p) && !!p.envelope && typeof p.envelope === 'object';

// header names come as "Message-ID", "message_id" or "message-id"; values as text or a list of texts
function headerMap(h) {
  const out = {};
  if (!h || typeof h !== 'object' || Array.isArray(h)) return out;
  for (const [k, v] of Object.entries(h)) {
    const key = String(k).toLowerCase().replace(/_/g, '-');
    const vals = (Array.isArray(v) ? v : [v]).filter((x) => x !== null && x !== undefined && typeof x !== 'object').map(String);
    if (vals.length) out[key] = (out[key] || []).concat(vals);
  }
  return out;
}

// "Pat <pat@x.com>, sam@y.com" -> [{ Email, Name }]
function parseAddresses(s) {
  const out = [];
  for (const part of String(s || '').match(/(?:"[^"]*"|[^,"])+/g) || []) {
    const m = part.match(/^\s*(.*?)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/);
    const email = (m ? m[2] : part).trim().replace(/^<|>$/g, '');
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) continue;
    out.push({ Email: email, Name: m ? m[1].replace(/^"|"$/g, '').trim() : '' });
  }
  return out;
}

// the text after "+" in the first delivered address whose mailbox is the inbound address's mailbox
function hashFor(addresses, inboundAddr) {
  if (!inboundAddr) return '';
  const [inLocal, inDomain] = String(inboundAddr).toLowerCase().split('@');
  const base = inLocal.split('+')[0];
  for (const a of addresses) {
    const [local, domain] = String(a || '').toLowerCase().trim().split('@');
    if (!local || domain !== inDomain) continue;
    const i = local.indexOf('+');
    if (i > 0 && local.slice(0, i) === base) return local.slice(i + 1);
  }
  return '';
}

function fromCloudMailin(p, inboundAddr) {
  const env = p.envelope || {};
  const h = headerMap(p.headers);
  const first = (k) => (h[k] ? h[k][0] : '');
  const delivered = [].concat(Array.isArray(env.recipients) ? env.recipients : [], env.to ? [env.to] : []).map(String);
  const from = parseAddresses(first('from'))[0] || (env.from ? { Email: String(env.from), Name: '' } : { Email: '', Name: '' });
  const to = parseAddresses((h.to || []).join(', '));
  const cc = parseAddresses((h.cc || []).join(', '));
  const Headers = [];
  for (const [k, vals] of Object.entries(h)) for (const v of vals) Headers.push({ Name: k, Value: v });
  const Attachments = (Array.isArray(p.attachments) ? p.attachments : []).map((a) => ({
    Name: a && (a.file_name || a.filename || a.name) || 'attachment',
    ContentType: a && (a.content_type || a.contentType) || '',
    Content: a && typeof a.content === 'string' ? a.content : '', // a file kept at a link instead is skipped
  }));
  return {
    From: from.Email, FromName: from.Name, FromFull: from,
    To: to.map((x) => x.Email).join(', '), ToFull: to, Cc: cc.map((x) => x.Email).join(', '), CcFull: cc,
    MailboxHash: hashFor(delivered, inboundAddr),
    Subject: first('subject'), TextBody: typeof p.plain === 'string' ? p.plain : '', HtmlBody: typeof p.html === 'string' ? p.html : '',
    Headers, Attachments,
  };
}

// returns Postmark-shaped mail, or null when the body is neither format
function normalizeInbound(p, inboundAddr) {
  if (isPostmark(p)) return p;
  if (isCloudMailin(p)) return fromCloudMailin(p, inboundAddr);
  return null;
}

module.exports = { normalizeInbound, parseAddresses, hashFor, headerMap };
