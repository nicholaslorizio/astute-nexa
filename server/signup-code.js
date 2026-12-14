'use strict';
// A code by email before a new workspace is made on the cloud host (server/cloud.js), so the owner's
// address is one they can read. Six digits, good for 10 minutes and 5 tries, sent at most 5 times.
// Codes live in memory only: a restart in the middle means asking for a new one.
// The email is short plain text with no links, which mail filters trust more.
const crypto = require('node:crypto');
const A = require('./auth');

const CODE_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const MAX_SENDS = 5;
const RESEND_GAP_MS = 30 * 1000;
const MAX_PENDING = 5000;

const fail = (status, message) => Object.assign(new Error(message), { status });

/**
 * @param {{ transport: { sendMail: Function }, from: string, now?: () => number, sendsPerIp?: number, sendsPerEmail?: number }} o
 */
function createSignupCodes(o) {
  const now = o.now || (() => Date.now());
  const pending = new Map(); // ticket -> { name, email, hash, exp, tries, sends, sentAt }
  const ipLimit = A.rateLimiter(o.sendsPerIp || 10, 3600 * 1000);
  const emailLimit = A.rateLimiter(o.sendsPerEmail || 5, 3600 * 1000);
  const norm = (e) => String(e || '').trim().toLowerCase();
  const digest = (ticket, code) => crypto.createHash('sha256').update(ticket + '|' + code).digest();
  const prune = () => { const t = now(); for (const [k, v] of pending) if (v.exp < t) pending.delete(k); };

  async function send(p, ticket) {
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    p.hash = digest(ticket, code);
    p.exp = now() + CODE_MS;
    p.tries = 0;
    p.sends++;
    p.sentAt = now();
    const text = `Your Astute Nexa code is ${code}\n\n`
      + `Type it on the sign-up page to finish making your workspace, ${p.name}. It works for 10 minutes.\n\n`
      + 'If you didn\'t ask for this, you can ignore this email.';
    const html = `<p>Your Astute Nexa code is <b style="font-size:20px;letter-spacing:2px">${code}</b></p>`
      + `<p>Type it on the sign-up page to finish making your workspace, ${p.name}. It works for 10 minutes.</p>`
      + '<p>If you didn&#39;t ask for this, you can ignore this email.</p>';
    try {
      await o.transport.sendMail({ from: `"Astute Nexa" <${o.from}>`, to: p.email, subject: `Your Astute Nexa code: ${code}`, text, html });
    } catch {
      throw fail(502, 'We couldn’t send the code just now. Try again in a minute.');
    }
  }

  /** Sends a first code to this email for this workspace address. Returns the ticket the page sends back with the code. */
  async function start({ name, email, ip }) {
    const e = norm(email);
    if (!A.validEmail(e)) throw fail(400, 'Enter a valid email.');
    if (!ipLimit(String(ip || '')) || !emailLimit(e)) throw fail(429, 'Too many codes asked for. Try again in an hour.');
    prune();
    if (pending.size >= MAX_PENDING) throw fail(503, 'Too many sign-ups at once. Try again in a few minutes.');
    const ticket = crypto.randomBytes(18).toString('base64url');
    const p = { name, email: e, sends: 0 };
    await send(p, ticket);
    pending.set(ticket, p);
    return { ticket };
  }

  /** Sends a new code for a ticket, when the last one went out at least 30 seconds ago. */
  async function resend({ ticket, ip }) {
    const p = pending.get(String(ticket || ''));
    if (!p) throw fail(400, 'That sign-up timed out. Start again.');
    if (now() - p.sentAt < RESEND_GAP_MS) throw fail(429, 'Wait a few seconds, then ask for a new code.');
    if (p.sends >= MAX_SENDS) throw fail(429, 'That’s the most codes for one sign-up. Start again in an hour.');
    if (!ipLimit(String(ip || '')) || !emailLimit(p.email)) throw fail(429, 'Too many codes asked for. Try again in an hour.');
    await send(p, ticket);
    return { ok: true };
  }

  /** Checks a typed code. Throws when it doesn't check out; on success the ticket is used up. */
  function check({ ticket, name, email, code }) {
    const t = String(ticket || '');
    const p = pending.get(t);
    if (!p || p.name !== name || p.email !== norm(email)) throw fail(400, 'That sign-up timed out. Start again.');
    if (p.exp < now()) throw fail(400, 'That code has run out. Ask for a new one.');
    if (p.tries >= MAX_TRIES) throw fail(429, 'Too many wrong codes. Ask for a new one.');
    p.tries++;
    const c = String(code || '').replace(/\D/g, '');
    if (c.length !== 6 || !crypto.timingSafeEqual(digest(t, c), p.hash)) {
      throw fail(400, p.tries >= MAX_TRIES ? 'Too many wrong codes. Ask for a new one.' : 'That code isn’t right. Check the email and try again.');
    }
    pending.delete(t);
  }

  return { start, resend, check, pending };
}

module.exports = { createSignupCodes, CODE_MS, MAX_TRIES, MAX_SENDS, RESEND_GAP_MS };
