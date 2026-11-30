'use strict';
// Calendar invites to people outside the workspace (iTIP over email, RFC 5546 and 6047).
//
// Cadence sends each outside guest a standard invite: the event as an iCalendar file with METHOD:REQUEST
// (a new or changed event) or METHOD:CANCEL. Google Calendar, Outlook and Apple Calendar read these.
// The organizer's address in the invite is their Relay address, so when a guest answers in their own
// calendar, the answer (METHOD:REPLY) comes back through the inbound mail service and Cadence marks it.
// Every invite also has Yes, Maybe and No buttons that open a Nexa page, for mail apps that show the
// invite only as an attachment.
const crypto = require('node:crypto');
const TZ = require('./tz');

const DAY = 86400000;
const PARTSTAT = { accepted: 'ACCEPTED', declined: 'DECLINED', tentative: 'TENTATIVE', pending: 'NEEDS-ACTION' };
const FROM_PARTSTAT = { ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative' };
const RRULE = { daily: 'FREQ=DAILY', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'FREQ=WEEKLY', monthly: 'FREQ=MONTHLY' };

const z2 = (n) => String(n).padStart(2, '0');
const utc = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}${z2(d.getUTCMonth() + 1)}${z2(d.getUTCDate())}T${z2(d.getUTCHours())}${z2(d.getUTCMinutes())}${z2(d.getUTCSeconds())}Z`; };
const dateOnly = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}${z2(d.getUTCMonth() + 1)}${z2(d.getUTCDate())}`; };
const local = (ms, tz) => { const p = TZ.parts(ms, tz); return `${p.y}${z2(p.m)}${z2(p.d)}T${z2(p.h)}${z2(p.mi)}${z2(p.s)}`; };
const text = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
// a parameter value (CN="...") can't hold quotes, and line breaks would end the line
const param = (s) => `"${String(s || '').replace(/["\r\n\\]/g, '').slice(0, 120)}"`;
const mailto = (a) => 'mailto:' + String(a).replace(/[\r\n\s]/g, '');

/** Splits lines longer than 75 octets, as iCalendar asks, without cutting a character in two. */
function fold(line) {
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const offsetText = (ms) => { const m = Math.round(ms / 60000); const a = Math.abs(m); return `${m < 0 ? '-' : '+'}${z2(Math.floor(a / 60))}${z2(a % 60)}`; };

/**
 * A VTIMEZONE for tz, built from the daylight saving changes in the given year, so calendars that
 * don't know the zone's name (some Outlook versions) still repeat the event at the right hour.
 */
function vtimezone(tz, year) {
  const start = Date.UTC(year, 0, 1);
  const changes = [];
  let prev = TZ.offset(start, tz);
  for (let t = start + 3600000; t < Date.UTC(year + 1, 0, 1); t += 3600000) {
    const o = TZ.offset(t, tz);
    if (o !== prev) {
      // find the minute it changed
      let lo = t - 3600000, hi = t;
      while (hi - lo > 60000) { const mid = lo + Math.floor((hi - lo) / 120000) * 60000; if (TZ.offset(mid, tz) === prev) lo = mid; else hi = mid; }
      changes.push({ at: hi, from: prev, to: o });
      prev = o;
    }
  }
  const lines = ['BEGIN:VTIMEZONE', `TZID:${tz}`];
  if (!changes.length) {
    const o = offsetText(prev);
    lines.push('BEGIN:STANDARD', 'DTSTART:19700101T000000', `TZOFFSETFROM:${o}`, `TZOFFSETTO:${o}`, 'END:STANDARD');
  } else {
    for (const c of changes) {
      // the change in the clock time it happened at, before the change
      const w = new Date(c.at + c.from);
      const y = w.getUTCFullYear(), m = w.getUTCMonth() + 1, d = w.getUTCDate();
      const nth = d + 7 > TZ.daysInMonth(y, m) ? -1 : Math.ceil(d / 7);
      const day = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][w.getUTCDay()];
      const kind = c.to > c.from ? 'DAYLIGHT' : 'STANDARD';
      lines.push(`BEGIN:${kind}`, `DTSTART:1970${z2(m)}${z2(Math.min(d, 28))}T${z2(w.getUTCHours())}${z2(w.getUTCMinutes())}00`,
        `RRULE:FREQ=YEARLY;BYMONTH=${m};BYDAY=${nth}${day}`, `TZOFFSETFROM:${offsetText(c.from)}`, `TZOFFSETTO:${offsetText(c.to)}`, `END:${kind}`);
    }
  }
  lines.push('END:VTIMEZONE');
  return lines;
}

