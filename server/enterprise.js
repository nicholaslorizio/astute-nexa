'use strict';
// Enterprise: for large organizations that need more than the standard Pro plan.
//
// The owner picks a seat count and pays through the same per-seat Stripe Checkout as Pro. After payment the
// workspace is "Enterprise: setting up" and works with Pro limits, and the person who runs the server gets an
// email (NEXA_SALES_EMAIL) to upgrade hosting first. Raised Enterprise limits turn on only once the server's
// NEXA_ENTERPRISE_READY setting names the workspace (see deploy/ENTERPRISE.md). The same address is the
// "Questions? Contact us" link on the Plan card.
const A = require('./auth');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The sales address, or null when it is unset or doesn't look like one email address. */
function salesEmailFrom(v) {
  const s = String(v || '').trim();
  return s && A.validEmail(s) ? s : null;
}

/** NEXA_ENTERPRISE_READY: workspace names on the cloud host, or 1 for a single-workspace server. */
function readyListFrom(v) {
  return String(v || '').split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** Whether this workspace is marked set up. ready is the list above, or true/false. */
function isReadyHere(ready, cloudName) {
  if (Array.isArray(ready)) return ready.includes(cloudName ? String(cloudName).toLowerCase() : '1');
  return ready === true;
}

/**
 * Sends the "an Enterprise workspace was paid for" alert. Without outside mail it goes to the server log,
 * so the alert is never lost silently.
 */
function createEnterpriseAlerts({ salesEmail, smtpUrl, smtpFrom, transport: injected = null, quiet = false }) {
  const to = salesEmailFrom(salesEmail);
  let transport = injected;
  if (!transport && smtpUrl && to) transport = require('nodemailer').createTransport(smtpUrl);
  async function alert({ workspace, ref, seats, ownerName, ownerEmail, testMode }) {
    const subject = `${testMode ? '[Test] ' : ''}Enterprise workspace paid: ${String(workspace).replace(/[\r\n]+/g, ' ')}, ${seats} seats`;
    const steps = [
      'Upgrade hosting before they move in: a paid server with more disk, and a database for a large team.',
      `Then add "${ref}" to NEXA_ENTERPRISE_READY and restart Nexa. That turns on Enterprise limits for this workspace.`,
      'Until then the workspace works with Pro limits, and its owner sees that setup takes up to 2 business days.',
    ];
    const rows = [['Workspace', workspace], ['Workspace id', ref], ['Seats paid for', String(seats)], ['Owner', `${ownerName} (${ownerEmail})`]];
    const html = `<p>An Enterprise checkout was paid${testMode ? ' (Stripe test mode, no real charge)' : ''}.</p>`
      + '<table cellpadding="4" style="border-collapse:collapse">'
      + rows.map(([k, v]) => `<tr><td style="color:#666">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('') + '</table>'
      + '<ol>' + steps.map((s) => `<li>${esc(s)}</li>`).join('') + '</ol>'
      + '<p style="color:#666">Reply to this email to write to the owner.</p>';
    if (!to || !transport) {
      if (!quiet) console.log(`Enterprise: ${subject}. ${steps.join(' ')} (Set NEXA_SALES_EMAIL and outside email to get this by email.)`);
      return { sent: false };
    }
    try {
      await transport.sendMail({ from: smtpFrom || to, to: [to], ...(A.validEmail(ownerEmail) ? { replyTo: ownerEmail } : {}), subject, html });
      return { sent: true };
    } catch (e) {
      if (!quiet) console.error(`Enterprise: could not email the alert (${e.message}). ${subject}. ${steps.join(' ')}`);
      return { sent: false, error: String(e.message || e).slice(0, 200) };
    }
  }
  return { contact: to, alert };
}

module.exports = { createEnterpriseAlerts, salesEmailFrom, readyListFrom, isReadyHere };
