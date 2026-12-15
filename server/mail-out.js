'use strict';
// Sending mail to outside addresses.
//
// Two ways, picked from the environment (see deploy/MAIL.md):
//  - Brevo's web API (NEXA_BREVO_API_KEY). It goes over normal HTTPS, so it works on hosts that block
//    mail ports, like Render's free plan, which blocks ports 25, 465 and 587.
//  - Any SMTP server (NEXA_SMTP_URL), for your own server or a paid host.
// Both take the same message shape as nodemailer's sendMail, so Relay doesn't care which one runs.

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';

// '"Name" <a@b.c>' or 'a@b.c' -> { name, email }
function parseAddress(v) {
  const s = String(v || '').trim();
  const m = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+)>\s*$/.exec(s);
  if (m) return m[1].trim() ? { name: m[1].trim(), email: m[2] } : { email: m[2] };
  return { email: s };
}
const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(parseAddress).filter((a) => a.email);

/** A transport that sends through Brevo's transactional email API. */
function createBrevoTransport(apiKey, { fetch: doFetch = (...a) => fetch(...a), url = BREVO_URL } = {}) {
  return {
    kind: 'brevo',
    async sendMail(msg) {
      const to = list(msg.to), cc = list(msg.cc), bcc = list(msg.bcc);
      if (!to.length && !cc.length && !bcc.length) throw new Error('No one to send to.');
      // Brevo's API takes no raw MIME parts, so a calendar invite (nodemailer's icalEvent) goes as an .ics file.
      // Apple Calendar and Outlook open it as an invite; Gmail shows it as a file to add, and the email's own
      // Yes, Maybe and No buttons work everywhere.
      const atts = [...(msg.attachments || [])];
      if (msg.icalEvent && msg.icalEvent.content) atts.push({ filename: msg.icalEvent.filename || 'invite.ics', content: Buffer.from(String(msg.icalEvent.content)) });
      // extra headers the message names, like the List-Unsubscribe pair on marketing email (server/marketing.js)
      const headers = { ...(msg.headers && typeof msg.headers === 'object' ? msg.headers : {}) };
      if (msg.messageId) headers['Message-ID'] = msg.messageId;
      if (msg.inReplyTo) headers['In-Reply-To'] = msg.inReplyTo;
      if (msg.references) headers.References = [].concat(msg.references).join(' ');
      const body = {
        sender: parseAddress(msg.from),
        // Brevo wants at least one "to"; when the mail only has cc or bcc, the first of those moves up.
        to: to.length ? to : (cc.length ? [cc.shift()] : [bcc.shift()]),
        ...(cc.length ? { cc } : {}),
        ...(bcc.length ? { bcc } : {}),
        ...(msg.replyTo ? { replyTo: parseAddress(msg.replyTo) } : {}),
        subject: String(msg.subject || '(no subject)'),
        htmlContent: String(msg.html || '<p></p>'),
        // a plain-text copy beside the HTML, when the mail has one: spam filters like mail that has both
        ...(msg.text ? { textContent: String(msg.text) } : {}),
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(atts.length ? { attachment: atts.map((a) => ({ name: a.filename, content: Buffer.from(a.content).toString('base64') })) } : {}),
      };
      let res;
      try {
        res = await doFetch(url, { method: 'POST', headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
      } catch (e) { throw new Error('Could not reach Brevo: ' + (e && e.message)); }
      const text = await res.text().catch(() => '');
      if (!res.ok) {
        let why = text;
        try { const j = JSON.parse(text); why = j.message || j.code || text; } catch { /* plain text */ }
        throw new Error(`Brevo said ${res.status}: ${String(why).slice(0, 200)}`);
      }
      let id = null;
      try { id = JSON.parse(text).messageId || null; } catch { /* fine */ }
      return { messageId: id };
    },
  };
}

/**
 * The outside mail settings from the environment.
 * @returns {{ transport: object|null, from: string|null, via: 'brevo'|'smtp'|null }}
 */
function outsideMailFromEnv(env = process.env) {
  const from = String(env.NEXA_MAIL_FROM || env.NEXA_SMTP_FROM || '').trim() || null;
  const key = String(env.NEXA_BREVO_API_KEY || '').trim();
  if (key) return { transport: createBrevoTransport(key), from, via: 'brevo' };
  const smtp = String(env.NEXA_SMTP_URL || '').trim();
  if (smtp) return { transport: null, smtpUrl: smtp, from, via: 'smtp' };
  return { transport: null, from, via: null };
}

module.exports = { createBrevoTransport, outsideMailFromEnv, parseAddress, BREVO_URL };
