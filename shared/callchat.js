/* Chat inside a call: messages everyone in the call can send and see without leaving it, guests who joined
   from a call link included. Used by the in-app call (public/js/huddle.js) and the guest call page
   (public/js/guest-call.js). The server (server/huddle.js) passes each message to the people in the call and
   keeps them only while the call is on, so someone who joins late or reconnects sees what was said.

   The pure parts (clean, add, parts) are shared with the tests; mount builds the panel in a page. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NexaCallChat = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_LEN = 2000; // characters in one message
  const KEEP = 200; // messages a call keeps

  /** The text to send: control characters out, trimmed, cut to MAX_LEN. Empty means nothing to send. */
  function clean(text) {
    return String(text == null ? '' : text).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, MAX_LEN);
  }

  /** Adds messages to a list in time order, once each (by id), keeping the newest KEEP. Returns the ones that were new. */
  function add(list, msgs) {
    const seen = new Set(list.map((m) => m.id));
    const fresh = [];
    for (const m of Array.isArray(msgs) ? msgs : [msgs]) {
      if (!m || typeof m.id !== 'string' || typeof m.text !== 'string' || seen.has(m.id)) continue;
      seen.add(m.id); list.push(m); fresh.push(m);
    }
    if (fresh.length) list.sort((a, b) => (a.at || 0) - (b.at || 0));
    if (list.length > KEEP) list.splice(0, list.length - KEEP);
    return fresh;
  }

  const LINK = /\bhttps?:\/\/[^\s<>"']+/gi;
  /** A message cut into plain text and web links (http and https only), so links can be opened without any markup being trusted. */
  function parts(text) {
    const out = [];
    let last = 0;
    String(text).replace(LINK, (url, at) => {
      const trimmed = url.replace(/[).,;:!?]+$/, ''); // a full stop or bracket after a link isn't part of it
      if (at > last) out.push({ text: text.slice(last, at) });
      out.push({ text: trimmed, href: trimmed });
      last = at + trimmed.length;
      return url;
    });
    if (last < text.length) out.push({ text: text.slice(last) });
    return out;
  }

  const time = (at) => { try { return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };

  /**
   * Builds the chat panel. opts:
   *   me()          this person's id in the call
   *   send(text)    sends one message; returns false when it couldn't (offline), so the text stays in the box
   *   onUnread(n)   messages from others not seen yet (0 once the panel opens)
   *   onOpen(open)  the panel opened or closed
   * Returns { el, add(msgs), reset(), open(), close(), toggle(), isOpen() }.
   */
  function mount(doc, opts) {
    const o = Object.assign({ me: () => null, send: () => true, onUnread() {}, onOpen() {} }, opts);
    const mk = (tag, cls, attrs) => { const e = doc.createElement(tag); if (cls) e.className = cls; for (const k in attrs || {}) e.setAttribute(k, attrs[k]); return e; };
    const root = mk('aside', 'cc', { 'aria-label': 'Chat in this call' });
    root.hidden = true;
    const head = mk('div', 'cc-head');
    const title = mk('b'); title.textContent = 'Chat';
    const x = mk('button', 'cc-close', { type: 'button', 'aria-label': 'Close chat' }); x.textContent = '×';
    head.append(title, x);
    const list = mk('div', 'cc-list', { role: 'log', 'aria-live': 'polite' });
    const empty = mk('p', 'cc-empty');
    empty.textContent = 'Messages here go to everyone in this call, guests too. They disappear when the call ends.';
    list.append(empty);
    const form = mk('form', 'cc-form');
    const input = mk('textarea', 'cc-input', { rows: '1', maxlength: String(MAX_LEN), placeholder: 'Message everyone in the call', 'aria-label': 'Message', enterkeyhint: 'send' });
    const go = mk('button', 'cc-send', { type: 'submit' }); go.textContent = 'Send';
    form.append(input, go);
    root.append(head, list, form);

    const msgs = [];
    let unread = 0, open = false;
    const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    function draw(m) {
      const mine = m.user_id === o.me();
      const row = mk('div', 'cc-msg' + (mine ? ' cc-mine' : ''));
      const who = mk('div', 'cc-who');
      const name = mk('span'); name.textContent = mine ? 'You' : (m.name || 'Someone');
      const when = mk('span', 'cc-time'); when.textContent = time(m.at);
      who.append(name, ' ', when);
      const body = mk('div', 'cc-text');
      for (const p of parts(m.text)) {
        if (!p.href) { body.append(doc.createTextNode(p.text)); continue; }
        const a = mk('a', null, { href: p.href, target: '_blank', rel: 'noopener noreferrer nofollow' });
        a.textContent = p.text;
        body.append(a);
      }
      row.append(who, body);
      return row;
    }
    function api_add(incoming) {
      const stick = !open || atBottom();
      const fresh = add(msgs, incoming);
      if (!fresh.length) return;
      empty.hidden = true;
      // redraw in order (a reconnect can bring older messages); calls keep at most KEEP, so this stays small
      for (const el of [...list.querySelectorAll('.cc-msg')]) el.remove();
      for (const m of msgs) list.append(draw(m));
      if (stick) list.scrollTop = list.scrollHeight;
      const others = fresh.filter((m) => m.user_id !== o.me()).length;
      if (!open && others) { unread += others; o.onUnread(unread); }
    }
    function setOpen(v) {
      open = !!v;
      root.hidden = !open;
      if (open) { unread = 0; o.onUnread(0); list.scrollTop = list.scrollHeight; try { input.focus(); } catch { /* not focusable yet */ } }
      o.onOpen(open);
    }
    function submit() {
      const text = clean(input.value);
      if (!text) return;
      if (o.send(text) === false) return;
      input.value = '';
      input.style.height = '';
    }
    form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    input.addEventListener('input', () => { input.style.height = ''; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; });
    x.addEventListener('click', () => setOpen(false));
    return {
      el: root,
      add: api_add,
      reset() { msgs.length = 0; unread = 0; o.onUnread(0); for (const el of [...list.querySelectorAll('.cc-msg')]) el.remove(); empty.hidden = false; },
      open: () => setOpen(true),
      close: () => setOpen(false),
      toggle: () => setOpen(!open),
      isOpen: () => open,
    };
  }

  return { MAX_LEN, KEEP, clean, add, parts, mount };
});
