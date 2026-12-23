/* Relay: team mail with folders, threads, drafts and attachments. */
'use strict';
(function () {
  const { h, $, $$, clear, icon, api, toast, fail, modal, menu, avatar, initials, fmtTime, fmtDate, fileIcon, fileRoute, confirmBox, escapeHtml } = Nexa;
  const FOLDERS = [
    { id: 'inbox', name: 'Inbox', icon: 'inbox' }, { id: 'starred', name: 'Starred', icon: 'star' }, { id: 'sent', name: 'Sent', icon: 'send' },
    { id: 'drafts', name: 'Drafts', icon: 'draft' }, { id: 'archive', name: 'Archive', icon: 'archive' }, { id: 'trash', name: 'Trash', icon: 'trash' },
  ];
  let R = null;
  // a built-in folder, or a custom one (label:Name) brought in from an imported mailbox or a connected account
  const folderOf = (id) => FOLDERS.find((f) => f.id === id) || { id, name: String(id).replace(/^label:/, ''), icon: 'folder' };

  const when = (t) => { const d = new Date(t), n = new Date(); return d.toDateString() === n.toDateString() ? fmtTime(t) : fmtDate(t); };

  async function open(q) {
    const view = Nexa.shell('relay');
    if (!Nexa.state.users.length) Nexa.state.users = (await api.get('/api/users')).users;
    const folders = h('nav', { class: 'r-folders' });
    const list = h('div', { class: 'r-list' });
    const read = h('section', { class: 'r-read' });
    const root = h('div', { class: 'relay' }, folders, list, read);
    view.append(root);
    R = { folder: (q && q.folder) || 'inbox', root, folders, list, read, q: '', open: null };
    drawFolders();
    await load();
    const off = Nexa.rt.on('mail.new', () => R && R.folder === 'inbox' && load());
    return { leave: () => { off(); R = null; } };
  }

  function drawFolders(unread) {
    clear(R.folders).append(h('button', { class: 'btn primary', style: { margin: '0 4px 12px' }, onclick: () => compose() }, icon('edit', 16), h('span', { class: 'lbl' }, 'Compose')));
    const info = R.info || {};
    const labels = (info.labels || []).map((l) => ({ id: 'label:' + l.label, name: l.label, icon: 'folder', unread: l.unread }));
    for (const f of [...FOLDERS, ...labels]) R.folders.append(h('button', { class: 'h-item' + (R.folder === f.id ? ' on' : ''), style: { border: 0, background: R.folder === f.id ? '' : 'none', width: '100%', textAlign: 'left' },
      onclick: () => { R.folder = f.id; R.open = null; drawFolders(unread); load(); } }, icon(f.icon, 16), h('span', { class: 'lbl grow ellipsis' }, f.name),
      f.id === 'inbox' && unread ? h('span', { class: 'badge' }, unread) : f.unread ? h('span', { class: 'muted small' }, f.unread) : null));
    R.folders.append(h('div', { class: 'muted small lbl', style: { padding: '14px 10px 0', lineHeight: 1.5 } },
      `Your address is ${Nexa.state.user.email}. Mail to teammates arrives instantly.`,
      info.connected ? h('div', { style: { marginTop: '8px' } }, 'Outside mail goes from ', h('b', { style: { wordBreak: 'break-all' } }, info.connected.address), ` through ${info.connected.label}.`)
      : info.my_address ? h('div', { style: { marginTop: '8px' } }, 'People outside can write to you at ', h('b', { style: { wordBreak: 'break-all' } }, info.my_address), '. ',
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); Nexa.copyText(info.my_address); } }, 'Copy')) : null,
      info.external && !info.connected && typeof info.outside_left === 'number' ? h('div', { style: { marginTop: '6px' } }, `${info.outside_left} outside addresses left today.`) : null,
      // The desktop app runs on this computer only, so outside mail goes through the online version.
      Nexa.state.onlineCalls && !info.external && Nexa.apps.huddle && Nexa.apps.huddle.online ? h('div', { style: { marginTop: '10px' } }, 'To email anyone outside this computer, use your online workspace. ',
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); Nexa.apps.huddle.online({ mail: true }); } }, 'Open my online mail'),
        ' · ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); Nexa.apps.huddle.online({ mail: true, ask: true }); } }, 'Change')) : null));
    R.folders.append(h('div', { class: 'small lbl', style: { padding: '10px 10px 0' } },
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); importMail(); } }, icon('upload', 14), ' Import mail from a file')));
    // an add-on can offer to connect the person's own mail account here; made once, so it isn't asked again on every refresh
    if (Nexa.pro.accountsPanel && R.accounts === undefined) {
      R.accounts = null;
      Promise.resolve(Nexa.pro.accountsPanel({ app: 'relay', reload: () => R && load() })).then((n) => { if (R) { R.accounts = n || null; if (n) R.folders.append(n); } }).catch(() => {});
    } else if (R.accounts) R.folders.append(R.accounts);
  }

  async function load() {
    let r;
    try { r = await api.get(`/api/mail?folder=${R.folder}&q=${encodeURIComponent(R.q)}`); } catch (e) { return fail(e); }
    if (!R) return;
    R.info = { my_address: r.my_address || null, outside_left: r.outside_left, external: !!r.external, labels: r.labels || [], connected: r.connected || null };
    drawFolders(r.unread);
    const search = h('input', { class: 'input', placeholder: 'Search mail', value: R.q, 'aria-label': 'Search mail' });
    search.addEventListener('input', Nexa.debounce(() => { R.q = search.value; load(); }, 300));
    clear(R.list).append(h('div', { style: { padding: '12px', borderBottom: '1px solid var(--line)', position: 'sticky', top: 0, background: 'var(--bg-2)', zIndex: 1 } }, search));
    if (!r.threads.length) R.list.append(h('div', { class: 'empty' }, icon(folderOf(R.folder).icon, 34), R.q ? 'Nothing matches that search.' : `Nothing in ${R.folder.startsWith('label:') ? folderOf(R.folder).name : folderOf(R.folder).name.toLowerCase()}.`));
    for (const t of r.threads) {
      const who = R.folder === 'sent' || R.folder === 'drafts' ? 'To: ' + (t.to.join(', ') || '(no one yet)') : t.from_name;
      R.list.append(h('div', { class: 'item' + (t.is_read ? '' : ' unread') + (R.open === t.thread_id ? ' on' : ''), tabindex: 0, 'data-thread': t.thread_id,
        onclick: () => (R.folder === 'drafts' ? editDraft(t) : openThread(t.thread_id)), onkeydown: (e) => e.key === 'Enter' && e.currentTarget.click() },
        h('div', { class: 'row', style: { gap: '6px' } }, h('span', { class: 'from grow ellipsis' }, who), t.count > 1 ? h('span', { class: 'muted small' }, t.count) : null, t.starred ? h('span', { style: { color: 'var(--warn)' } }, icon('star', 13)) : null, h('span', { class: 'muted small' }, when(t.created_at))),
        h('div', { class: 'subj ellipsis' }, t.subject), h('div', { class: 'prev' }, t.preview || ' ')));
    }
    if (!R.open) {
      R.root.classList.remove('reading');
      clear(R.read).append(h('div', { class: 'empty' }, Nexa.appIcon('relay', true), 'Pick a conversation to read it.'));
    }
    Nexa.refreshBadges();
  }

  async function openThread(tid) {
    R.open = tid;
    R.root.classList.add('reading'); // on a phone the list and the conversation take turns
    $$('.item', R.list).forEach((i) => i.classList.toggle('on', i.dataset.thread === tid));
    let r;
    try { r = await api.get('/api/mail/threads/' + tid); } catch (e) { return fail(e); }
    const msgs = r.messages; const last = msgs[msgs.length - 1];
    R.thread = msgs;
    const me = Nexa.state.user;
    const act = (ic, label, fn) => h('button', { class: 'btn ghost sm', title: label, onclick: fn }, icon(ic, 15), label);
    // an add-on can add its own tools for this conversation, such as filing it somewhere
    const extra = h('div', { class: 'row', style: { marginBottom: '8px', flexWrap: 'wrap', gap: '6px' } });
    if (Nexa.pro.mailTools) Promise.resolve(Nexa.pro.mailTools({ messages: msgs, last, reload: () => openThread(tid) }))
      .then((n) => { if (n && R.open === tid) extra.append(n); }).catch(() => {});
    clear(R.read).append(
      h('div', { class: 'row', style: { marginBottom: '8px', flexWrap: 'wrap' } },
        h('button', { class: 'btn ghost icon sm r-back', 'aria-label': 'Back to the list', onclick: () => { R.open = null; $$('.item.on', R.list).forEach((i) => i.classList.remove('on')); load(); } }, icon('back', 18)),
        act('reply', 'Reply', () => reply(last, false)), act('reply', 'Reply all', () => reply(last, true)), act('send', 'Forward', () => forward(last)),
        act('sparkle', 'Reply with AI', () => reply(last, last.to.length + last.cc.length > 1, true)),
        h('span', { class: 'grow' }),
        act('star', last.starred ? 'Unstar' : 'Star', async () => { await api.patch('/api/mail/' + last.id, { starred: !last.starred }).catch(fail); openThread(tid); load(); }),
        R.folder !== 'archive' && !R.folder.startsWith('label:') ? act('archive', 'Archive', () => move(last, 'archive')) : act('inbox', 'Move to inbox', () => move(last, 'inbox')),
        (R.info && R.info.labels && R.info.labels.length) ? act('folder', 'Move to', (e) => menu(e.currentTarget, R.info.labels.filter((l) => 'label:' + l.label !== R.folder)
          .map((l) => ({ label: l.label, icon: 'folder', onClick: () => moveTo(last, l.label) })))) : null,
        R.folder !== 'trash' ? act('trash', 'Delete', () => move(last, 'trash')) : act('trash', 'Delete forever', async () => { if (await confirmBox('Delete forever?', 'This removes the conversation from your mailbox for good.', 'Delete', true)) { await api.del('/api/mail/' + last.id).catch(fail); R.open = null; load(); } }),
        act('inbox', 'Mark unread', async () => { await api.patch('/api/mail/' + last.id, { is_read: false, whole_thread: true }).catch(fail); R.open = null; load(); })),
      extra,
      h('h2', {}, msgs[0].subject),
      msgs.map((m, i) => h('article', { class: 'mail-msg' },
        h('header', {}, avatar({ id: m.from_addr, name: m.from_name }), h('div', { class: 'grow', style: { minWidth: 0 } },
          h('b', {}, m.from_name), h('span', { class: 'muted small' }, ` <${m.from_addr}>`),
          h('div', { class: 'muted small ellipsis' }, 'To: ' + m.to.join(', ') + (m.cc.length ? ' · Cc: ' + m.cc.join(', ') : ''))),
          h('span', { class: 'muted small' }, new Date(m.created_at).toLocaleString()),
          m.external_status === 'failed' ? h('span', { class: 'pill', style: { color: 'var(--bad)' } }, 'Not delivered outside') : null),
        mailBody(m.body_html),
        m.attachments.length ? h('div', { class: 'row', style: { padding: '0 16px 14px', flexWrap: 'wrap' } }, m.attachments.map((f) => h('a', { class: 'file-chip', href: fileRoute(f), target: f.kind === 'upload' ? '_blank' : null }, fileIcon(f), h('div', {}, h('b', {}, f.title), h('div', { class: 'muted small' }, f.kind === 'upload' ? Nexa.fmtSize(f.size) : Nexa.appById(Nexa.KIND_APP[f.kind]).name))))) : null)),
      h('button', { class: 'btn', style: { marginTop: '4px' }, onclick: () => reply(last, last.to.length + last.cc.length > 1) }, icon('reply', 15), 'Write a reply'));
    $$('.item', R.list).forEach((i) => { if (i.dataset.thread === tid) i.classList.remove('unread'); });
    Nexa.refreshBadges();
    if (me) { /* read marks are done by the server on open */ }
  }
  // Pictures from other sites are held back until the reader asks for them, because loading one tells the sender the mail was opened, when, and from where.
  function mailBody(html) {
    // a <template> parses without loading anything, so hidden pictures are never fetched
    const t = document.createElement('template'); t.innerHTML = html || '';
    const outside = [...t.content.querySelectorAll('img')].filter((img) => {
      try { return new URL(img.getAttribute('src') || '', location.href).origin !== location.origin; } catch { return true; }
    });
    outside.forEach((img) => { img.dataset.src = img.getAttribute('src') || ''; img.removeAttribute('src'); img.removeAttribute('srcset'); if (!img.alt) img.alt = 'Picture hidden'; });
    const box = h('div', { class: 'content' }); box.append(t.content);
    if (Nexa.stickerize) Nexa.stickerize(box);
    if (!outside.length) return box;
    const bar = h('div', { class: 'row muted small', style: { padding: '8px 16px', gap: '8px', flexWrap: 'wrap', borderBottom: '1px solid var(--line)' } },
      icon('image', 14), h('span', { class: 'grow' }, 'Pictures from outside this workspace are hidden, so the sender can\u2019t tell you opened this.'),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { box.querySelectorAll('img[data-src]').forEach((img) => { if (/^https:\/\//i.test(img.dataset.src)) img.src = img.dataset.src; }); bar.remove(); } }, 'Show pictures'));
    return h('div', {}, bar, box);
  }
  async function moveTo(m, label) { try { await api.patch('/api/mail/' + m.id, { label, whole_thread: true }); toast('Moved to ' + label); R.open = null; load(); } catch (e) { fail(e); } }
  async function move(m, folder) { try { await api.patch('/api/mail/' + m.id, { folder, whole_thread: true }); toast(folder === 'trash' ? 'Moved to Trash' : folder === 'archive' ? 'Archived' : 'Moved to Inbox'); R.open = null; load(); } catch (e) { fail(e); } }

  const quote = (m) => `<p><br></p><p>On ${escapeHtml(new Date(m.created_at).toLocaleString())}, ${escapeHtml(m.from_name)} wrote:</p><blockquote>${m.body_html}</blockquote>`;
  const re = (s) => (/^re:/i.test(s) ? s : 'Re: ' + s);
  function reply(m, all, ai) {
    const me = Nexa.state.user.email;
    const to = m.mine || m.from_addr === me ? m.to : [m.from_addr];
    const cc = all ? [...m.to, ...m.cc].filter((a) => a !== me && !to.includes(a)) : [];
    compose({ to, cc, subject: re(m.subject), body_html: quote(m), reply_to: m.id, context: threadText(R && R.thread), ai });
  }
  // The conversation as plain text, newest last, for Nexa AI to answer. It is only read to draft a reply.
  function threadText(msgs) {
    if (!msgs || !msgs.length) return '';
    return msgs.slice(-8).map((m) => {
      const t = document.createElement('template'); t.innerHTML = m.body_html || '';
      t.content.querySelectorAll('blockquote').forEach((q) => q.remove()); // earlier messages quoted again
      const text = (t.content.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim().slice(0, 6000);
      return `From: ${m.from_name} <${m.from_addr}>\nSent: ${new Date(m.created_at).toLocaleString()}\nSubject: ${m.subject}\n\n${text}`;
    }).join('\n\n---\n\n');
  }
  function forward(m) { compose({ subject: /^fwd:/i.test(m.subject) ? m.subject : 'Fwd: ' + m.subject, body_html: `<p><br></p><p>Forwarded message from ${escapeHtml(m.from_name)} &lt;${escapeHtml(m.from_addr)}&gt;:</p><blockquote>${m.body_html}</blockquote>`, attachments: m.attachments }); }
  async function editDraft(t) {
    const r = await api.get('/api/mail/threads/' + t.thread_id);
    const d = r.messages[r.messages.length - 1];
    compose({ to: d.to, cc: d.cc, subject: d.subject === '(no subject)' ? '' : d.subject, body_html: d.body_html, attachments: d.attachments, draft_id: d.id, invite: d.invite });
  }

  // An address box that suggests the workspace's members and crews (shared/recipients.js): clicking into it lists
  // everyone, typing a name, title or address narrows it, and Enter or Tab picks the highlighted one.
  function addrInput(initial, placeholder) {
    const inp = h('input', { class: 'input', value: (initial || []).join(', '), placeholder, autocomplete: 'off', spellcheck: false, role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false' });
    const sug = h('div', { class: 'suggest hidden', role: 'listbox' });
    const wrap = h('div', { class: 'addr-input' }, inp, sug);
    let pick = 0, opts = [];
    const crewsFor = () => (Nexa.state.user && Nexa.state.user.role !== 'guest' ? Nexa.state.crews || [] : []);
    const hide = () => { sug.classList.add('hidden'); inp.setAttribute('aria-expanded', 'false'); };
    const draw = () => {
      opts = NexaRecipients.suggest(Nexa.state.users || [], crewsFor(), inp.value, undefined, Nexa.state.addressBook || []);
      if (pick >= opts.length) pick = 0;
      clear(sug).classList.toggle('hidden', !opts.length);
      inp.setAttribute('aria-expanded', opts.length ? 'true' : 'false');
      opts.forEach((o, i) => sug.append(h('div', { class: i === pick ? 'sel' : '', role: 'option', 'aria-selected': i === pick ? 'true' : 'false', onmousedown: (e) => { e.preventDefault(); choose(o); } },
        o.kind === 'person'
          ? [avatar(o.user, 'sm'), h('span', { class: 'ellipsis' }, o.user.name, o.user.title ? h('span', { class: 'muted small' }, ' · ' + o.user.title) : null, h('span', { class: 'muted small' }, ' ' + o.user.email))]
          : o.kind === 'contact'
          ? [h('span', { class: 'avatar sm', title: o.contact.name, style: { background: 'var(--bg-4)', color: 'var(--text-2)' } }, initials(o.contact.name || o.contact.email)),
            h('span', { class: 'ellipsis' }, o.contact.name || o.contact.email, o.contact.account ? h('span', { class: 'muted small' }, ' · ' + o.contact.account) : null, h('span', { class: 'muted small' }, ' ' + o.contact.email))]
          : [h('span', { class: 'crew-tag sm', 'data-color': o.crew.color }, h('i')), h('span', { class: 'ellipsis' }, o.crew.name, h('span', { class: 'muted small' }, ` @${o.crew.handle} · everyone in the crew`))])));
    };
    const choose = (o) => { inp.value = NexaRecipients.choose(inp.value, o.value); pick = 0; draw(); inp.focus(); };
    inp.addEventListener('input', () => { pick = 0; draw(); });
    inp.addEventListener('focus', () => draw());
    inp.addEventListener('blur', () => setTimeout(hide, 100));
    inp.addEventListener('keydown', (e) => {
      const open = opts.length && !sug.classList.contains('hidden');
      if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); hide(); return; }
      // Enter in an address box never sends the email; with a suggestion open it picks it, otherwise it starts the next address
      if (e.key === 'Enter' && !open) { e.preventDefault(); if (NexaRecipients.current(inp.value)) { inp.value = NexaRecipients.split(inp.value).join(', ') + ', '; draw(); } return; }
      if (!open) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); pick = (pick + 1) % opts.length; draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); pick = (pick - 1 + opts.length) % opts.length; draw(); }
      else if (e.key === 'Enter' || (e.key === 'Tab' && NexaRecipients.current(inp.value))) { e.preventDefault(); choose(opts[pick]); }
    });
    return { el: wrap, value: () => NexaRecipients.split(inp.value), input: inp };
  }

  // when a call invite is for, on this device's clock
  function inviteWhen(v) {
    if (v.now) return `Now, ${fmtTime(v.start_at)} to ${fmtTime(v.end_at)}`;
    return `${fmtDate(v.start_at)}, ${fmtTime(v.start_at)} to ${fmtTime(v.end_at)}`;
  }

  function compose(init = {}) {
    api.get('/api/users').then((r) => { if (r && r.users) Nexa.state.users = r.users; }).catch(() => {});
    // contacts saved in Helm, when the Pro add-on has Helm on for this person; otherwise none
    api.get('/api/helm/address-book').then((r) => { Nexa.state.addressBook = (r && r.contacts) || []; }).catch(() => { Nexa.state.addressBook = []; });
    const to = addrInput(init.to, 'name@company.com'), cc = addrInput(init.cc, 'Cc'), bcc = addrInput(init.bcc, 'Bcc');
    const ccRow = h('label', { class: 'field' + (init.cc && init.cc.length ? '' : ' hidden') }, 'Cc', cc.el);
    const bccRow = h('label', { class: 'field hidden' }, 'Bcc', bcc.el);
    const subject = h('input', { class: 'input', value: init.subject || '', placeholder: 'Subject' });
    const body = h('div', { class: 'rich', contentEditable: 'true', html: init.body_html || '<p><br></p>', 'aria-label': 'Message' });
    let atts = [...(init.attachments || [])];
    const attBox = h('div', { class: 'row', style: { flexWrap: 'wrap' } });
    const drawAtts = () => { clear(attBox); for (const f of atts) attBox.append(h('span', { class: 'file-chip' }, fileIcon(f), f.title, h('button', { class: 'btn ghost icon sm', type: 'button', 'aria-label': 'Remove attachment', onclick: () => { atts = atts.filter((x) => x !== f); drawAtts(); } }, icon('close', 13)))); };
    drawAtts();
    // A Cadence invite for a Huddle call (Share in a call). It goes with the mail when it's sent.
    let invite = init.invite || null;
    const inviteBox = h('div');
    const drawInvite = () => {
      clear(inviteBox);
      if (!invite) return;
      const url = invite.url;
      inviteBox.append(h('div', { class: 'file-chip', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
        icon('cadence', 16),
        h('div', { style: { flex: '1', minWidth: '160px' } }, h('b', {}, 'Cadence invite: ' + invite.title), h('div', { class: 'muted small' }, inviteWhen(invite))),
        h('button', { class: 'btn ghost sm', type: 'button', title: 'Copy the call link instead of emailing it', onclick: () => Nexa.copyText(url) }, icon('copy', 14), 'Copy link'),
        navigator.share ? h('button', { class: 'btn ghost sm', type: 'button', title: 'Share the call link another way', onclick: () => navigator.share({ title: invite.title, text: 'Tap to join my video call:', url }).catch(() => {}) }, icon('share', 14), 'Share…') : null,
        h('button', { class: 'btn ghost icon sm', type: 'button', 'aria-label': 'Remove the invite', title: 'Send the email without the invite', onclick: () => { invite = null; drawInvite(); autosave(); } }, icon('close', 13))));
    };
    const ex = (c, v) => (e) => { e.preventDefault(); document.execCommand(c, false, v); body.focus(); };
    // where the cursor is in the message, so a button that waits on the server can still insert there
    const keepCaret = () => { const s = getSelection(); return s.rangeCount && body.contains(s.anchorNode) ? s.getRangeAt(0).cloneRange() : null; };
    const insertAtCaret = (html, at = keepCaret()) => {
      body.focus();
      const s = getSelection();
      if (at) { s.removeAllRanges(); s.addRange(at); } else { const rg = document.createRange(); rg.selectNodeContents(body); rg.collapse(false); s.removeAllRanges(); s.addRange(rg); }
      document.execCommand('insertHTML', false, html);
      body.dispatchEvent(new Event('input'));
    };
    const tool = (ic, title, fn) => h('button', { class: 'btn ghost icon sm', type: 'button', title, onmousedown: (e) => e.preventDefault(), onclick: fn }, icon(ic, 15));
    const bar = h('div', { class: 'row', style: { gap: '2px', flexWrap: 'wrap' } },
      tool('bold', 'Bold', ex('bold')), tool('italic', 'Italic', ex('italic')), tool('underline', 'Underline', ex('underline')), tool('list', 'Bullets', ex('insertUnorderedList')), tool('olist', 'Numbers', ex('insertOrderedList')),
      tool('link', 'Link', async (e) => { e.preventDefault(); const u = await Nexa.promptBox('Add a link', 'Web address', 'https://'); if (u && /^(https?:|mailto:)/i.test(u)) { body.focus(); document.execCommand('createLink', false, u); } }),
      tool('sparkle', init.context ? 'Write the reply with Nexa AI' : 'Write with Nexa AI', () => aiWrite()),
      tool('smile', 'Emoji', (e) => Nexa.emojiPicker(e.currentTarget, (em) => { insertAtCaret(escapeHtml(em)); })),
      tool('video', 'Add a Huddle call link', async () => {
        if (Nexa.state.onlineCalls) return Nexa.call.online();
        const at = keepCaret();
        let r;
        try { r = await api.post('/api/mail/call-link', { subject: subject.value }); } catch (err) { return fail(err); }
        insertAtCaret(`<p><a href="${escapeHtml(r.url)}">Join my video call</a> (opens in the browser, no account needed)<br>${escapeHtml(r.url)}</p>`, at);
        toast(`Call link added. When it's time, join from #${r.channel_name} in Huddle. The link works for 7 days.`);
      }),
      tool('clip', 'Attach', (e) => menu(e.currentTarget, [
        { label: 'Upload from this device', icon: 'upload', onClick: async () => { const fs = await Nexa.pickFile('', true); for (const f of fs) { const v = await Nexa.vaultUpload(f); if (v) atts.push(v); } drawAtts(); } },
        { label: 'Pick from Vault', icon: 'vault', onClick: async () => { const f = await Nexa.pickVaultFile(); if (f) { atts.push(f); drawAtts(); } } },
      ])),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => { ccRow.classList.remove('hidden'); bccRow.classList.remove('hidden'); e.currentTarget.remove(); } }, 'Cc / Bcc'));
    // Nexa AI (Pro) writes or rewrites text into this message. It only fills the message in: sending is always the person's own press.
    const selText = () => { const s = getSelection(); return s.rangeCount && body.contains(s.anchorNode) ? s.toString() : ''; };
    const aiWrite = () => {
      const at = keepCaret();
      Nexa.pro.aiPanel({
        tasks: init.context ? ['reply', 'write', 'rewrite'] : ['write', 'rewrite'],
        getText: (task) => (task === 'reply' ? init.context : task === 'rewrite' ? selText() || body.innerText : body.innerText),
        onInsert: (text, replace) => {
          let rg = at;
          if (rg && !replace) { rg = rg.cloneRange(); rg.collapse(false); }
          if (!rg) { rg = document.createRange(); rg.setStart(body, 0); rg.collapse(true); } // a reply goes above the quoted message
          const html = String(text).split(/\n{2,}/).map((p) => '<p>' + escapeHtml(p).replace(/\n/g, '<br>') + '</p>').join('');
          insertAtCaret(html, rg);
        },
      });
    };
    let draftId = init.draft_id || null, sent = false;
    const payload = (draft) => ({ to: to.value(), cc: cc.value(), bcc: bcc.value(), subject: subject.value, body_html: body.innerHTML, attachments: atts.map((f) => f.id), reply_to: init.reply_to, draft, draft_id: draftId, ...(invite ? { invite } : {}) });
    const hasContent = () => to.value().length || subject.value.trim() || body.innerText.trim();
    const saveDraft = async () => { if (sent || !hasContent()) return; try { const r = await api.post('/api/mail', payload(true)); draftId = r.id; } catch { /* drafts are best effort */ } };
    const autosave = Nexa.debounce(saveDraft, 2500);
    [subject, body, to.input].forEach((el) => el.addEventListener('input', autosave));
    drawInvite();
    modal({ title: init.reply_to ? 'Reply' : 'New email', wide: true,
      body: [h('label', { class: 'field' }, 'To', to.el), ccRow, bccRow, h('label', { class: 'field' }, 'Subject', subject), inviteBox, bar, body, attBox],
      onClose: () => { autosave.cancel(); if (!sent && hasContent()) saveDraft().then(() => { toast('Saved to Drafts'); if (R && R.folder === 'drafts') load(); }); },
      actions: [
        draftId ? { label: 'Discard draft', kind: 'danger', onClick: async () => { sent = true; await api.del('/api/mail/' + draftId).catch(() => {}); if (R) load(); } } : null,
        { label: 'Close' },
        { label: 'Send', kind: 'primary', onClick: async () => {
          if (!to.value().length && !cc.value().length && !bcc.value().length) { toast('Add at least one recipient.', 'bad'); return false; }
          try {
            autosave.cancel(); const r = await api.post('/api/mail', payload(false)); sent = true;
            toast(sentNote(r), r && r.self_only ? 'bad' : undefined);
            if (R) load();
          } catch (e) { fail(e); return false; }
        } },
      ].filter(Boolean) });
    setTimeout(() => (to.value().length ? body : to.input).focus(), 50);
    if (init.ai) setTimeout(aiWrite, 80);
  }

  // says where the mail went: by email, inside Nexa, or nowhere but Sent
  function sentNote(r) {
    r = r || {};
    const parts = [];
    if (r.self_only) return "That's your own address, and outside email isn't set up here, so it's only in your Sent folder.";
    if (r.emailed && r.emailed.length) parts.push(`Emailed ${r.emailed.join(', ')}.`);
    if (r.inside && r.inside.length) parts.push(`${r.inside.join(', ')} ${r.inside.length === 1 ? 'is' : 'are'} in this workspace, so ${r.inside.length === 1 ? 'it' : 'they'} got it in Relay, not by email.`);
    if (r.not_attached && r.not_attached.length) parts.push(`Outside people got it without ${r.not_attached.join(', ')}, since only Vault uploads up to 10 MB go along.`);
    if (r.invite) parts.push(r.invite.via ? `The invite is on your Cadence calendar, and your ${r.invite.via} calendar sends it to outside guests.` : 'The invite is on your Cadence calendar and theirs.');
    return parts.length ? 'Sent. ' + parts.join(' ') : 'Sent';
  }

  Nexa.Router.add('/relay', (p) => open({ folder: new URLSearchParams(p.qs || '').get('folder') }));
  // ---------- bringing a mailbox over from a file ----------
  // .eml files one at a time, an .mbox in pieces split at message boundaries, an Outlook .pst in chunks
  // that the server reads in the background. Folders, dates, read state and attachments come too.
  const MBOX_PIECE = 8 * 1024 * 1024;
  const FROM_LINE = new TextEncoder().encode('\nFrom ');
  const SEPARATOR = /^From \S* +(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/; // the same test the server uses
  function lastFromLine(bytes) {
    for (let i = bytes.length - FROM_LINE.length; i > 0; i--) {
      let hit = true;
      for (let j = 0; j < FROM_LINE.length; j++) if (bytes[i + j] !== FROM_LINE[j]) { hit = false; break; }
      if (hit && SEPARATOR.test(new TextDecoder('latin1').decode(bytes.subarray(i + 1, Math.min(bytes.length, i + 200))))) return i + 1;
    }
    return -1;
  }
  const folderName = (f) => {
    const parts = String(f.webkitRelativePath || '').split('/').slice(0, -1);
    const base = f.name.replace(/\.(mbox|mbx|eml)$/i, '');
    if (/\.mbox$/i.test(f.name)) return [...parts.filter((p) => !/\.mbox$/i.test(p)).slice(1), base].join('/');
    const box = parts.filter((p) => /\.mbox$/i.test(p)).map((p) => p.replace(/\.mbox$/i, '')); // an Apple Mail export: Inbox.mbox/mbox
    if (box.length) return box.join('/');
    return parts.slice(1).join('/'); // a folder of .eml files keeps its subfolders' names
  };
  function importMail() {
    const status = h('div', { class: 'muted small', style: { marginTop: '12px', minHeight: '1.4em' } });
    const bar = h('progress', { max: 100, value: 0, style: { width: '100%', display: 'none' } });
    let busy = false, stop = false;
    const total = { imported: 0, duplicates: 0, left_out: 0, failed: 0, attachments_skipped: 0, full: false, error: null };
    const add = (r) => { for (const k of ['imported', 'duplicates', 'left_out', 'failed', 'attachments_skipped']) total[k] += r[k] || 0; if (r.full) { total.full = true; total.error = r.error; } };
    const say = (t) => { status.textContent = t; };
    async function run(files) {
      if (busy || !files.length) return;
      busy = true; bar.style.display = '';
      try {
        const list = files.filter((f) => /\.(eml|mbox|mbx|pst)$/i.test(f.name) || f.name === 'mbox');
        if (!list.length) { say('Choose .eml, .mbox or .pst files.'); return; }
        for (let i = 0; i < list.length && !stop && !total.full; i++) {
          const f = list[i];
          const n = f.name.toLowerCase();
          if (n.endsWith('.pst')) await sendPst(f);
          else if (n.endsWith('.eml')) {
            say(`Importing ${f.name} (${i + 1} of ${list.length})`); bar.value = (i / list.length) * 100;
            add(await api('/api/mail/import', { method: 'POST', raw: f, headers: { 'x-kind': 'eml', 'x-folder': encodeURIComponent(folderName(f)), 'content-type': 'application/octet-stream' } }));
          } else await sendMbox(f);
        }
        const parts = [`${total.imported} message${total.imported === 1 ? '' : 's'} imported`];
        if (total.duplicates) parts.push(`${total.duplicates} already here`);
        if (total.left_out) parts.push(`${total.left_out} left out (spam, deleted or not mail)`);
        if (total.failed) parts.push(`${total.failed} couldn't be read`);
        if (total.attachments_skipped) parts.push(`${total.attachments_skipped} attachment${total.attachments_skipped === 1 ? '' : 's'} too big to keep`);
        say(parts.join(', ') + '.' + (total.full ? ' ' + total.error : stop ? ' Stopped.' : ''));
        bar.value = 100;
        if (R) { R.info = null; load(); }
      } catch (e) { say(e.message); } finally { busy = false; }
    }
    async function sendMbox(f) {
      let pos = 0, carry = new Uint8Array(0);
      while ((pos < f.size || carry.length) && !stop && !total.full) {
        const next = pos < f.size ? new Uint8Array(await f.slice(pos, pos + MBOX_PIECE).arrayBuffer()) : new Uint8Array(0);
        pos += next.length;
        const buf = new Uint8Array(carry.length + next.length); buf.set(carry); buf.set(next, carry.length);
        let cut = pos < f.size ? lastFromLine(buf) : buf.length;
        if (cut <= 0) cut = pos < f.size && buf.length < 64 * 1024 * 1024 ? 0 : buf.length; // one huge message: keep reading until it ends
        if (cut > 0) {
          say(`Importing ${f.name}: ${Math.round((pos / f.size) * 100)}%`); bar.value = (pos / f.size) * 100;
          add(await api('/api/mail/import', { method: 'POST', raw: buf.slice(0, cut), headers: { 'x-kind': 'mbox', 'x-folder': encodeURIComponent(folderName(f)), 'content-type': 'application/octet-stream' } }));
        }
        carry = buf.slice(cut);
        if (pos >= f.size && cut >= buf.length) break;
      }
    }
    async function sendPst(f) {
      const s = await api(`/api/mail/import/pst/start?size=${f.size}`, { method: 'POST' });
      try {
        for (let off = 0; off < f.size && !stop; off += s.chunk) {
          say(`Sending ${f.name}: ${Math.round((off / f.size) * 100)}%`); bar.value = (off / f.size) * 50;
          await api(`/api/mail/import/pst/${s.upload}/chunk?offset=${off}`, { method: 'POST', raw: f.slice(off, off + s.chunk), headers: { 'content-type': 'application/octet-stream' } });
        }
      } catch (e) { api.del(`/api/mail/import/pst/${s.upload}`).catch(() => {}); throw e; }
      if (stop) { api.del(`/api/mail/import/pst/${s.upload}`).catch(() => {}); return; }
      const { job } = await api(`/api/mail/import/pst/${s.upload}/finish`, { method: 'POST' });
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        const j = await api.get(`/api/mail/import/jobs/${job}`);
        say(`Reading ${f.name}${j.folder ? ' (' + j.folder + ')' : ''}: ${j.imported} imported so far`); bar.value = 50 + Math.min(49, j.imported / 50);
        if (j.state !== 'running') {
          add(j);
          if (j.state === 'failed') throw new Error(j.error || `Nexa couldn't read ${f.name}.`);
          return;
        }
      }
    }
    const pick = (dir) => {
      const i = h('input', { type: 'file', multiple: true, accept: dir ? undefined : '.eml,.mbox,.mbx,.pst', style: { display: 'none' } });
      if (dir) i.webkitdirectory = true;
      i.addEventListener('change', () => { run([...i.files]); i.remove(); });
      document.body.append(i); i.click();
    };
    modal({ title: 'Import mail', onClose: () => { stop = true; },
      body: [
        h('p', { style: { marginTop: 0 } }, 'Bring mail over from another app. Folders, dates, who it was from and to, read state and attachments come with it. Spam and deleted mail stay behind, and a message already here is skipped.'),
        h('ul', { class: 'small', style: { paddingLeft: '18px', lineHeight: 1.6 } },
          h('li', {}, h('b', {}, 'Outlook: '), 'File > Open & Export > Import/Export > Export to a file > Outlook Data File (.pst).'),
          h('li', {}, h('b', {}, 'Gmail: '), 'download your mail from Google Takeout and choose the .mbox file.'),
          h('li', {}, h('b', {}, 'Apple Mail: '), 'Mailbox > Export Mailbox, then choose the folder it made.'),
          h('li', {}, h('b', {}, 'Thunderbird and others: '), 'choose the mailbox files, or a folder of .eml messages.')),
        h('div', { class: 'row', style: { gap: '8px' } },
          h('button', { class: 'btn primary', type: 'button', onclick: () => pick(false) }, icon('upload', 16), 'Choose files'),
          h('button', { class: 'btn', type: 'button', onclick: () => pick(true) }, icon('folder', 16), 'Choose a folder')),
        status, bar,
      ],
      actions: [{ label: 'Close' }] });
  }

  Nexa.apps.relay = { compose, importMail };
})();
