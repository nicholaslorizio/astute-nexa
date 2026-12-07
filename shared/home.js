/* Home: what needs you across Nexa, on the page you land on. Used by the Home page (public/js/shell.js) and the
   server (server/app.js, GET /api/home), which passes an add-on's own sections through cleanSections, so a section
   can only ever be words, counts and links inside the app.

   The parts are pure so the tests can check them:
   - cleanSections(list)   an add-on's sections, checked and trimmed
   - needs(counts)         the "Needs you" row: unread mail, invites, unread chat and each section that wants you
   - comingUp(events, now) the rest of today and tomorrow, in order
   - unreadMail(threads)   the newest unread conversations in the inbox */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NexaHome = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_SECTIONS = 8;
  const MAX_ITEMS = 6;
  const TONES = ['bad', 'warn', 'ok'];
  const DAY = 86400000;

  // one line of plain text, at most n characters
  const str = (v, n) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  // a link inside the app ("#/" and a path), never another site or a script
  const local = (v) => (typeof v === 'string' && v.length <= 300 && /^#\/[A-Za-z0-9/_\-.?=&%]*$/.test(v) ? v : null);
  const count = (v) => (Number.isFinite(+v) && +v > 0 ? Math.min(Math.floor(+v), 9999) : 0);
  // a color an app already uses: its CSS variable (with a fallback) or a hex color
  const color = (v) => (typeof v === 'string' && /^(var\(--[a-z0-9-]{1,30}(, ?#[0-9a-f]{3,6})?\)|#[0-9a-f]{3,6})$/i.test(v) ? v : null);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /** An add-on's sections for Home: [{ id, title, icon, color, href, needs, needs_label, empty, items: [{ label, sub, href, tone }] }]. */
  function cleanSections(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const s of list) {
      if (!s || typeof s !== 'object') continue;
      const id = str(s.id, 40).toLowerCase();
      const title = str(s.title, 60);
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || !title || seen.has(id)) continue;
      seen.add(id);
      const items = (Array.isArray(s.items) ? s.items : []).filter((it) => it && typeof it === 'object')
        .map((it) => ({ label: str(it.label, 200), sub: str(it.sub, 200), href: local(it.href), tone: TONES.includes(it.tone) ? it.tone : '' }))
        .filter((it) => it.label).slice(0, MAX_ITEMS);
      const n = count(s.needs);
      const ic = str(s.icon, 30);
      out.push({ id, title, icon: /^[a-z][a-z0-9-]*$/.test(ic) ? ic : 'file', color: color(s.color), href: local(s.href),
        needs: n, needs_label: n ? str(s.needs_label, 80) || `${n} in ${title}` : '', empty: str(s.empty, 160), items });
      if (out.length >= MAX_SECTIONS) break;
    }
    return out;
  }

  /** The "Needs you" row, most pressing first. Empty when nothing needs you. */
  function needs({ mail = 0, invites = 0, chat = 0, sections = [] } = {}) {
    const out = [];
    for (const s of sections) if (s.needs) out.push({ id: s.id, label: s.needs_label, href: s.href, icon: s.icon, color: s.color });
    if (count(invites)) out.push({ id: 'invites', label: plural(count(invites), 'invite to answer', 'invites to answer'), href: '#/cadence', icon: 'cadence', color: 'var(--cadence)' });
    if (count(mail)) out.push({ id: 'mail', label: plural(count(mail), 'unread email', 'unread emails'), href: '#/relay', icon: 'relay', color: 'var(--relay)' });
    if (count(chat)) out.push({ id: 'chat', label: plural(count(chat), 'unread message', 'unread messages'), href: '#/huddle', icon: 'huddle', color: 'var(--huddle)' });
    return out;
  }

  /** What's left of today and all of tomorrow: [{ day: 'Today' | 'Tomorrow', event }], at most `max`. */
  function comingUp(events, now = Date.now(), max = 6) {
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const today = +start;
    const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);
    const after = new Date(+tomorrow); after.setDate(after.getDate() + 1);
    const out = [];
    for (const e of (Array.isArray(events) ? events : []).slice().sort((a, b) => a.start_at - b.start_at)) {
      if (!e || !Number.isFinite(e.start_at)) continue;
      const end = Number.isFinite(e.end_at) ? e.end_at : e.start_at;
      if (end <= now && !(e.all_day && e.start_at < +tomorrow && end > today)) continue; // over already
      if (e.start_at >= +after) continue;
      out.push({ day: e.start_at < +tomorrow ? 'Today' : 'Tomorrow', event: e });
      if (out.length >= max) break;
    }
    return out;
  }

  /** The newest unread conversations in the inbox, at most `max`. */
  function unreadMail(threads, max = 5) {
    return (Array.isArray(threads) ? threads : []).filter((t) => t && !t.is_read).sort((a, b) => b.created_at - a.created_at).slice(0, max);
  }

  return { MAX_SECTIONS, MAX_ITEMS, DAY, cleanSections, needs, comingUp, unreadMail };
});