/**
 * The iCalendar text of an invite.
 * @param {object} e the event: id, title, description, location, start_at, end_at, all_day, recurrence, repeat_until, tz, seq
 * @param {object} o method ('REQUEST' or 'CANCEL'), organizer { name, email }, attendees [{ addr, name, response }], callUrl, uidDomain
 */
function inviteIcs(e, { method = 'REQUEST', organizer, attendees = [], callUrl = null, now = Date.now() } = {}) {
  const zoned = !e.all_day && TZ.validTz(e.tz) && !!RRULE[e.recurrence];
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Astute//Nexa Cadence//EN', 'CALSCALE:GREGORIAN', `METHOD:${method}`];
  if (zoned) lines.push(...vtimezone(e.tz, new Date(e.start_at).getUTCFullYear()));
  lines.push('BEGIN:VEVENT', `UID:${e.id}@nexa`, `SEQUENCE:${e.seq || 0}`, `DTSTAMP:${utc(now)}`);
  const dt = (ms) => (zoned ? `;TZID=${e.tz}:${local(ms, e.tz)}` : `:${utc(ms)}`);
  if (e.all_day) {
    // an all-day event ends on the day after its last day
    const endDay = Math.max(e.end_at, e.start_at + DAY);
    lines.push(`DTSTART;VALUE=DATE:${dateOnly(e.start_at)}`, `DTEND;VALUE=DATE:${dateOnly(endDay)}`);
  } else lines.push(`DTSTART${dt(e.start_at)}`, `DTEND${dt(e.end_at)}`);
  if (RRULE[e.recurrence]) lines.push(`RRULE:${RRULE[e.recurrence]}${e.repeat_until ? ';UNTIL=' + utc(e.repeat_until) : ''}`);
  lines.push(`SUMMARY:${text(e.title)}`);
  const desc = [e.description, callUrl ? `Join the video call: ${callUrl}` : ''].filter(Boolean).join('\n\n');
  if (desc) lines.push(`DESCRIPTION:${text(desc)}`);
  const where = e.location || (callUrl ? `Huddle video call: ${callUrl}` : '');
  if (where) lines.push(`LOCATION:${text(where)}`);
  if (callUrl) lines.push(`URL:${callUrl}`, `CONFERENCE;VALUE=URI;FEATURE=VIDEO;LABEL=Huddle video call:${callUrl}`);
  lines.push(`STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`, 'TRANSP:OPAQUE');
  if (organizer && organizer.email) lines.push(`ORGANIZER;CN=${param(organizer.name)}:${mailto(organizer.email)}`);
  for (const a of attendees) {
    lines.push(`ATTENDEE;${a.name ? `CN=${param(a.name)};` : ''}CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=${PARTSTAT[a.response] || 'NEEDS-ACTION'};RSVP=TRUE:${mailto(a.addr)}`);
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** Unfolds iCalendar text and splits it into { name, params, value } lines. */
function icsLines(raw) {
  return String(raw || '').replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/).map((line) => {
    // the value starts at the first colon that isn't inside a quoted parameter
    let q = false, i = -1;
    for (let k = 0; k < line.length; k++) { const c = line[k]; if (c === '"') q = !q; else if (c === ':' && !q) { i = k; break; } }
    if (i < 0) return null;
    const [name, ...ps] = line.slice(0, i).split(';');
    const params = {};
    for (const p of ps) { const j = p.indexOf('='); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, ''); }
    return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
  }).filter(Boolean);
}

/**
 * Reads an answer to an invite (METHOD:REPLY).
 * @returns {{ uid: string, attendees: { addr: string, response: string }[] } | null}
 */
function parseReply(raw) {
  const lines = icsLines(raw);
  if (!lines.some((l) => l.name === 'METHOD' && l.value.trim().toUpperCase() === 'REPLY')) return null;
  const uid = (lines.find((l) => l.name === 'UID') || {}).value;
  if (!uid) return null;
  const attendees = [];
  for (const l of lines) {
    if (l.name !== 'ATTENDEE') continue;
    const addr = l.value.replace(/^mailto:/i, '').trim().toLowerCase();
    const response = FROM_PARTSTAT[String(l.params.PARTSTAT || '').toUpperCase()];
    if (addr && response) attendees.push({ addr, response });
  }
  return attendees.length ? { uid: uid.trim(), attendees } : null;
}

