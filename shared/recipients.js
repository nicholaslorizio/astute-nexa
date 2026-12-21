/* Who to suggest in an address box (Relay's To, Cc and Bcc): the workspace's members by name, job title or email,
   its crews by @handle, and contacts saved in Helm by name, account or email, so nobody has to remember a teammate's address. Clicking into an empty box lists
   everyone; typing narrows it. Addresses already in the box aren't suggested again.

   Pure, so the tests use it as is; public/js/relay.js draws the list. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NexaRecipients = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX = 8;
  const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  /** Everything typed into the box, one address (or @crew) each. */
  const split = (text) => String(text || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  /** The part being typed now: after the last comma or semicolon. */
  const current = (text) => String(text || '').split(/[,;]/).pop().trim();

  // how well one person or crew fits what was typed: lower is better, -1 doesn't fit
  function score(q, name, email, extra) {
    if (!q) return 0;
    const n = fold(name), e = fold(email), x = fold(extra);
    if (n.startsWith(q) || e.startsWith(q)) return 0;
    const words = q.split(/\s+/).filter(Boolean);
    const starts = (hay, w) => hay.split(/[^a-z0-9]+/).some((part) => part.startsWith(w));
    if (words.every((w) => starts(n, w))) return 1; // "nick lor" for Nick Lorizio
    if (words.every((w) => starts(n, w) || starts(x, w) || e.includes(w))) return 2; // a title, a team, part of an address
    if (n.includes(q) || e.includes(q)) return 3;
    return -1;
  }

  /**
   * The suggestions for an address box.
   * users: [{ id, name, email, title, status }]; crews: [{ id, name, handle, member_ids }]; text: the box's whole value.
   * Returns [{ kind: 'person', user, value }] and [{ kind: 'crew', crew, value }], best first. value is what goes in the box.
   */
  // contacts: [{ name, email, account }] saved in Helm (the Pro add-on), suggested once something is typed.
  function suggest(users, crews, text, max = MAX, contacts = []) {
    const typed = current(text);
    const q = fold(typed.replace(/^@/, ''));
    // what's already in the box, not counting the part being typed
    const entered = split(text);
    const taken = new Set((typed ? entered.slice(0, -1) : entered).map(fold));
    const out = [];
    for (const u of users || []) {
      if (!u || !u.email || (u.status && u.status !== 'active')) continue;
      if (taken.has(fold(u.email)) || fold(u.email) === fold(typed)) continue; // in the box already, or typed in full
      const s = typed.startsWith('@') ? -1 : score(q, u.name, u.email, u.title);
      if (s >= 0) out.push({ s, kind: 'person', user: u, value: u.email, sort: fold(u.name) });
    }
    for (const c of crews || []) {
      if (!c || !c.handle) continue;
      if (taken.has('@' + fold(c.handle)) || '@' + fold(c.handle) === fold(typed)) continue;
      // crews come up once something is typed, so an empty box lists people first
      if (!q && !typed.startsWith('@')) continue;
      const s = score(q, c.name, c.handle, '');
      if (s >= 0) out.push({ s: typed.startsWith('@') ? s : s + 0.5, kind: 'crew', crew: c, value: '@' + c.handle, sort: fold(c.name) });
    }
    const members = new Set((users || []).map((u) => u && fold(u.email)).filter(Boolean));
    const seen = new Set();
    for (const c of contacts || []) {
      if (!c || !c.email || !q || typed.startsWith('@')) continue;
      const e = fold(c.email);
      if (members.has(e) || seen.has(e) || taken.has(e) || e === fold(typed)) continue; // a member, listed already, or in the box
      const s = score(q, c.name, c.email, c.account);
      if (s >= 0) { seen.add(e); out.push({ s: s + 0.25, kind: 'contact', contact: c, value: c.email, sort: fold(c.name) }); }
    }
    out.sort((a, b) => a.s - b.s || a.sort.localeCompare(b.sort));
    return out.slice(0, max).map(({ kind, user, crew, contact, value }) => (kind === 'person' ? { kind, user, value } : kind === 'contact' ? { kind, contact, value } : { kind, crew, value }));
  }

  /** The box's new value once a suggestion is picked: it takes the place of what was being typed, then ", ". */
  function choose(text, value) {
    const parts = String(text || '').split(/[,;]/);
    parts[parts.length - 1] = value;
    return parts.map((p) => p.trim()).filter(Boolean).join(', ') + ', ';
  }

  return { MAX, split, current, suggest, choose };
});
