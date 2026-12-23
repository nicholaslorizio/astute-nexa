/* Huddle: channels, direct messages, threads, reactions, file sharing and video calls. */
'use strict';
(function () {
  const { h, $, $$, clear, icon, api, toast, fail, modal, menu, avatar, fmtTime, fmtDate, timeAgo, fileIcon, fileRoute, confirmBox, escapeHtml } = Nexa;
  const EMOJI = ['👍', '❤️', '😂', '🎉', '👀', '🙏', '🔥', '✅'];
  let S = null; // view state while Huddle is open

  function linkify(text) {
    const out = [];
    const re = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])|(@[A-Za-z][\w.-]*)|(\*\*[^*]+\*\*)|(`[^`]+`)/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(text.slice(last, m.index));
      if (m[1]) out.push(h('a', { href: m[1], target: '_blank', rel: 'noopener noreferrer' }, m[1]));
      else if (m[2]) out.push(h('b', { style: { color: 'var(--huddle)' } }, m[2]));
      else if (m[3]) out.push(h('b', {}, m[3].slice(2, -2)));
      else if (m[4]) out.push(h('code', { style: { fontFamily: 'var(--mono)', background: 'var(--bg-3)', padding: '0 4px', borderRadius: '4px' } }, m[4].slice(1, -1)));
      last = re.lastIndex;
    }
    if (last < text.length) out.push(text.slice(last));
    // spirit animal faces in the plain parts
    if (Nexa.withStickers) return out.flatMap((p) => (typeof p === 'string' ? Nexa.withStickers(p) : [p]));
    return out;
  }
  const chanLabel = (c) => (c.kind === 'dm' ? (c.people && c.people.length ? c.people.map((p) => p.name).join(', ') : 'Just you') : c.name);

  async function open({ id }) {
    const view = Nexa.shell('huddle');
    if (!Nexa.state.users.length) Nexa.state.users = (await api.get('/api/users')).users;
    const side = h('nav', { class: 'h-side' });
    const main = h('section', { class: 'h-main' });
    const root = h('div', { class: 'huddle' }, side, main);
    view.append(root);
    S = { id, side, main, root, channels: [], browse: [], thread: null, typing: new Map(), offs: [] };
    await loadChannels();
    if (!id) { const g = S.channels.find((c) => c.name === 'general') || S.channels[0]; if (g) return Nexa.router.go('#/huddle/' + g.id); }
    else await openChannel(id);
    const offs = [
      Nexa.rt.on('message.new', ({ message: m }) => {
        if (!S) return;
        if (m.channel_id === S.id) {
          if (m.parent_id) { bumpReplies(m.parent_id, 1); if (S.thread === m.parent_id) appendMsg(S.threadList, m, true); }
          else { appendMsg(S.list, m); markRead(); }
          S.typing.delete(m.user_id); drawTyping();
        } else loadChannels();
      }),
      Nexa.rt.on('message.edit', ({ message: m }) => { if (!S) return; $$(`[data-mid="${m.id}"]`, S.root).forEach((el) => el.replaceWith(msgEl(m, el.classList.contains('cont'), !!el.closest('.thread-panel')))); }),
      Nexa.rt.on('message.delete', ({ id: mid }) => { if (S) $$(`[data-mid="${mid}"]`, S.root).forEach((el) => el.remove()); }),
      Nexa.rt.on('channels.changed', () => S && loadChannels()),
      Nexa.rt.on('typing', (m) => { if (!S || m.channel_id !== S.id) return; S.typing.set(m.user_id, { name: m.name, at: Date.now() }); drawTyping(); setTimeout(drawTyping, 4200); }),
      Nexa.rt.on('call.peer', (m) => { if (S && m.channel_id === S.id) drawCallBadge(m.participants); }),
      Nexa.rt.on('call.left', (m) => { if (S && m.channel_id === S.id) drawCallBadge(m.participants); }),
    ];
    return { leave: () => { offs.forEach((f) => f()); S = null; } };
  }

  async function loadChannels() {
    const r = await api.get('/api/channels');
    S.channels = r.channels; S.browse = r.browse;
    Nexa.setPresence(r.presence || Object.fromEntries((r.online || []).map((uid) => [uid, 'online'])), r.dots_off);
    const me = Nexa.state.user;
    clear(S.side);
    const chans = r.channels.filter((c) => c.kind !== 'dm' && !c.crew_id).sort((a, b) => a.name.localeCompare(b.name));
    // each crew's always-open room, with the crew's color
    const rooms = r.channels.filter((c) => c.crew_id).map((c) => ({ c, crew: Nexa.crews.byId(c.crew_id) || { name: c.name, color: 'blue' } })).sort((a, b) => a.crew.name.localeCompare(b.crew.name));
    const dms = r.channels.filter((c) => c.kind === 'dm').sort((a, b) => (b.last_at || 0) - (a.last_at || 0));
    S.side.append(h('div', { class: 'sect' }, 'Channels', me.role !== 'guest' ? h('button', { class: 'btn ghost icon sm', title: 'New channel', onclick: newChannel }, icon('plus', 14)) : null));
    for (const c of chans) S.side.append(h('a', { class: 'h-item' + (c.id === S.id ? ' on' : '') + (c.unread ? ' unread' : ''), href: '#/huddle/' + c.id, onclick: () => S.root.classList.remove('list') }, icon(c.kind === 'private' ? 'lock' : 'hash', 15), h('span', { class: 'grow ellipsis' }, c.name),
      c.in_call ? h('span', { title: 'Call in progress', style: { color: 'var(--ok)' } }, icon('video', 14)) : null, c.unread ? h('span', { class: 'badge' }, c.unread) : null));
    if (rooms.length) {
      S.side.append(h('div', { class: 'sect' }, 'Crews'));
      for (const { c, crew } of rooms) S.side.append(h('a', { class: 'h-item' + (c.id === S.id ? ' on' : '') + (c.unread ? ' unread' : ''), href: '#/huddle/' + c.id, onclick: () => S.root.classList.remove('list') },
        h('span', { class: 'crew-dot', 'data-color': crew.color }), h('span', { class: 'grow ellipsis' }, crew.name),
        c.in_call ? h('span', { title: 'Someone is in the room', style: { color: 'var(--ok)' } }, icon('video', 14)) : null, c.unread ? h('span', { class: 'badge' }, c.unread) : null));
    }
    if (S.browse.length) S.side.append(h('button', { class: 'h-item', style: { border: 0, background: 'none', width: '100%' }, onclick: browse }, icon('search', 15), h('span', { class: 'muted' }, `Browse ${S.browse.length} more`)));
    S.side.append(h('div', { class: 'sect' }, 'Direct messages', h('button', { class: 'btn ghost icon sm', title: 'New message', onclick: newDm }, icon('plus', 14))));
    for (const c of dms) {
      const p = c.people[0] || me;
      S.side.append(h('a', { class: 'h-item' + (c.id === S.id ? ' on' : '') + (c.unread ? ' unread' : ''), href: '#/huddle/' + c.id, onclick: () => S.root.classList.remove('list') }, avatar(p, 'sm'), h('span', { class: 'grow ellipsis' }, chanLabel(c)), c.unread ? h('span', { class: 'badge' }, c.unread) : null));
    }
    if (!dms.length) S.side.append(h('div', { class: 'muted small', style: { padding: '4px 10px' } }, 'Start one with the + button.'));
    Nexa.refreshBadges();
  }

  async function openChannel(id, before) {
    let r;
    try { r = await api.get(`/api/channels/${id}/messages`); } catch (e) { clear(S.main).append(h('div', { class: 'empty' }, e.message)); return; }
    const c = S.channels.find((x) => x.id === id) || { ...r.channel, people: [] };
    const member = S.channels.some((x) => x.id === id);
    S.chan = c;
    clear(S.main);
    const callBadge = h('span', { 'data-callbadge': '' });
    S.root.classList.remove('list');
    const head = h('header', { class: 'h-head' },
      h('button', { class: 'btn ghost icon sm h-back', 'aria-label': 'All conversations', onclick: () => S.root.classList.add('list') }, icon('back', 18)),
      c.kind === 'dm' ? avatar(c.people[0] || Nexa.state.user) : icon(c.kind === 'private' ? 'lock' : 'hash', 18),
      h('div', { class: 'grow' }, h('h3', {}, chanLabel(c)), c.topic ? h('div', { class: 'muted small ellipsis' }, c.topic) : null),
      callBadge,
      member ? h('button', { class: 'btn sm', onclick: () => Nexa.call.start(id, chanLabel(c), false) }, icon('phone', 15), 'Audio') : null,
      // a crew's room is always open: anyone in the crew drops in, no invite needed
      member ? h('button', { class: 'btn primary sm', title: c.crew_id ? 'Join the room by video. Anyone in the crew can drop in.' : null, onclick: () => Nexa.call.start(id, chanLabel(c), true) }, icon('video', 15), c.crew_id ? 'Drop in' : 'Video call') : null,
      member && Nexa.state.user.role !== 'guest' ? h('button', { class: 'btn sm', title: 'Make a link someone without an account can use to join a call here', onclick: () => Nexa.call.linkBox(id) }, icon('link', 15), 'Call link') : null,
      h('button', { class: 'btn ghost icon sm', 'aria-label': 'Channel options', onclick: (e) => chanMenu(e.currentTarget, c, member) }, icon('more', 16)));
    S.list = h('div', { class: 'msgs' });
    const typing = h('div', { class: 'typing', 'data-typing': '' });
    S.main.append(head, S.list, typing, member ? composer(id, null) : h('div', { class: 'composer', style: { padding: '14px', textAlign: 'center' } },
      h('button', { class: 'btn primary', onclick: async () => { await api.post(`/api/channels/${id}/join`); await loadChannels(); openChannel(id); } }, `Join #${c.name}`)));
    if (!r.messages.length) S.list.append(h('div', { class: 'empty' }, h('div', { style: { fontSize: '40px' } }, '👋'), c.kind === 'dm' ? 'This is the start of your conversation.' : `This is the start of #${c.name}.`));
    let prev = null;
    for (const m of r.messages) { appendMsg(S.list, m, false, prev); prev = m; }
    S.list.scrollTop = S.list.scrollHeight;
    drawCallBadge(r.in_call);
    S.side.querySelectorAll('.h-item').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === '#/huddle/' + id));
    const it = S.side.querySelector(`.h-item[href="#/huddle/${id}"]`); if (it) { it.classList.remove('unread'); const b = it.querySelector('.badge'); if (b) b.remove(); }
    Nexa.refreshBadges();
  }
  const markRead = Nexa.debounce(() => S && api.get(`/api/channels/${S.id}/messages?before=1`).catch(() => {}), 1500);
  function drawCallBadge(list) {
    if (S) S.inCall = list || [];
    const b = S && $('[data-callbadge]', S.main); if (!b) return;
    clear(b);
    if (!list || !list.length) return;
    b.append(h('span', { class: 'pill', style: { background: 'color-mix(in srgb, var(--ok) 18%, transparent)', color: 'var(--ok)' } }, icon('video', 13), `${list.length} in call`));
    // a call is on here and you aren't in it (you left, or it started without you): one tap joins it again
    const me = Nexa.state.user.id;
    const inIt = Nexa.call.current() === S.id;
    if (!inIt && !list.some((p) => p.id === me) && S.channels.some((x) => x.id === S.id)) {
      b.append(' ', h('button', { class: 'btn primary sm', 'data-joincall': '', onclick: () => Nexa.call.start(S.id, chanLabel(S.chan), true) }, 'Join call'));
    }
  }
  function drawTyping() {
    const el = S && $('[data-typing]', S.main); if (!el) return;
    const now = Date.now(); for (const [k, v] of S.typing) if (now - v.at > 4000) S.typing.delete(k);
    const names = [...S.typing.values()].map((v) => v.name.split(' ')[0]);
    el.textContent = names.length ? `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} typing…` : '';
  }

  function appendMsg(list, m, inThread, prev) {
    const empty = list.querySelector('.empty'); if (empty) empty.remove();
    if (prev === undefined) { const last = list.lastElementChild; prev = last && last._m; }
    const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
    if (newDay && !inThread) list.append(h('div', { class: 'day-sep' }, fmtDate(m.created_at, { weekday: 'long' })));
    const cont = !newDay && prev && prev.user_id === m.user_id && m.created_at - prev.created_at < 5 * 60000;
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    list.append(msgEl(m, cont, inThread));
    if (stick || m.user_id === Nexa.state.user.id) list.scrollTop = list.scrollHeight;
  }
  function msgEl(m, cont, inThread) {
    const me = Nexa.state.user;
    const u = m.user_id ? (Nexa.userById(m.user_id) || { id: m.user_id, name: m.user_name }) : { id: 'nexa', name: 'Nexa' };
    const reacts = h('div', { class: 'reacts' }, Object.entries(m.reactions || {}).map(([em, users]) => h('button', { class: users.includes(me.id) ? 'mine' : '', title: users.map((x) => (Nexa.userById(x) || {}).name).join(', '), onclick: () => react(m, em) }, `${em} ${users.length}`)));
    const el = h('div', { class: 'msg' + (cont ? ' cont' : ''), 'data-mid': m.id },
      avatar(u),
      h('div', { class: 'grow', style: { minWidth: 0 } },
        cont ? null : h('div', {}, h('span', { class: 'who', 'data-uid': u.id !== 'nexa' && !u.agent ? u.id : null }, u.name), u.id !== 'nexa' ? Nexa.crews.tags(u.id) : null, h('span', { class: 'time' }, fmtTime(m.created_at)), m.edited_at ? h('span', { class: 'time' }, '(edited)') : null),
        m.deleted ? h('div', { class: 'body muted' }, 'This message was deleted.') : h('div', { class: 'body' }, linkify(m.body)),
        m.file ? h('a', { class: 'file-chip', href: fileRoute(m.file), target: m.file.kind === 'upload' ? '_blank' : null }, fileIcon(m.file), h('div', {}, h('b', {}, m.file.title), h('div', { class: 'muted small' }, m.file.kind === 'upload' ? Nexa.fmtSize(m.file.size) : Nexa.appById(Nexa.KIND_APP[m.file.kind]).name))) : null,
        reacts,
        !inThread && m.replies ? h('button', { class: 'btn ghost sm', style: { color: 'var(--huddle)', marginTop: '2px', paddingLeft: 0 }, 'data-replies': m.id, onclick: () => openThread(m) }, `${m.replies} repl${m.replies === 1 ? 'y' : 'ies'}`) : null),
      m.deleted ? null : h('div', { class: 'acts' },
        EMOJI.slice(0, 3).map((em) => h('button', { title: 'React ' + em, onclick: () => react(m, em) }, em)),
        h('button', { title: 'More reactions', onclick: (e) => menu(e.currentTarget, EMOJI.map((em) => ({ label: em, onClick: () => react(m, em) }))) }, icon('smile', 15)),
        !inThread ? h('button', { title: 'Reply in thread', onclick: () => openThread(m) }, icon('reply', 15)) : null,
        m.user_id === me.id ? h('button', { title: 'Edit', onclick: () => editMsg(m) }, icon('edit', 15)) : null,
        m.user_id === me.id || ['owner', 'admin'].includes(me.role) ? h('button', { title: 'Delete', onclick: async () => { if (await confirmBox('Delete this message?', 'It will be removed for everyone.', 'Delete', true)) api.del('/api/messages/' + m.id).catch(fail); } }, icon('trash', 15)) : null));
    el._m = m;
    return el;
  }
  function bumpReplies(pid, n) {
    const el = S.list && S.list.querySelector(`[data-mid="${pid}"]`); if (!el) return;
    el._m.replies = (el._m.replies || 0) + n;
    el.replaceWith(msgEl(el._m, el.classList.contains('cont'), false));
  }
  const react = (m, em) => api.post(`/api/messages/${m.id}/reactions`, { emoji: em }).catch(fail);
  function editMsg(m) {
    const t = h('textarea', { class: 'input', rows: 4 }, m.body);
    modal({ title: 'Edit message', body: t, actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', onClick: async () => { try { await api.patch('/api/messages/' + m.id, { body: t.value }); } catch (e) { fail(e); return false; } } }] });
  }

  /** The newest part of the conversation on screen, as plain text, for Nexa AI. */
  function chatText(list) {
    const t = String((list && list.innerText) || '').trim();
    return t.length > 12000 ? t.slice(-12000) : t;
  }

  function composer(cid, parentId) {
    const ta = h('textarea', { rows: 1, placeholder: parentId ? 'Reply…' : `Message ${S.chan.kind === 'dm' ? chanLabel(S.chan) : '#' + S.chan.name}`, 'aria-label': 'Message' });
    let attach = null;
    const chip = h('div', { style: { padding: '0 12px' } });
    const send = async () => {
      const body = ta.value.trim();
      if (!body && !attach) return;
      ta.value = ''; grow();
      try { await api.post(`/api/channels/${cid}/messages`, { body, file_id: attach && attach.id, parent_id: parentId }); attach = null; clear(chip); } catch (e) { fail(e); ta.value = body; }
    };
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(200, ta.scrollHeight) + 'px'; };
    const sendTyping = Nexa.debounce(() => {}, 0);
    let lastTyping = 0;
    ta.addEventListener('input', () => { grow(); if (Date.now() - lastTyping > 2500) { lastTyping = Date.now(); Nexa.rt.send({ t: 'typing', channel_id: cid }); } sendTyping(); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
    const setAttach = (f) => { attach = f; clear(chip).append(h('div', { class: 'file-chip' }, fileIcon(f), h('span', {}, f.title), h('button', { class: 'btn ghost icon sm', onclick: () => { attach = null; clear(chip); } }, icon('close', 14)))); };
    const box = h('div', { class: 'composer' }, chip, ta, h('div', { class: 'bar' },
      h('button', { class: 'btn ghost icon sm', title: 'Attach a file', onclick: async (e) => {
        menu(e.currentTarget, [
          { label: 'Upload from this device', icon: 'upload', onClick: async () => { const [f] = await Nexa.pickFile(); if (f) setAttach(await Nexa.vaultUpload(f)); } },
          { label: 'Pick from Vault', icon: 'vault', onClick: async () => { const f = await Nexa.pickVaultFile(); if (f) setAttach(f); } },
        ]);
      } }, icon('clip', 16)),
      h('button', { class: 'btn ghost icon sm', title: 'Emoji', onclick: (e) => Nexa.emojiPicker(e.currentTarget, (em) => { ta.value += em; ta.focus(); grow(); }) }, icon('smile', 16)),
      // Pro: Nexa AI drafts a message or a reply from the conversation on screen; it fills the box and the person sends it
      Nexa.pro.aiButton(ta, { tasks: ['reply', 'write', 'rewrite'], context: () => chatText(parentId ? S.threadList : S.list) }),
      h('span', { class: 'grow muted small' }, 'Enter to send, Shift+Enter for a new line'),
      h('button', { class: 'btn primary sm', onclick: send }, icon('send', 14), 'Send')));
    box.addEventListener('dragover', (e) => e.preventDefault());
    box.addEventListener('drop', async (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) setAttach(await Nexa.vaultUpload(f)); });
    setTimeout(() => ta.focus(), 30);
    return box;
  }

  async function openThread(m) {
    $$('.thread-panel', S.root).forEach((p) => p.remove());
    S.thread = m.id;
    const r = await api.get(`/api/channels/${m.channel_id}/messages?thread=${m.id}`);
    S.threadList = h('div', { class: 'msgs' });
    const panel = h('aside', { class: 'thread-panel' },
      h('header', { class: 'h-head' }, h('h3', { class: 'grow' }, 'Thread'), h('button', { class: 'btn ghost icon sm', 'aria-label': 'Close thread', onclick: () => { panel.remove(); S.thread = null; } }, icon('close', 16))),
      S.threadList, composer(m.channel_id, m.id));
    S.threadList.append(msgEl(m, false, true), h('div', { class: 'day-sep' }, `${r.messages.length} repl${r.messages.length === 1 ? 'y' : 'ies'}`));
    for (const x of r.messages) appendMsg(S.threadList, x, true);
    S.root.append(panel);
  }

  function chanMenu(anchor, c, member) {
    const me = Nexa.state.user;
    menu(anchor, [
      c.kind !== 'dm' && { label: 'Members', icon: 'people', onClick: () => members(c) },
      c.kind !== 'dm' && member && !c.crew_id && { label: 'Add people', icon: 'plus', onClick: () => addPeople(c) },
      c.crew_id && { label: 'Who is in this crew', icon: 'people', onClick: () => Nexa.router.go('#/people') },
      c.kind !== 'dm' && ['owner', 'admin'].includes(me.role) && { label: 'Edit topic', icon: 'edit', onClick: async () => { const t = await Nexa.promptBox('Channel topic', 'Topic', c.topic || ''); if (t !== null) { await api.patch('/api/channels/' + c.id, { topic: t }).catch(fail); openChannel(c.id); } } },
      { label: 'Microphone, camera and speaker', icon: 'settings', onClick: () => Nexa.call.devices() },
      { label: 'Plan a meeting here', icon: 'cadence', onClick: () => { Nexa.router.go('#/cadence'); setTimeout(() => Nexa.apps.cadence.newEvent({ title: c.kind === 'dm' ? 'Catch up' : `#${c.name} sync`, huddle: true }), 300); } },
      c.kind !== 'dm' && member && c.name !== 'general' && !c.crew_id && '-',
      c.kind !== 'dm' && member && c.name !== 'general' && !c.crew_id && { label: 'Leave channel', icon: 'logout', danger: true, onClick: async () => { await api.post(`/api/channels/${c.id}/leave`).catch(fail); Nexa.router.go('#/huddle'); } },
    ]);
  }
  async function members(c) {
    const r = await api.get(`/api/channels/${c.id}/members`);
    modal({ title: `Members of #${c.name}`, body: r.members.map((u) => h('div', { class: 'person' }, avatar(u), h('div', { class: 'grow' }, h('b', { 'data-uid': u.id }, u.name), h('div', { class: 'muted small' }, u.title || u.role)))), actions: [{ label: 'Close' }] });
  }
  function peoplePicker(exclude = []) {
    const box = h('div', { style: { maxHeight: '320px', overflow: 'auto' } });
    for (const u of Nexa.state.users.filter((x) => x.id !== Nexa.state.user.id && !exclude.includes(x.id))) box.append(h('label', { class: 'person check' }, h('input', { type: 'checkbox', value: u.id }), avatar(u, 'sm'), h('div', {}, u.name, h('div', { class: 'muted small' }, u.email))));
    if (!box.children.length) box.append(h('p', { class: 'muted' }, 'No one else here yet. Invite people from the People page.'));
    return { el: box, value: () => $$('input:checked', box).map((i) => i.value) };
  }
  async function addPeople(c) {
    const r = await api.get(`/api/channels/${c.id}/members`);
    const p = peoplePicker(r.members.map((m) => m.id));
    modal({ title: `Add people to #${c.name}`, body: p.el, actions: [{ label: 'Cancel' }, { label: 'Add', kind: 'primary', onClick: async () => { try { await api.post(`/api/channels/${c.id}/members`, { user_ids: p.value() }); toast('Added'); } catch (e) { fail(e); return false; } } }] });
  }
  function newChannel() {
    const name = h('input', { class: 'input', placeholder: 'e.g. marketing', required: true });
    const topic = h('input', { class: 'input', placeholder: 'What is it for?' });
    const priv = h('input', { type: 'checkbox' });
    modal({ title: 'New channel', body: [h('label', { class: 'field' }, 'Name', name), h('label', { class: 'field' }, 'Topic (optional)', topic), h('label', { class: 'check' }, priv, 'Private: only people you add can see it')],
      actions: [{ label: 'Cancel' }, { label: 'Create', kind: 'primary', submit: true, onClick: async () => {
        try { const r = await api.post('/api/channels', { name: name.value, topic: topic.value, kind: priv.checked ? 'private' : 'public' }); await loadChannels(); Nexa.router.go('#/huddle/' + r.channel.id); } catch (e) { fail(e); return false; }
      } }] });
  }
  function newDm() {
    const p = peoplePicker();
    modal({ title: 'New message', body: [h('p', { class: 'muted small', style: { margin: 0 } }, 'Pick one person, or a few for a group chat.'), p.el], actions: [{ label: 'Cancel' }, { label: 'Start', kind: 'primary', onClick: async () => {
      const ids = p.value(); if (!ids.length) return false;
      try { const r = await api.post('/api/dm', { user_ids: ids }); Nexa.router.go('#/huddle/' + r.channel.id); } catch (e) { fail(e); return false; }
    } }] });
  }
  function browse() {
    modal({ title: 'Browse channels', body: S.browse.map((c) => h('div', { class: 'person' }, icon('hash', 16), h('div', { class: 'grow' }, h('b', {}, c.name), h('div', { class: 'muted small' }, `${c.member_count} members${c.topic ? ' · ' + c.topic : ''}`)),
      h('button', { class: 'btn sm', type: 'button', onclick: async () => { await api.post(`/api/channels/${c.id}/join`).catch(fail); $$('.scrim').forEach((s) => s.remove()); await loadChannels(); Nexa.router.go('#/huddle/' + c.id); } }, 'Join'))), actions: [{ label: 'Close' }] });
  }

  Nexa.Router.add('/huddle', () => open({}));
  Nexa.Router.add('/huddle/:id', ({ id }) => open({ id }));
  Nexa.apps.huddle = {
    async dm(userId) { try { const r = await api.post('/api/dm', { user_ids: [userId] }); Nexa.router.go('#/huddle/' + r.channel.id); } catch (e) { fail(e); } },
  };

  // ======================= calls (WebRTC mesh, up to 8 people) =======================
  // Browsers find each other through STUN, and through a TURN relay when the server has one
  // (see server/ice.js). Without TURN, people behind strict office, hotel or mobile networks can't connect.
  const FALLBACK_ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] };
  let iceCache = null;
  const CN = window.NexaCallNet;
  async function loadIce(fresh) {
    if (!fresh && iceCache && Date.now() - iceCache.at < 6 * 3600 * 1000) return iceCache.cfg;
    try {
      const r = await Promise.race([api.get('/api/call/ice'), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 5000))]);
      if (r && Array.isArray(r.iceServers) && r.iceServers.length) {
        iceCache = { at: Date.now(), relay: !!r.relay, cfg: { iceServers: r.iceServers, iceTransportPolicy: r.iceTransportPolicy === 'relay' ? 'relay' : 'all' } };
        return iceCache.cfg;
      }
    } catch { /* use the public STUN servers below */ }
    return iceCache ? iceCache.cfg : FALLBACK_ICE;
  }
  const hasRelay = () => !!(iceCache && iceCache.relay);

  // The microphone and camera for a call (shared/callmedia.js). A device that was let go a moment ago,
  // after leaving a call, can still read as busy, so a busy device is tried once more. When the
  // microphone still won't start, you join listening only instead of not at all.
  const CM = window.NexaCallMedia;
  const CC = window.NexaCallChat;
  const BG = window.NexaCallBg; // call backgrounds: blur or a photo behind you (shared/callbg.js)
  async function getMedia(video) {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Calls only work on a secure https address. Open Nexa from its https link and try again.', 'bad');
      return null;
    }
    const d = devPrefs();
    const r = await CM.acquire(navigator.mediaDevices, { video: !!video, micId: d.mic, camId: d.cam });
    if (r.notice) toast(r.notice, r.audio ? undefined : 'bad');
    return { stream: new MediaStream([r.audio, r.video].filter(Boolean)), video: !!r.video };
  }

  // The microphone, camera and speaker you picked, kept on this device for your next call.
  const DEV_KEY = 'nexa.callDevices';
  function devPrefs() { try { return JSON.parse(localStorage.getItem(DEV_KEY) || '{}') || {}; } catch { return {}; } }
  function saveDev(k, v) {
    const d = devPrefs();
    if (v) d[k] = v; else delete d[k];
    try { localStorage.setItem(DEV_KEY, JSON.stringify(d)); } catch { /* private browsing: the pick lasts for this call */ }
  }
  const deviceOf = (t) => { try { return (t && t.getSettings && t.getSettings().deviceId) || null; } catch { return null; } };
  const deviceFail = (what, kind) => (kind === 'blocked' ? `${what} access is blocked. Allow it for this site in your browser settings.`
    : kind === 'busy' ? `That ${what.toLowerCase()} is in use by another app. Close the other app and try again.`
      : kind === 'missing' ? `That ${what.toLowerCase()} isn't plugged in any more.` : `Nexa could not use that ${what.toLowerCase()}.`);

  // Older Safari and some browsers need the offer or answer made explicitly.
  async function setLocal(pc) {
    try { await pc.setLocalDescription(); } catch (err) {
      if (!err || err.name !== 'TypeError') throw err;
      await pc.setLocalDescription(await (pc.signalingState === 'have-remote-offer' ? pc.createAnswer() : pc.createOffer()));
    }
  }
  const plain = (d) => (d && d.toJSON ? d.toJSON() : { type: d.type, sdp: d.sdp });
  const connected = (pc) => pc.connectionState === 'connected' || ['connected', 'completed'].includes(pc.iceConnectionState);
  let C = null;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  Nexa.call = {
    /** The channel of the call you are in now, or null. */
    current() { return C && C.el && C.el.isConnected ? C.cid : null; },
    /** Call one person: their direct conversation's call starts, and it rings for them. */
    async to(userId, video) {
      const u = Nexa.userById(userId);
      let r;
      try { r = await api.post('/api/dm', { user_ids: [userId] }); } catch (e) { return fail(e); }
      return this.start(r.channel.id, u ? u.name : 'Call', !!video);
    },
    /** The call you are in now ({ channel_id, muted, video, docked }), or null. */
    info() { return this.current() ? { channel_id: C.cid, muted: !!C.muted, video: !!C.video, docked: !!C.dock } : null; },
    // Other parts of Nexa (the remote help window) follow the call through this event.
    changed() { document.dispatchEvent(new CustomEvent('nexa:call', { detail: this.info() })); },
    /**
     * Show the call inside another part of the page, such as a column beside a remote screen, so it
     * covers nothing. null puts it back on its own.
     */
    dock(target) {
      if (!C || !C.el) return false;
      C.dock = target || null;
      if (target) { this.mini(false); C.el.classList.add('docked'); target.append(C.el); }
      else { C.el.classList.remove('docked'); document.body.append(C.el); }
      for (const v of C.el.querySelectorAll('video')) v.play().catch(() => {});
      this.changed();
      return true;
    },
    async start(cid, label, video) {
      if (Nexa.state.onlineCalls) return this.online();
      if (C && C.cid === cid && C.el && C.el.isConnected) { this.mini(false); return; }
      if (C) await this.leave();
      if (this.starting) return;
      this.starting = true;
      let media, ice;
      try { [media, ice] = await Promise.all([getMedia(video), loadIce()]); } finally { this.starting = false; }
      if (!media) return;
      const { stream } = media; video = media.video;
      C = { cid, label, stream, ice, peers: new Map(), guests: new Set(), muted: false, video: !!video, screen: null, offs: [], spk: CM.canPickSpeaker() && devPrefs().spk ? devPrefs().spk : undefined };
      const grid = h('div', { class: 'call-grid' });
      const btn = (ic, title, fn, cls = '') => h('button', { class: 'btn ' + cls, title, 'aria-label': title, onclick: fn }, icon(ic, 18));
      const micB = btn('mic', 'Mute', () => this.toggleMic()), camB = btn('video', 'Camera', () => this.toggleCam()), shareB = h('button', { class: 'btn share-screen', title: 'Share your screen, a window or a tab with everyone in the call', 'aria-label': 'Share screen', 'aria-pressed': 'false', onclick: () => this.toggleScreen() }, icon('screen', 18), C.shareL = h('span', {}, 'Share screen'));
      // phones and some browsers can't share a screen: say so instead of hiding the button
      const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
      if (!canShare) { shareB.classList.add('off'); shareB.title = 'Sharing your screen works from Nexa in a computer browser'; }
      C.el = h('div', { class: 'call' }, h('div', { class: 'row', style: { color: '#fff', padding: '10px 16px' } }, h('b', {}, label), h('span', { class: 'muted small', 'data-count': '' }), h('span', { class: 'grow' }),
        C.minB = h('button', { class: 'btn ghost sm call-min', style: { color: '#fff' }, title: 'Make the call small, in the corner', onclick: () => this.mini(!C.el.classList.contains('mini')) }, 'Minimize')), grid,
        h('div', { class: 'call-bar' }, micB, camB, shareB, btn('settings', 'Microphone, camera and speaker', () => this.devices()),
          BG && BG.supported() ? (C.bgB = h('button', { class: 'btn bg-btn', title: 'Blur your background or put a photo behind you', 'aria-label': 'Background', onclick: () => this.backgrounds() }, icon('image', 18), 'Background')) : null,
          btn('hand', 'Raise hand', () => { C.hand = !C.hand; this.state(); toast(C.hand ? 'Hand raised' : 'Hand lowered'); }),
          window.MediaRecorder && navigator.mediaDevices.getDisplayMedia ? (C.recB = h('button', { class: 'btn', title: Nexa.pro.isPro() ? 'Record this call' : 'Recording calls is part of Pro', 'aria-label': 'Record', onclick: () => this.toggleRecord() }, icon('play', 18), 'Record')) : null,
          (C.notesB = h('button', { class: 'btn', title: 'Take call notes', 'aria-label': 'Call notes', onclick: () => this.toggleNotes() }, icon('edit', 18), 'Notes')),
          (C.chatB = h('button', { class: 'btn chat-btn', title: 'Chat with everyone in this call', 'aria-label': 'Chat', 'aria-expanded': 'false', onclick: () => { this.mini(false); C.chat.toggle(); } }, icon('chat', 18), 'Chat', C.chatN = h('span', { class: 'chat-n', hidden: true }))),
          h('button', { class: 'btn invite', title: 'Email an invite to this call', 'aria-label': 'Invite', onclick: () => this.invite(cid) }, icon('share', 18), 'Invite'), h('button', { class: 'btn leave', title: 'End the call for you', 'aria-label': 'End call', onclick: () => this.leave() }, icon('hangup', 18), 'End call')));
      C.el.querySelector('.row').insertBefore(C.clockEl = h('span', { class: 'muted small', style: { marginLeft: '8px' } }), C.el.querySelector('.row .grow'));
      C.el.querySelector('.row').insertBefore(C.recEl = h('span', { class: 'pill', hidden: true, style: { marginLeft: '8px', background: '#e5484d', color: '#fff' } }), C.el.querySelector('.row .grow'));
      C.notesBar = h('div', { class: 'notes-bar', hidden: true, role: 'status' });
      C.el.insertBefore(C.notesBar, grid);
      // chat inside the call, for everyone in it, guests too (shared/callchat.js)
      C.chat = CC.mount(document, {
        me: () => Nexa.state.user && Nexa.state.user.id,
        send: (text) => {
          if (!C || !C.live) { toast('Reconnecting to the call. Send it again in a moment.', 'bad'); return false; }
          Nexa.rt.send({ t: 'call.chat', channel_id: C.cid, text }); return true;
        },
        onUnread: (n) => { if (!C || !C.chatN) return; C.chatN.hidden = !n; C.chatN.textContent = n > 99 ? '99+' : String(n); C.chatB.setAttribute('aria-label', n ? `Chat, ${n} new` : 'Chat'); },
        onOpen: (open) => { if (C && C.chatB) { C.chatB.classList.toggle('on', open); C.chatB.setAttribute('aria-expanded', String(open)); } },
      });
      C.el.append(C.chat.el);
      Object.assign(C, { grid, micB, camB, shareB });
      document.body.append(C.el);
      this.tile('me', 'You', stream, true);
      if (!video) camB.classList.add('off');
      C.offs.push(
        Nexa.rt.on('call.joined', (m) => {
          if (!C || m.channel_id !== cid) return;
          C.live = true; C.max = m.max || C.max; this.count(m.participants);
          if (S && S.id === cid) drawCallBadge(m.participants);
          this.clock(m.endsAt); this.recBadge(m.recording || []);
          C.notesAllowed = !!m.notes_allowed; this.notesState(m.notes || null);
          C.chat.add(m.chat || []);
          // anyone we still hold who left while we were offline is gone
          for (const pid of [...C.peers.keys()]) if (!m.peers.includes(pid)) this.drop(pid);
          // (re)connect to everyone in the call: after a dropped connection both sides start fresh
          for (const p of m.peers) this.reset(p, (m.participants.find((x) => x.id === p) || {}).name);
        }),
        Nexa.rt.on('call.peer', (m) => { if (!C || m.channel_id !== cid) return; this.count(m.participants); this.reset(m.user_id, m.name); }),
        Nexa.rt.on('call.left', (m) => { if (!C || m.channel_id !== cid) return; this.count(m.participants); this.drop(m.user_id); }),
        Nexa.rt.on('call.full', (m) => { if (C && m.channel_id === cid) { toast(`This call is full (${m.max || 8} people).${m.pro === false ? ' Pro calls hold up to 16.' : ''}`, 'bad'); this.leave(); } }),
        Nexa.rt.on('call.ending', (m) => { if (C && m.channel_id === cid) { this.clock(m.endsAt); toast('This call ends in 5 minutes. Calls on Pro have no time limit.'); } }),
        Nexa.rt.on('call.timeup', (m) => { if (C && m.channel_id === cid) { toast(`This call reached the ${m.minutes}-minute limit on Basic, so it ended. You can start a new call.`, 'bad'); this.leave(); } }),
        Nexa.rt.on('call.recording', (m) => { if (C && m.channel_id === cid) this.recBadge(m.recording || []); }),
        Nexa.rt.on('call.notes', (m) => { if (C && m.channel_id === cid) this.notesState(m.notes || null); }),
        Nexa.rt.on('call.error', (m) => { if (C && m.channel_id === cid) { toast(m.error, 'bad'); if (C.rec) this.stopRecord(true); } }),
        Nexa.rt.on('call.signal', (m) => { if (C && m.channel_id === cid) this.signal(m); }),
        Nexa.rt.on('call.chat', (m) => { if (C && m.channel_id === cid && m.message) C.chat.add(m.message); }),
        Nexa.rt.on('call.state', (m) => { if (!C || m.channel_id !== cid) return; const t = C.grid.querySelector(`[data-peer="${m.user_id}"] .name`); if (t) t.textContent = `${t.dataset.n}${m.muted ? ' 🔇' : ''}${m.hand ? ' ✋' : ''}`; }),
        Nexa.rt.on('disconnected', () => { if (!C) return; C.live = false; const c = C.el.querySelector('[data-count]'); if (c) c.textContent = ' · reconnecting…'; }),
        Nexa.rt.on('connected', () => { if (C) { Nexa.rt.send({ t: 'call.join', channel_id: cid }); this.state(); } }),
      );
      for (const t of stream.getTracks()) this.watchTrack(t);
      if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
        const onDev = () => this.devicesChanged();
        navigator.mediaDevices.addEventListener('devicechange', onDev);
        C.offs.push(() => navigator.mediaDevices.removeEventListener('devicechange', onDev));
      }
      Nexa.rt.send({ t: 'call.join', channel_id: cid });
      if (C.ac && C.ac.state === 'suspended') C.ac.resume().catch(() => {});
      this.changed();
      // the background you picked last time comes back on its own, once the call has started
      if (BG && BG.saved() !== 'none') this.setBackground(BG.saved(), true);
    },
    /** Make the call small in the corner (true) or fill the window again (false). Every button stays in both. */
    mini(on) {
      if (!C || !C.el) return;
      C.el.classList.toggle('mini', !!on);
      if (C.minB) { C.minB.textContent = on ? 'Maximize' : 'Minimize'; C.minB.title = on ? 'Make the call fill the window' : 'Make the call small, in the corner'; }
    },
    /** The camera underneath the track the call sends (the same track when no background is on). */
    rawOf(t) { return C && C.fx && t && C.fx.track === t ? C.fx.raw : t; },
    /**
     * Blur the room behind you, put a photo there, or turn it off ('none'). Kept on this device for your next
     * call. With the camera off, it is used when the camera turns on.
     */
    async setBackground(id, quiet) {
      if (!BG) return false;
      BG.save(id);
      if (!C) return true;
      const c = C, cur = c.stream.getVideoTracks()[0];
      if (!cur) return true;
      const raw = this.rawOf(cur);
      let fx = null;
      try { fx = await BG.wrap(raw, id); } catch (err) { console.warn('call background', err); }
      if (C !== c || c.stream.getVideoTracks()[0] !== cur) { if (fx && fx.track !== raw) fx.stop(); return false; }
      if (!fx) fx = { track: raw, raw, choice: 'none', stop() {} };
      if (fx.choice !== id && !quiet) toast('Backgrounds don\'t work in this browser, so your camera shows as it is.', 'bad');
      const prev = c.fx;
      if (fx.track !== cur) {
        c.stream.removeTrack(cur);
        c.stream.addTrack(fx.track);
        // while you share your screen, the others keep seeing the screen; the new picture comes back after
        if (!c.screen) for (const p of c.peers.values()) {
          const snd = p.pc.getSenders().find((x) => x.track === cur);
          (snd ? snd.replaceTrack(fx.track) : CM.attachTrack(p.pc, fx.track, c.stream)).catch((err) => console.warn('call background', err));
        }
      }
      c.fx = fx.track === raw ? null : fx;
      if (prev && prev !== fx) prev.stop(); // stops the old picture only; the camera keeps running
      if (!c.screen) this.tile('me', 'You', c.stream, true);
      return fx.choice === id || id === 'none';
    },
    /** Pick a background: none, blur, or one of a few photos. The change shows at once. */
    backgrounds() {
      if (!BG) return;
      const body = h('div', { class: 'bg-pick', role: 'radiogroup', 'aria-label': 'Background' });
      const draw = () => {
        const cur = BG.saved();
        clear(body).append(...BG.CHOICES.map((ch) => h('button', {
          type: 'button', class: 'bg-choice' + (ch.id === cur ? ' on' : ''), role: 'radio', 'aria-checked': String(ch.id === cur), 'data-bg': ch.id,
          onclick: async () => {
            BG.save(ch.id); draw();
            if (C && !C.stream.getVideoTracks().length) toast('Your camera is off. The background shows when you turn it on.');
            const ok = await this.setBackground(ch.id);
            if (!ok && ch.id !== 'none') { BG.save('none'); draw(); }
          },
        }, h('span', { class: 'bg-thumb', style: ch.image ? { backgroundImage: `url("${ch.image}")` } : null }, ch.id === 'none' ? icon('close', 22) : ch.id === 'blur' ? icon('sparkle', 22) : null), h('span', {}, ch.label))));
      };
      draw();
      return modal({ title: 'Background', body: h('div', {}, body, h('p', { class: 'muted small', style: { margin: '10px 0 0' } }, 'Only the people in the call see it. Nexa finds you in the picture on this computer, so your video never goes anywhere else.')), actions: [{ label: 'Done', kind: 'primary' }] });
    },
    // A headset unplugged in the middle of a call: carry on with the computer's own microphone or camera.
    watchTrack(t) {
      if (!t || t._watched) return;
      t._watched = true;
      t.addEventListener('ended', () => {
        if (!C || !(C.stream.getTracks().includes(t) || (C.fx && C.fx.raw === t && C.stream.getTracks().includes(C.fx.track)))) return;
        if (t.kind === 'audio') this.switchMic(null, true).then((ok) => ok && toast('Your microphone went away, so the call moved to your default one.'));
        else this.switchCam(null, true).then((ok) => ok && toast('Your camera went away, so the call moved to your default one.'));
      });
    },
    async devicesChanged() {
      if (!C) return;
      // the device you picked came back (a headset plugged in again): use it
      const d = devPrefs(), md = navigator.mediaDevices;
      const [mics, cams] = await Promise.all([CM.microphones(md), CM.cameras(md)]);
      const mic = C.stream.getAudioTracks()[0], cam = this.rawOf(C.stream.getVideoTracks()[0]);
      if (d.mic && deviceOf(mic) !== d.mic && mics.some((x) => x.id === d.mic)) this.switchMic(d.mic, true);
      if (d.cam && cam && deviceOf(cam) !== d.cam && cams.some((x) => x.id === d.cam)) this.switchCam(d.cam, true);
      if (C && C.devBox) C.devBox();
    },
    /** Use another microphone in the call you are in. null means the default one. */
    async switchMic(id, quiet) {
      if (!C) return false;
      const c = C, old = c.stream.getAudioTracks()[0];
      const r = await CM.getTrack(navigator.mediaDevices, 'audio', CM.audioConstraints(id));
      if (!r.track) { if (!quiet) toast(deviceFail('Microphone', r.kind), 'bad'); return false; }
      if (C !== c) { r.track.stop(); return false; }
      const t = r.track;
      t.enabled = !c.muted;
      if (old) c.stream.removeTrack(old);
      c.stream.addTrack(t);
      for (const p of c.peers.values()) {
        const snd = old && p.pc.getSenders().find((x) => x.track === old);
        (snd ? snd.replaceTrack(t) : CM.attachTrack(p.pc, t, c.stream)).catch((err) => console.warn('call mic', err));
      }
      if (old) old.stop();
      this.watchTrack(t);
      const me = c.grid.querySelector('[data-peer="me"]');
      if (me) { me._meter = null; this.speaking(me, new MediaStream([t])); }
      if (c.recMix) c.recMix(c.stream);
      if (c.sr) { const sr = c.sr; c.sr = null; try { sr.stop(); } catch { /* stopped */ } this.captions(); }
      return true;
    },
    /** Use another camera in the call you are in. null means the default one. */
    async switchCam(id, quiet) {
      if (!C) return false;
      const c = C, old = c.stream.getVideoTracks()[0];
      if (!old) return false; // the camera is off: the one you picked turns on when you press Camera
      const r = await CM.getTrack(navigator.mediaDevices, 'video', CM.videoConstraints(id));
      if (!r.track) { if (!quiet) toast(deviceFail('Camera', r.kind), 'bad'); return false; }
      if (C !== c) { r.track.stop(); return false; }
      const t = r.track;
      t.enabled = c.video;
      const prevFx = c.fx; c.fx = null; // a background on the old camera: the new camera gets it again below
      c.stream.removeTrack(old);
      c.stream.addTrack(t);
      // while you share your screen, the others keep seeing the screen; the new camera comes back after
      if (!c.screen) for (const p of c.peers.values()) {
        const snd = p.pc.getSenders().find((x) => x.track === old);
        (snd ? snd.replaceTrack(t) : CM.attachTrack(p.pc, t, c.stream)).catch((err) => console.warn('call camera', err));
      }
      old.stop();
      if (prevFx) { prevFx.stop(); prevFx.raw.stop(); }
      this.watchTrack(t);
      if (!c.screen) this.tile('me', 'You', c.stream, true);
      if (BG && BG.saved() !== 'none') this.setBackground(BG.saved(), true);
      return true;
    },
    /** Play everyone else's sound through another speaker, where the browser allows it. */
    async setSpeaker(id) {
      if (!C || !CM.canPickSpeaker()) return;
      C.spk = id || '';
      for (const v of C.grid.querySelectorAll('.tile video')) if (!v.muted) await v.setSinkId(C.spk).catch(() => toast('Nexa could not use that speaker.', 'bad'));
    },
    /**
     * Pick the microphone, camera and speaker. In a call the change happens at once and is kept for
     * next time; before a call you see your camera and a sound meter, and the pick is used when you join.
     */
    async devices() {
      const md = navigator.mediaDevices;
      if (!window.isSecureContext || !md || !md.enumerateDevices) return toast('Calls only work on a secure https address. Open Nexa from its https link and try again.', 'bad');
      const inCall = () => !!(C && C.el && C.el.isConnected);
      const body = h('div', { class: 'dev-pick' });
      let prev = null, meterOff = null, closed = false;
      const stopPrev = () => { if (meterOff) meterOff(); meterOff = null; if (prev) prev.getTracks().forEach((t) => t.stop()); prev = null; };
      const video = h('video', { class: 'dev-video', autoplay: true, playsinline: true, muted: true });
      const level = h('span', { class: 'dev-level' }, h('i'));
      // before a call: show your camera and how loud your microphone is, so you can tell it works
      const preview = async () => {
        stopPrev();
        if (inCall() || closed) return;
        const d = devPrefs();
        let s = null;
        try { s = await md.getUserMedia({ audio: CM.audioConstraints(d.mic), video: CM.videoConstraints(d.cam) }); } catch {
          try { s = await md.getUserMedia({ audio: CM.audioConstraints(d.mic) }); } catch { s = null; }
        }
        if (closed || inCall()) { if (s) s.getTracks().forEach((t) => t.stop()); return; }
        prev = s;
        video.srcObject = s && s.getVideoTracks().length ? s : null;
        video.hidden = !video.srcObject;
        if (s && s.getAudioTracks().length && window.AudioContext) {
          try {
            const ac = new AudioContext(), an = ac.createAnalyser(); an.fftSize = 256; ac.createMediaStreamSource(s).connect(an);
            const buf = new Uint8Array(an.frequencyBinCount); let on = true;
            const tick = () => { if (!on) return; an.getByteFrequencyData(buf); level.firstChild.style.width = Math.min(100, (buf.reduce((a, b) => a + b, 0) / buf.length) * 2.5) + '%'; requestAnimationFrame(tick); };
            tick(); meterOff = () => { on = false; ac.close().catch(() => {}); };
          } catch { /* the meter is optional */ }
        }
      };
      const pick = (label, list, cur, onPick) => {
        const sel = h('select', { 'aria-label': label, onchange: () => onPick(sel.value) },
          list.length ? list.map((x) => h('option', { value: x.id, selected: x.id === cur }, x.label)) : h('option', { value: '' }, 'None found'));
        if (!list.length) sel.disabled = true;
        return h('label', { class: 'field' }, h('span', {}, label), sel);
      };
      const fill = async () => {
        if (closed) return;
        const [mics, cams, spks] = await Promise.all([CM.microphones(md), CM.cameras(md), CM.canPickSpeaker() ? CM.speakers(md) : []]);
        if (closed) return;
        const d = devPrefs(), live = inCall();
        const curMic = (live && deviceOf(C.stream.getAudioTracks()[0])) || d.mic || (mics[0] && mics[0].id);
        const curCam = (live && deviceOf(this.rawOf(C.stream.getVideoTracks()[0]))) || d.cam || (cams[0] && cams[0].id);
        clear(body).append(
          live ? null : video, live ? null : h('div', { class: 'dev-meter' }, h('span', { class: 'muted small' }, 'Microphone level'), level),
          pick('Microphone', mics, curMic, async (id) => { saveDev('mic', id); if (inCall()) { if (await this.switchMic(id)) toast('Microphone changed'); } else preview(); }),
          pick('Camera', cams, curCam, async (id) => {
            saveDev('cam', id);
            if (!inCall()) return preview();
            if (!C.stream.getVideoTracks().length) return toast('Your camera is off. Press Camera to turn it on with this one.');
            if (await this.switchCam(id)) toast('Camera changed');
          }),
          CM.canPickSpeaker() ? pick('Speaker', spks, d.spk || (spks[0] && spks[0].id), (id) => { saveDev('spk', id); if (inCall()) this.setSpeaker(id); }) : null,
          !mics.some((x) => x.label && !/^Microphone \d+$/.test(x.label)) ? h('p', { class: 'muted small', style: { margin: 0 } }, 'Names show once your browser has allowed the microphone and camera.') : null,
          h('p', { class: 'muted small', style: { margin: 0 } }, live ? 'Changes happen right away and are kept for your next call.' : 'Your next call uses these.'));
      };
      const m = modal({ title: 'Microphone, camera and speaker', body, actions: [{ label: 'Done', kind: 'primary' }],
        onClose: () => { closed = true; stopPrev(); if (C && C.devBox === fill) C.devBox = null; md.removeEventListener && md.removeEventListener('devicechange', fill); } });
      if (C) C.devBox = fill;
      if (md.addEventListener) md.addEventListener('devicechange', fill);
      await preview();
      await fill(); // after the preview, so the browser has allowed the devices and their names show
      return m;
    },
    // Free calls have a time limit: show what is left
    clock(endsAt) {
      if (!C) return;
      clearInterval(C.clockT);
      if (!endsAt) { C.clockEl.textContent = ''; return; }
      const tick = () => {
        const left = Math.max(0, endsAt - Date.now()), m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
        C.clockEl.textContent = ` · ${m}:${String(s).padStart(2, '0')} left`;
      };
      tick(); C.clockT = setInterval(tick, 1000);
    },
    recBadge(names) {
      if (!C || !C.recEl) return;
      C.recEl.hidden = !names.length;
      C.recEl.textContent = names.length ? `● Recording (${names.join(', ')})` : '';
    },
    // Pro: record what you see of the call (the tab or window you pick) with everyone's sound, then save it to Vault.
    async toggleRecord() {
      if (!C) return;
      if (C.rec) return this.stopRecord();
      if (!Nexa.pro.isPro()) return toast('Recording calls is part of Nexa Pro.', 'bad');
      let disp;
      try { disp = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false, preferCurrentTab: true }); } catch { return; }
      if (!C) { disp.getTracks().forEach((t) => t.stop()); return; }
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const dest = ac.createMediaStreamDestination();
      const mixed = new Set();
      const mix = (s) => {
        if (!s) return;
        for (const t of s.getAudioTracks()) {
          if (mixed.has(t.id)) continue;
          mixed.add(t.id);
          try { ac.createMediaStreamSource(new MediaStream([t])).connect(dest); } catch { /* a track without sound */ }
        }
      };
      mix(C.stream);
      for (const p of C.peers.values()) mix(p.remote);
      C.recMix = mix;
      const out = new MediaStream([...disp.getVideoTracks(), ...dest.stream.getAudioTracks()]);
      const type = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const rec = new MediaRecorder(out, type ? { mimeType: type } : undefined);
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const cid = C.cid;
      rec.onstop = async () => {
        disp.getTracks().forEach((t) => t.stop()); ac.close().catch(() => {});
        if (rec.discard || !chunks.length) return;
        const blob = new Blob(chunks, { type: 'video/webm' });
        toast('Saving the recording to Vault…');
        try {
          const r = await api(`/api/calls/${cid}/recording`, { method: 'POST', raw: blob, headers: { 'content-type': 'video/webm' } });
          toast(`Recording saved to Vault as "${r.file.title}"`);
        } catch (e) { fail(e); }
      };
      disp.getVideoTracks()[0].addEventListener('ended', () => this.stopRecord());
      rec.start(1000);
      C.rec = rec;
      C.recB.classList.add('on'); C.recB.lastChild.textContent = 'Stop';
      Nexa.rt.send({ t: 'call.recording', channel_id: cid, on: true });
      toast('Recording. Everyone in the call sees that you are recording.');
    },
    stopRecord(discard) {
      if (!C || !C.rec) return;
      const rec = C.rec; C.rec = null; C.recMix = null;
      rec.discard = !!discard;
      if (rec.state !== 'inactive') rec.stop();
      C.recB.classList.remove('on'); C.recB.lastChild.textContent = 'Record';
      Nexa.rt.send({ t: 'call.recording', channel_id: C.cid, on: false });
    },
    // ---------- call notes (server/callnotes.js) ----------
    // While notes are on, everyone sees it, and each person's own browser turns what they say into text.
    async toggleNotes() {
      if (!C) return;
      if (C.notes) { Nexa.rt.send({ t: 'call.notes', channel_id: C.cid, on: false }); return; }
      if (!C.notesAllowed) return toast('Call notes are turned off for your role or this workspace. An owner can change that in the admin console.', 'bad');
      if (!(await confirmBox('Turn on call notes?', 'Everyone in the call sees that notes are on. Each person\'s browser turns what they say into text while they are not muted (Chrome and Edge do this with their maker\'s speech service; Firefox can\'t). The text and this channel\'s chat are kept for people in this channel. You, or your Claude, can turn them into a notes document.', 'Turn on notes'))) return;
      if (C) Nexa.rt.send({ t: 'call.notes', channel_id: C.cid, on: true });
    },
    notesState(n) {
      if (!C) return;
      const was = C.notes;
      C.notes = n;
      C.notesB.classList.toggle('on', !!n);
      C.notesB.lastChild.textContent = n ? 'Stop notes' : 'Notes';
      clear(C.notesBar).hidden = !n;
      if (n) {
        C.notesBar.append(h('b', {}, '✎ Notes are on'), h('span', {}, `${n.by} turned them on. What people say is written down for this channel.`),
          SR ? null : h('span', {}, 'Your browser can\'t turn speech into text, so your words aren\'t in the notes.'));
      } else if (was) toast('Notes are off. Find them under Call notes in your account menu, where you can save them as a document.');
      this.captions();
    },
    // Runs the browser's speech-to-text only while notes are on and the microphone is on.
    captions() {
      const want = !!(C && C.notes && !C.muted && SR);
      if (want && !C.sr) {
        const sr = new SR();
        sr.continuous = true; sr.interimResults = false; sr.lang = navigator.language || 'en-US';
        sr.onresult = (e) => {
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const r = e.results[i];
            if (r.isFinal && C && C.notes && !C.muted && r[0].transcript.trim()) Nexa.rt.send({ t: 'call.caption', channel_id: C.cid, text: r[0].transcript.trim() });
          }
        };
        sr.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { sr.blocked = true; toast('Your browser did not allow speech-to-text, so your words aren\'t in the notes.', 'bad'); } };
        sr.onend = () => { if (C && C.sr === sr) { C.sr = null; if (!sr.blocked) setTimeout(() => this.captions(), 400); } };
        C.sr = sr;
        try { sr.start(); } catch { C.sr = null; }
      } else if (!want && C && C.sr) { const sr = C.sr; C.sr = null; try { sr.stop(); } catch { /* stopped */ } }
    },
    count(list) {
      const c = C && C.el.querySelector('[data-count]'); if (c) c.textContent = ` · ${list.length} in call`;
      if (C) for (const x of list) if (x.guest && !C.guests.has(x.id)) { C.guests.add(x.id); this.guestTile(x.id); }
    },
    // Share in a call: a new Relay email with a Cadence invite for the call and its join link. The person adds
    // who it goes to and sends it. Copying the link stays on the invite in the email. Without Relay, it's the link box.
    async invite(cid) {
      if (Nexa.state.onlineCalls) return this.online();
      if (!Nexa.apps.relay || (Nexa.state.appsOff || []).includes('relay')) return this.linkBox(cid);
      let r;
      try { r = await api.post('/api/mail/call-invite', { channel_id: cid }); } catch (err) { return fail(err); }
      let tz = null; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { /* no zone */ }
      Nexa.apps.relay.compose({ subject: r.title, body_html: this.shareBody(r), invite: { ...r, tz } });
    },
    // what the email says; the person can change it before sending
    shareBody(r) {
      const url = escapeHtml(r.url);
      return `<p>You're invited to a video call${r.now ? ', starting now' : ''}.</p>`
        + `<p><a href="${url}">Join the video call</a><br>${url}</p>`
        + '<p>It opens in the browser. No account or app needed.</p>';
    },
    // A link for someone without an account: it opens this one call and nothing else in the workspace.
    async linkBox(cid) {
      if (Nexa.state.onlineCalls) return this.online();
      let r;
      try { r = await api.post(`/api/channels/${encodeURIComponent(cid)}/call-link`, {}); } catch (err) { return fail(err); }
      const url = location.origin + r.path;
      const share = () => navigator.share({ title: 'Video call', text: 'Tap to join my video call:', url }).catch(() => {});
      if (navigator.share && matchMedia('(pointer: coarse)').matches) return share();
      const input = h('input', { class: 'input', readonly: true, value: url, onfocus: (e) => e.target.select() });
      modal({
        title: 'Invite someone to this call',
        body: [h('p', { style: { marginTop: 0 } }, 'Text or email this link. They tap it, type their name and join. No account or app needed.'),
          input,
          h('p', { class: 'muted small' }, 'The link only opens this call. They can\'t see your files or chat. It stops working when the call ends or after 12 hours, and you can remove them from the call.')],
        actions: [navigator.share ? { label: 'Share…', keepOpen: true, onClick: share } : null,
          { label: 'Copy link', kind: 'primary', onClick: () => Nexa.copyText(url) }].filter(Boolean),
      });
    },
    // The desktop app runs on this computer only, so nobody else can reach its calls.
    // Its call buttons open the free online version in its own window instead.
    // With { mail: true } it opens the online workspace's Relay instead, for mail to and from outside addresses.
    online(opts = {}) {
      const mail = !!opts.mail;
      const base = Nexa.state.onlineCalls, host = new URL(base).host;
      const KEY = 'nexa.onlineWorkspace';
      let saved = ''; try { saved = localStorage.getItem(KEY) || ''; } catch { /* private window */ }
      const nameOf = (v) => {
        v = String(v || '').trim().toLowerCase();
        const m = v.match(/\/w\/([^/?#\s]+)/); if (m) v = m[1];
        return /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(v) && !v.includes('--') ? v : null;
      };
      const go = (url) => { h('a', { href: url, target: 'nexa-online', rel: 'noopener noreferrer' }).click(); };
      const closeBox = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      const ws = h('input', { class: 'input', value: saved, placeholder: 'your-workspace', autocapitalize: 'none', autocomplete: 'off', spellcheck: false, 'aria-label': 'Online workspace name', style: { flex: '1' } });
      const link = h('input', { class: 'input', placeholder: `https://${host}/w/…/call/…`, autocomplete: 'off', spellcheck: false, 'aria-label': 'Call link', style: { flex: '1' },
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); joinLink(); } } });
      const openWs = () => {
        const n = nameOf(ws.value);
        if (!n) { toast('Type the name of your online workspace, like the part after /w/ in its address.'); ws.focus(); return false; }
        try { localStorage.setItem(KEY, n); } catch { /* not kept */ }
        go(`${base}/w/${encodeURIComponent(n)}${mail ? '/#/relay' : ''}`);
        if (mail) closeBox();
      };
      const joinLink = () => {
        let u; try { u = new URL(link.value.trim()); } catch { u = null; }
        if (!u || u.origin !== base || !/^\/w\/[a-z0-9-]{3,32}\/call\/[A-Za-z0-9_-]{43}$/.test(u.pathname)) { toast(`Paste a call link that starts with https://${host}/w/`); link.focus(); return false; }
        go(u.origin + u.pathname); closeBox();
      };
      if (mail && saved && !opts.ask) { go(`${base}/w/${encodeURIComponent(saved)}/#/relay`); return; }
      const wsField = h('label', { class: 'field' }, h('span', {}, 'Your online workspace'), h('div', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, h('span', { class: 'muted small' }, host + '/w/'), ws));
      const makeOne = h('p', { class: 'muted small' }, h('a', { href: `${base}/cloud/`, target: '_blank', rel: 'noopener noreferrer' }, 'No online workspace yet? Make one free'), '.');
      modal(mail ? {
        title: 'Email people outside this computer',
        body: [h('p', { style: { marginTop: 0 } }, 'This app keeps everything on this computer, so mail here stays between the people in this copy. Mail to and from any email address goes through your free online workspace instead. It opens in a new window, and your files here stay where they are.'),
          wsField, makeOne],
        actions: [{ label: 'Cancel' }, { label: 'Open my online mail', kind: 'primary', submit: true, onClick: openWs }],
      } : {
        title: 'Call people on their own devices',
        body: [h('p', { style: { marginTop: 0 } }, 'This app keeps everything on this computer, so nobody else can reach it. Calls go through your free online workspace instead. It opens in a new window, and your files here stay where they are.'),
          wsField,
          h('p', { class: 'muted small' }, 'In the online workspace, open a conversation and press Video call, or press Call link to text someone a link they can join from their phone without an account.'),
          h('label', { class: 'field' }, h('span', {}, 'Have a call link? Paste it to join'), h('div', { class: 'row', style: { gap: '6px' } }, link, h('button', { class: 'btn', type: 'button', onclick: joinLink }, 'Join'))),
          makeOne],
        actions: [{ label: 'Cancel' }, { label: 'Open for calls', kind: 'primary', submit: true, onClick: openWs }],
      });
      setTimeout(() => (saved ? null : ws.focus()), 50);
    },
    guestTile(pid) {
      const t = C && C.guests.has(pid) && C.grid.querySelector(`[data-peer="${pid}"]`);
      if (!t || t.querySelector('.kick')) return;
      t.append(h('button', { class: 'btn sm kick', type: 'button', title: 'Remove from call', onclick: async () => {
        const name = (C.peers.get(pid) || {}).name || 'this guest';
        if (!(await confirmBox(`Remove ${name}?`, 'They leave the call and their link stops working.', 'Remove', true))) return;
        Nexa.rt.send({ t: 'call.remove', channel_id: C.cid, user_id: pid });
      } }, 'Remove'));
    },
    tile(key, name, stream, mine) {
      let t = C.grid.querySelector(`[data-peer="${key}"]`);
      if (!t) {
        t = h('div', { class: 'tile', 'data-peer': key }, h('video', { autoplay: true, playsinline: true, muted: !!mine }),
          h('span', { class: 'name', 'data-n': name }, name), h('span', { class: 'state', role: 'status' }));
        C.grid.append(t);
        if (C.guests.has(key)) setTimeout(() => this.guestTile(key));
      }
      const v = t.querySelector('video');
      v.muted = !!mine; if (mine) v.style.transform = 'scaleX(-1)';
      if (stream && v.srcObject !== stream) v.srcObject = stream;
      if (!mine && v.setSinkId && C.spk !== undefined && v.sinkId !== C.spk) v.setSinkId(C.spk).catch(() => {});
      if (stream) {
        v.play().catch(() => { if (!mine) this.tapToPlay(t, v); });
        this.speaking(t, stream);
      }
      return t;
    },
    // Phones and some browsers won't start sound until the person taps the page.
    tapToPlay(t, v) {
      if (t.querySelector('.tap')) return;
      const b = h('button', { class: 'btn tap', type: 'button', onclick: () => { v.play().then(() => b.remove(), () => {}); if (C && C.ac) C.ac.resume().catch(() => {}); } }, 'Tap to turn on sound');
      t.append(b);
    },
    status(pid, text, bad) {
      const t = C && C.grid.querySelector(`[data-peer="${pid}"] .state`);
      if (!t) return;
      t.textContent = text || '';
      t.classList.toggle('bad', !!bad);
    },
    speaking(t, stream) {
      if (t._meter === stream || !stream.getAudioTracks().length || !window.AudioContext) return;
      t._meter = stream;
      try {
        C.ac = C.ac || new AudioContext();
        const an = C.ac.createAnalyser(); an.fftSize = 256; C.ac.createMediaStreamSource(stream).connect(an);
        const buf = new Uint8Array(an.frequencyBinCount);
        const tick = () => { if (!C || !t.isConnected || t._meter !== stream) return; an.getByteFrequencyData(buf); t.classList.toggle('speaking', buf.reduce((a, b) => a + b, 0) / buf.length > 18); requestAnimationFrame(tick); };
        tick();
      } catch { /* audio meter is optional */ }
    },
    reset(pid, name) {
      if (!C || pid === Nexa.state.user.id) return;
      const old = C.peers.get(pid);
      if (old) this.drop(pid, true);
      return this.peer(pid, name || (old && old.name));
    },
    peer(pid, name) {
      if (C.peers.has(pid)) return C.peers.get(pid);
      let pc;
      try { pc = new RTCPeerConnection(C.ice); } catch { pc = new RTCPeerConnection(FALLBACK_ICE); }
      const p = { pc, name: name || 'Guest', polite: Nexa.state.user.id > pid, makingOffer: false, ignore: false, queue: Promise.resolve(), restarts: 0, timers: {}, remote: null, sid: CN.newSid(), remoteSid: null };
      C.peers.set(pid, p);
      this.tile(pid, p.name, null, false);
      this.status(pid, 'Connecting…');
      for (const tr of (C.screen || C.stream).getTracks()) pc.addTrack(tr, C.stream);
      if (C.screen) for (const tr of C.stream.getAudioTracks()) pc.addTrack(tr, C.stream);
      if (!C.screen) CM.receiveSlots(pc, C.stream); // listening only or sound only: still hear and see everyone
      const send = (data) => Nexa.rt.send({ t: 'call.signal', channel_id: C.cid, to: pid, data: CN.wrap(p, data) });
      p.send = send;
      pc.onicecandidate = (e) => { if (e.candidate && C && C.peers.get(pid) === p) send({ candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate }); };
      pc.ontrack = (e) => {
        let s = e.streams && e.streams[0];
        if (!s) { s = p.remote || new MediaStream(); s.addTrack(e.track); }
        p.remote = s;
        if (C && C.recMix) C.recMix(s);
        this.tile(pid, p.name, s, false);
      };
      pc.onnegotiationneeded = async () => {
        try { p.makingOffer = true; await setLocal(pc); send({ description: plain(pc.localDescription) }); } catch (err) { console.warn('call offer', err); } finally { p.makingOffer = false; }
      };
      pc.onconnectionstatechange = () => this.watch(pid, p);
      pc.oniceconnectionstatechange = () => this.watch(pid, p);
      // still not connected after a while: tell the person instead of leaving a black tile
      p.timers.first = setTimeout(() => { if (C && C.peers.get(pid) === p && !connected(pc)) this.giveUp(pid, p); }, 25000);
      return p;
    },
    watch(pid, p) {
      if (!C || C.peers.get(pid) !== p) return;
      const { pc } = p;
      const st = pc.connectionState || pc.iceConnectionState;
      if (connected(pc)) {
        clearTimeout(p.timers.dc); clearTimeout(p.timers.retry);
        p.restarts = 0; p.gaveUp = false;
        this.status(pid, '');
        return;
      }
      if (st === 'disconnected' || pc.iceConnectionState === 'disconnected') {
        // often a brief network blip that heals on its own; restart if it doesn't
        this.status(pid, 'Reconnecting…');
        clearTimeout(p.timers.dc);
        p.timers.dc = setTimeout(() => { if (C && C.peers.get(pid) === p && !connected(pc)) this.restart(pid, p); }, 5000);
      } else if (st === 'failed' || pc.iceConnectionState === 'failed') this.restart(pid, p);
    },
    restart(pid, p) {
      if (!C || C.peers.get(pid) !== p) return;
      if (p.restarts >= 3) return this.giveUp(pid, p);
      p.restarts++;
      this.status(pid, 'Reconnecting…');
      try { p.pc.restartIce(); } catch { return this.reset(pid, p.name); }
      clearTimeout(p.timers.retry);
      p.timers.retry = setTimeout(() => { if (C && C.peers.get(pid) === p && !connected(p.pc)) this.restart(pid, p); }, 12000);
    },
    async giveUp(pid, p) {
      if (!C || p.gaveUp || C.peers.get(pid) !== p) return;
      p.gaveUp = true;
      const signaling = !!(Nexa.rt.ws && Nexa.rt.ws.readyState === 1);
      const s = await CN.inspect(p.pc);
      if (!C || C.peers.get(pid) !== p || connected(p.pc)) return;
      const ex = CN.explain(s, { name: p.name, relay: hasRelay(), signaling });
      Nexa.rt.send({ t: 'call.diag', channel_id: C.cid, data: { ...CN.diag(s, ex.code, 'member'), attempt: p.rebuilt ? 2 : 1 } });
      if (!p.rebuilt && signaling) {
        // once: start over with both browsers on fresh connections and fresh relay logins
        this.status(pid, 'Reconnecting…');
        p.send({ restart: true });
        C.ice = await loadIce(true);
        if (!C || C.peers.get(pid) !== p) return;
        { const np = this.reset(pid, p.name); if (np) np.rebuilt = true; }
        return;
      }
      this.status(pid, `Can't connect to ${p.name}. ${ex.text}`, true);
      toast(`Can't connect to ${p.name}. ${ex.text}`, 'bad');
    },
    signal(m) {
      let p = C.peers.get(m.from);
      const { description, candidate } = m.data || {};
      if (!p) {
        if (!description || description.type !== 'offer') return; // a stray message from a call that already ended
        p = this.peer(m.from, m.name);
      }
      // handle one message at a time per person so answers and candidates never overtake each other
      p.queue = p.queue.then(() => this.handleSignal(m.from, p, description, candidate, m.data));
    },
    async handleSignal(pid, p, description, candidate, data) {
      if (!C || C.peers.get(pid) !== p) return;
      const what = CN.classify(p, data);
      if (what === 'stale') return; // meant for a connection one of us already replaced
      if (data && data.restart) { // they are starting over with us: start over too
        if (data.sid) { const np = this.reset(pid, p.name); if (np) np.rebuilt = true; }
        return;
      }
      if (what === 'rebuild') { // they replaced their connection: a connection can't switch partners, so replace ours
        const np = this.reset(pid, p.name);
        if (!np) return;
        np.rebuilt = true;
        np.queue = np.queue.then(() => this.handleSignal(pid, np, description, candidate, data));
        return;
      }
      const { pc } = p;
      try {
        if (description) {
          const collision = description.type === 'offer' && (p.makingOffer || pc.signalingState !== 'stable');
          p.ignore = !p.polite && collision;
          if (p.ignore) return;
          if (collision) await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
          await pc.setRemoteDescription(description);
          if (data && data.sid) p.remoteSid = data.sid;
          if (description.type === 'offer') { await setLocal(pc); p.send({ description: plain(pc.localDescription) }); }
        } else if (candidate) {
          try { await pc.addIceCandidate(candidate); } catch (err) { if (!p.ignore) console.warn('call candidate', err); }
        }
      } catch (err) { console.warn('call signal', err); }
    },
    drop(pid, keepTile) {
      const p = C && C.peers.get(pid);
      if (p) { for (const t of Object.values(p.timers)) clearTimeout(t); p.pc.onicecandidate = p.pc.ontrack = p.pc.onnegotiationneeded = p.pc.onconnectionstatechange = p.pc.oniceconnectionstatechange = null; p.pc.close(); C.peers.delete(pid); }
      const t = C && C.grid.querySelector(`[data-peer="${pid}"]`);
      if (t && !keepTile) { t.remove(); C.guests.delete(pid); }
    },
    state() { if (C) Nexa.rt.send({ t: 'call.state', channel_id: C.cid, muted: C.muted, video: C.video, hand: !!C.hand }); },
    toggleMic() { C.muted = !C.muted; C.stream.getAudioTracks().forEach((t) => { t.enabled = !C.muted; }); clear(C.micB).append(icon(C.muted ? 'micoff' : 'mic', 18)); C.micB.classList.toggle('off', C.muted); this.state(); this.captions(); this.changed(); },
    async toggleCam() {
      const vt = C.stream.getVideoTracks()[0];
      if (vt) { C.video = !C.video; vt.enabled = C.video; this.rawOf(vt).enabled = C.video; C.camB.classList.toggle('off', !C.video); this.state(); this.changed(); return; }
      try {
        let s;
        try { s = await navigator.mediaDevices.getUserMedia({ video: CM.videoConstraints(devPrefs().cam) }); } catch (err) {
          if (!devPrefs().cam || CM.kindOf(err) !== 'missing') throw err;
          s = await navigator.mediaDevices.getUserMedia({ video: CM.CAMERA }); // the camera you picked isn't plugged in
        }
        if (!C) { s.getTracks().forEach((t) => t.stop()); return; }
        const t = s.getVideoTracks()[0]; C.stream.addTrack(t); C.video = true; C.camB.classList.remove('off');
        this.watchTrack(t);
        if (!C.screen) for (const p of C.peers.values()) CM.attachTrack(p.pc, t, C.stream).catch((err) => console.warn('call camera', err));
        this.tile('me', 'You', C.stream, true);
        this.state();
        if (BG && BG.saved() !== 'none') this.setBackground(BG.saved(), true);
      } catch (err) { toast(err && err.name === 'NotAllowedError' ? 'Camera access is blocked. Allow the camera for this site in your browser settings.' : 'Nexa could not turn on your camera.', 'bad'); }
    },
    async toggleScreen() {
      if (C.screen) return this.stopScreen();
      if (!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)) return toast('Sharing your screen works from Nexa in a computer browser. This browser can\'t share one.', 'bad');
      try { C.screen = await navigator.mediaDevices.getDisplayMedia({ video: true }); } catch (err) {
        if (err && err.name === 'NotAllowedError' && /system|permission/i.test(err.message || '')) toast('Your computer blocked screen sharing. Allow your browser to record the screen in your system settings, then try again.', 'bad');
        return; // otherwise the person closed the picker
      }
      const st = C.screen.getVideoTracks()[0];
      for (const p of C.peers.values()) { const s = p.pc.getSenders().find((x) => x.track && x.track.kind === 'video'); if (s) s.replaceTrack(st); else p.pc.addTrack(st, C.stream); }
      st.onended = () => this.stopScreen();
      C.shareB.classList.add('on'); C.shareB.setAttribute('aria-pressed', 'true'); C.shareL.textContent = 'Stop sharing';
      toast('Everyone in the call can see what you share.');
      this.tile('me', 'You (sharing)', new MediaStream([st, ...C.stream.getAudioTracks()]), true).querySelector('video').style.transform = '';
    },
    stopScreen() {
      if (!C || !C.screen) return;
      C.screen.getTracks().forEach((t) => t.stop()); C.screen = null;
      const cam = C.stream.getVideoTracks()[0];
      for (const p of C.peers.values()) { const s = p.pc.getSenders().find((x) => x.track && x.track.kind === 'video'); if (s) s.replaceTrack(cam || null); }
      C.shareB.classList.remove('on'); C.shareB.setAttribute('aria-pressed', 'false'); C.shareL.textContent = 'Share screen';
      this.tile('me', 'You', C.stream, true);
    },
    // Every step runs even when one before it fails, and the call is always cleared at the end, so a
    // half-finished leave never leaves a hidden call behind that stops you from joining again.
    async leave() {
      if (!C) return;
      const c = C;
      const step = (f) => { try { const r = f(); if (r && r.catch) r.catch(() => {}); } catch (err) { console.warn('call leave', err); } };
      step(() => Nexa.rt.send({ t: 'call.leave', channel_id: c.cid }));
      if (c.rec) step(() => this.stopRecord()); // the recording so far is still saved
      if (c.sr) { const sr = c.sr; c.sr = null; step(() => sr.stop()); }
      clearInterval(c.clockT);
      for (const pid of [...c.peers.keys()]) step(() => this.drop(pid));
      step(() => c.stream.getTracks().forEach((t) => t.stop()));
      if (c.fx) { const fx = c.fx; c.fx = null; step(() => fx.stop()); step(() => fx.raw.stop()); } // the camera under a background
      if (c.screen) step(() => c.screen.getTracks().forEach((t) => t.stop()));
      if (c.ac) step(() => c.ac.close());
      for (const f of c.offs) step(f);
      step(() => c.el && c.el.remove());
      if (C === c) C = null;
      if (S) step(() => drawCallBadge(S.inCall));
      step(() => this.changed());
    },
  };

  // ---------- someone is calling you ----------
  // The first person in a direct call rings the others, wherever they are in Nexa. The ring stops when
  // you answer or decline (on any of your devices), when the caller hangs up, or after 30 seconds.
  const RING_MS = 30000;
  let ring = null;
  function ringTone() {
    if (Nexa.state.myStatus === 'busy' || !(window.AudioContext || window.webkitAudioContext)) return () => {};
    let ac;
    try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { return () => {}; }
    const beep = (at, f) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = f; o.connect(g); g.connect(ac.destination);
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.12, at + 0.03); g.gain.setValueAtTime(0.12, at + 0.35); g.gain.linearRampToValueAtTime(0, at + 0.4);
      o.start(at); o.stop(at + 0.42);
    };
    const play = () => { if (ac.state === 'suspended') ac.resume().catch(() => {}); const t = ac.currentTime + 0.05; beep(t, 660); beep(t + 0.45, 880); };
    play();
    const iv = setInterval(play, 3000);
    return () => { clearInterval(iv); ac.close().catch(() => {}); };
  }
  function ringStop(cid) {
    if (!ring || (cid && ring.cid !== cid)) return;
    const r = ring; ring = null;
    clearTimeout(r.timer); r.tone(); r.el.remove();
    if (r.note) try { r.note.close(); } catch { /* closed */ }
  }
  function ringStart(m) {
    const me = Nexa.state.user;
    if (!me || !m.ring || m.user_id === me.id || Nexa.call.current() === m.channel_id || (ring && ring.cid === m.channel_id)) return;
    ringStop();
    const cid = m.channel_id;
    const u = Nexa.userById(m.user_id) || { id: m.user_id, name: m.name || 'Someone' };
    const answer = (video) => { ringStop(cid); Nexa.call.start(cid, u.name, video); };
    const el = h('div', { class: 'ring-card', role: 'alertdialog', 'aria-label': `${u.name} is calling you` },
      avatar(u, 'lg'),
      h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', { class: 'ellipsis' }, u.name),
        h('div', { class: 'muted small' }, Nexa.call.current() ? 'is calling you. Answering leaves the call you are in.' : 'is calling you')),
      h('button', { class: 'btn ring-ok', title: 'Answer with sound', onclick: () => answer(false) }, icon('phone', 16), 'Answer'),
      h('button', { class: 'btn icon', title: 'Answer with video', 'aria-label': 'Answer with video', onclick: () => answer(true) }, icon('video', 16)),
      h('button', { class: 'btn danger', onclick: () => { ringStop(cid); Nexa.rt.send({ t: 'call.decline', channel_id: cid }); } }, 'Decline'));
    document.body.append(el);
    ring = { cid, el, tone: ringTone(), timer: setTimeout(() => { ringStop(cid); toast(`You missed a call from ${u.name}.`); }, RING_MS) };
    // only when you already allowed Nexa's notifications: a call never asks for that permission itself
    if (document.hidden && window.Notification && Notification.permission === 'granted') {
      try { ring.note = new Notification(`${u.name} is calling you`, { body: 'Huddle call in Nexa', tag: 'nexa-call-' + cid }); ring.note.onclick = () => { window.focus(); }; } catch { /* some browsers only notify from a service worker */ }
    }
  }
  Nexa.rt.on('call.peer', ringStart);
  // the caller hung up before you answered
  Nexa.rt.on('call.left', (m) => { if (ring && ring.cid === m.channel_id && !(m.participants || []).length) ringStop(m.channel_id); });
  // you answered or declined on another device
  Nexa.rt.on('call.here', (m) => ringStop(m.channel_id));
  Nexa.rt.on('call.declined', (m) => { if (Nexa.call.current() === m.channel_id) toast(`${m.name || 'They'} can't take the call right now.`); });
  Nexa.call.ringing = () => (ring ? ring.cid : null);

  // ---------- hover over a person to call them ----------
  // A person's picture or name anywhere in Nexa (Huddle, People, Relay, Admin, RMM) carries data-uid. Resting
  // the pointer on it shows a small card with Call, Video and Message. Only on a computer with a mouse:
  // phones have no hover, and they call from the person's conversation.
  const hoverOK = () => !!(window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches);
  const card = { el: null, anchor: null, show: null, hide: null };
  function personFor(id) {
    const users = Nexa.state.users || [];
    return users.find((u) => u.id === id) || users.find((u) => u.email && String(u.email).toLowerCase() === String(id).toLowerCase()) || null;
  }
  function hideCard() {
    clearTimeout(card.show); clearTimeout(card.hide);
    if (card.el) card.el.remove();
    if (card.anchor && card.anchor.dataset.t !== undefined) { card.anchor.title = card.anchor.dataset.t; delete card.anchor.dataset.t; }
    card.el = card.anchor = null;
  }
  function showCard(a, u) {
    if (card.el) card.el.remove();
    const st = Nexa.state.dotsOff ? '' : Nexa.state.presence[u.id];
    const go = (fn) => () => { hideCard(); fn(); };
    card.el = h('div', { class: 'person-card', role: 'dialog', 'aria-label': u.name },
      h('div', { class: 'row', style: { gap: '10px' } }, avatar(u, 'lg'),
        h('div', { style: { minWidth: 0 } }, h('b', { class: 'ellipsis', style: { display: 'block' } }, u.name),
          u.title ? h('div', { class: 'muted small ellipsis' }, u.title) : null,
          Nexa.state.dotsOff ? null : h('div', { class: 'muted small' }, st ? Nexa.STATUS_WORDS[st] : 'Offline'))),
      h('div', { class: 'row', style: { gap: '6px', marginTop: '10px' } },
        h('button', { class: 'btn sm primary', title: `Start a Huddle call with ${u.name}`, onclick: go(() => Nexa.call.to(u.id, false)) }, icon('phone', 14), 'Call'),
        h('button', { class: 'btn sm', title: `Start a video call with ${u.name}`, onclick: go(() => Nexa.call.to(u.id, true)) }, icon('video', 14), 'Video'),
        h('button', { class: 'btn sm', onclick: go(() => Nexa.apps.huddle.dm(u.id)) }, icon('chat', 14), 'Message')));
    card.el.addEventListener('mouseenter', () => clearTimeout(card.hide));
    card.el.addEventListener('mouseleave', () => { card.hide = setTimeout(hideCard, 250); });
    document.body.append(card.el);
    const r = a.getBoundingClientRect(), w = card.el.offsetWidth, ht = card.el.offsetHeight;
    const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    const top = r.bottom + 6 + ht < innerHeight ? r.bottom + 6 : Math.max(8, r.top - ht - 6);
    Object.assign(card.el.style, { left: left + 'px', top: top + 'px' });
  }
  document.addEventListener('mouseover', (e) => {
    const a = e.target && e.target.closest && e.target.closest('[data-uid]');
    if (!a) return;
    if (a === card.anchor) { clearTimeout(card.hide); return; }
    const me = Nexa.state.user, u = personFor(a.dataset.uid);
    if (!me || !u || u.id === me.id || u.status === 'disabled' || u.agent || a.closest('label, .menu, .person-card, .call') || !hoverOK()) return;
    hideCard();
    card.anchor = a;
    if (a.title) { a.dataset.t = a.title; a.removeAttribute('title'); } // the card shows the name, not a tooltip too
    card.show = setTimeout(() => { if (card.anchor === a && a.isConnected) showCard(a, u); }, 450);
  });
  document.addEventListener('mouseout', (e) => {
    if (!card.anchor) return;
    const to = e.relatedTarget;
    if (to && (card.anchor.contains(to) || (card.el && card.el.contains(to)))) return;
    if (e.target !== card.anchor && !card.anchor.contains(e.target)) return;
    clearTimeout(card.show);
    card.hide = setTimeout(hideCard, 250);
  });
  for (const ev of ['scroll', 'mousedown']) document.addEventListener(ev, (e) => { if (card.el && !card.el.contains(e.target)) hideCard(); else if (!card.el && card.anchor && ev === 'mousedown') hideCard(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && card.anchor) hideCard(); });

  // pagehide also fires on phones, where beforeunload often doesn't
  for (const ev of ['beforeunload', 'pagehide']) addEventListener(ev, () => { if (C) Nexa.rt.send({ t: 'call.leave', channel_id: C.cid }); });
})();