/** The event id inside a UID Cadence wrote, or null for anyone else's. */
const eventIdFromUid = (uid) => { const m = /^(ev_[A-Za-z0-9_-]{4,64})@nexa$/.exec(String(uid || '')); return m ? m[1] : null; };

/**
 * The calendar part of an inbound mail, if it has one: a text/calendar attachment or a .ics file.
 * Inbound services pass the text/calendar part of an invite answer on as an attachment.
 */
function calendarPart(p) {
  for (const a of Array.isArray(p && p.Attachments) ? p.Attachments : []) {
    if (!/^text\/calendar|application\/ics/i.test(String(a.ContentType || '')) && !/\.ics$/i.test(String(a.Name || ''))) continue;
    const buf = Buffer.from(String(a.Content || ''), 'base64');
    if (buf.length && buf.length < 256 * 1024) return buf.toString('utf8');
  }
  return null;
}

/** A secret per guest and event, so the Yes, Maybe and No buttons only answer for that guest. */
function rsvpToken(secret, eventId, addr) {
  return crypto.createHmac('sha256', String(secret)).update(`${eventId}\n${String(addr).toLowerCase()}`).digest('base64url').slice(0, 32);
}
function sameToken(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** When the event is, in words, on the organizer's clock. */
function whenText(e) {
  const tz = TZ.validTz(e.tz) ? e.tz : 'UTC';
  const day = (ms) => new Date(ms).toLocaleDateString('en-US', { timeZone: e.all_day ? 'UTC' : tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const time = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const repeat = { daily: ', every day', weekdays: ', every weekday', weekly: ', every week', monthly: ', every month' }[e.recurrence] || '';
  if (e.all_day) return day(e.start_at) + repeat;
  const sameDay = day(e.start_at) === day(e.end_at);
  return `${day(e.start_at)}, ${time(e.start_at).replace(/ [A-Z]{2,5}$|\s?GMT[+-]?\d*$/, '')} to ${sameDay ? time(e.end_at) : day(e.end_at) + ', ' + time(e.end_at)}${repeat}`;
}

/** The email body that goes with an invite. */
function inviteHtml(e, { method = 'REQUEST', organizerName, callUrl, rsvpUrl, updated = false }) {
  const btn = (href, label, bg) => `<a href="${esc(href)}" style="display:inline-block;padding:10px 18px;margin:0 8px 8px 0;border-radius:8px;background:${bg};color:#fff;text-decoration:none;font-weight:600">${esc(label)}</a>`;
  if (method === 'CANCEL') {
    return `<p><b>${esc(organizerName)}</b> cancelled this event.</p><h2 style="margin:8px 0">${esc(e.title)}</h2><p>${esc(whenText(e))}</p>`;
  }
  const parts = [`<p>${esc(organizerName)} ${updated ? 'changed an event you are invited to' : 'invited you to an event'}.</p>`,
    `<h2 style="margin:8px 0">${esc(e.title)}</h2>`, `<p><b>When:</b> ${esc(whenText(e))}</p>`];
  if (e.location) parts.push(`<p><b>Where:</b> ${esc(e.location)}</p>`);
  if (callUrl) parts.push(`<p>${btn(callUrl, 'Join the video call', '#2563eb')}<br><span style="color:#666;font-size:13px">Opens in your browser. No account or app needed. ${esc(callUrl)}</span></p>`);
  if (e.description) parts.push(`<p style="white-space:pre-wrap">${esc(e.description)}</p>`);
  if (rsvpUrl) {
    parts.push(`<p><b>Going?</b><br>${btn(rsvpUrl + '?r=accepted', 'Yes', '#16a34a')}${btn(rsvpUrl + '?r=tentative', 'Maybe', '#6b7280')}${btn(rsvpUrl + '?r=declined', 'No', '#dc2626')}</p>`);
  }
  parts.push('<p style="color:#666;font-size:13px">The attached invite.ics adds this to Google Calendar, Outlook or Apple Calendar.</p>');
  return parts.join('\n');
}

module.exports = { inviteIcs, vtimezone, parseReply, eventIdFromUid, calendarPart, rsvpToken, sameToken, inviteHtml, whenText, icsLines, fold };
