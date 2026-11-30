/* App shell: top bar, launcher, home, search palette, people and admin, profile. */
'use strict';
(function () {
  const { h, $, $$, clear, icon, logo, api, APPS, appById, appIcon, fileIcon, fileRoute, avatar, timeAgo, toast, fail, modal, menu, confirmBox, copyText, applyTheme, fmtDate } = Nexa;

  let deferredInstall = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; $$('[data-install]').forEach((b) => b.classList.remove('hidden')); });
  addEventListener('appinstalled', () => { deferredInstall = null; $$('[data-install]').forEach((b) => b.classList.add('hidden')); toast('Astute Nexa is installed'); });
  async function install() {
    if (deferredInstall) { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; return; }
    modal({ title: 'Install Astute Nexa', body: [
      h('p', { style: { margin: 0 } }, 'Nexa installs as an app from your browser, with its own window and icon.'),
      h('ul', { style: { margin: 0, paddingLeft: '18px', lineHeight: 1.8 } },
        h('li', {}, h('b', {}, 'Chrome or Edge: '), 'click the install icon at the right of the address bar.'),
        h('li', {}, h('b', {}, 'Safari on Mac: '), 'File, then Add to Dock.'),
        h('li', {}, h('b', {}, 'iPhone or iPad: '), 'tap Share, then Add to Home Screen.'),
        h('li', {}, h('b', {}, 'Android: '), 'tap the menu, then Install app.')),
    ], actions: [{ label: 'Got it', kind: 'primary' }] });
  }
  Nexa.install = install;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;

  // ---------- shell ----------
  let unread = { mail: 0, chat: 0 };
  function shell(appId) {
    const root = document.getElementById('app');
    let sh = $('.shell', root);
    if (!sh) {
      clear(root);
      const u = Nexa.state.user;
      sh = h('div', { class: 'shell' },
        h('header', { class: 'topbar' },
          h('button', { class: 'btn ghost icon', 'aria-label': 'All apps', onclick: toggleWaffle }, icon('apps', 20)),
          h('a', { class: 'brand', href: '#/home' }, Nexa.pro.brandLogo(28), h('span', {}, 'Nexa'), h('span', { class: 'app-name', 'data-appname': '' })),
          h('button', { class: 'search-trigger', onclick: () => palette() }, icon('search', 16), h('span', {}, 'Search files, messages and people'), h('span', { class: 'kbd' }, navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K')),
          h('button', { class: 'btn ghost sm hidden', 'data-install': '', onclick: install }, icon('install', 16), 'Install app'),
          h('a', { class: 'btn ghost icon', href: '#/huddle', title: 'Huddle', style: { position: 'relative' } }, icon('huddle'), h('span', { class: 'badge hidden', 'data-badge': 'chat', style: { position: 'absolute', top: '-2px', right: '-4px' } })),
          h('a', { class: 'btn ghost icon', href: '#/relay', title: 'Relay', style: { position: 'relative' } }, icon('relay'), h('span', { class: 'badge hidden', 'data-badge': 'mail', style: { position: 'absolute', top: '-2px', right: '-4px' } })),
          h('button', { class: 'btn ghost', style: { padding: '0 4px' }, 'aria-label': 'Account', onclick: (e) => accountMenu(e.currentTarget) }, avatar(u))),
        h('main', { class: 'main' }, h('div', { class: 'view', id: 'view' })));
      root.append(sh);
      if (deferredInstall) $('[data-install]').classList.remove('hidden');
      refreshBadges();
    }
    const a = appById(appId);
    $('[data-appname]').textContent = a ? '· ' + a.name : '';
    document.title = (a ? a.name + ' · ' : '') + 'Astute Nexa';
    const view = clear($('#view'));
    view.className = 'view';
    return view;
  }
  async function refreshBadges() {
    try {
      const [m, c] = await Promise.all([api.get('/api/mail?folder=inbox'), api.get('/api/channels')]);
      unread.mail = m.unread; unread.chat = c.channels.reduce((s, x) => s + (x.unread || 0), 0);
      Nexa.state.online = new Set(c.online);
    } catch { return; }
    for (const [k, v] of Object.entries(unread)) { const b = $(`[data-badge=${k}]`); if (b) { b.textContent = v > 99 ? '99+' : v; b.classList.toggle('hidden', !v); } }
  }
  Nexa.refreshBadges = Nexa.debounce(refreshBadges, 400);
  Nexa.rt.on('message.new', (m) => { if (m.message.user_id !== Nexa.state.user.id) Nexa.refreshBadges(); });
  Nexa.rt.on('mail.new', (m) => { Nexa.refreshBadges(); if (!location.hash.startsWith('#/relay')) toast(`New mail from ${m.from}: ${m.subject}`); });
  Nexa.rt.on('event.invite', (m) => toast(`${m.from} invited you to “${m.title}”`));
  Nexa.rt.on('event.rsvp', (m) => toast(`${m.from} ${m.response} “${m.title}”`));

  function toggleWaffle() {
    const ex = $('.waffle'); if (ex) return ex.remove();
    const w = h('nav', { class: 'waffle' }, APPS.map((a) => h('a', { href: a.route, onclick: () => w.remove() }, appIcon(a.id), a.name)),
      h('a', { href: '#/people', onclick: () => w.remove() }, h('span', { class: 'app-ico', style: { background: '#64748B' } }, icon('people')), 'People'),
      ['owner', 'admin'].includes(Nexa.state.user.role) ? h('a', { href: '#/admin', onclick: () => w.remove() }, h('span', { class: 'app-ico', style: { background: '#334155' } }, icon('shield')), 'Admin') : null,
      h('a', { href: '#/home', onclick: () => w.remove() }, h('span', { class: 'app-ico', style: { background: 'var(--grad)' } }, icon('home')), 'Home'));
    document.body.append(w);
    const off = (e) => { if (!w.contains(e.target) && !e.target.closest('[aria-label="All apps"]')) { w.remove(); document.removeEventListener('mousedown', off); } };
    setTimeout(() => document.addEventListener('mousedown', off), 0);
  }
  function accountMenu(anchor) {
    const u = Nexa.state.user;
    menu(anchor, [
      { label: `${u.name} · ${u.role}`, header: true },
      { label: 'Profile and password', icon: 'settings', onClick: profile },
      { label: 'People', icon: 'people', onClick: () => Nexa.router.go('#/people') },
      ['owner', 'admin'].includes(u.role) && { label: 'Admin console', icon: 'shield', onClick: () => Nexa.router.go('#/admin') },
      u.role !== 'guest' && { label: 'Connect an AI assistant', icon: 'sparkle', onClick: () => Nexa.router.go('#/claude') },
      { label: 'Call notes', icon: 'edit', onClick: () => Nexa.router.go('#/claude?notes') },
      '-',
      { label: 'Light theme', icon: 'sun', onClick: () => applyTheme('light') },
      { label: 'Dark theme', icon: 'moon', onClick: () => applyTheme('dark') },
      { label: 'Match my device', icon: 'settings', onClick: () => applyTheme('system') },
      !standalone() && { label: 'Install as an app', icon: 'install', onClick: install },
      '-',
      { label: 'Sign out', icon: 'logout', onClick: async () => { await api.post('/api/logout'); Nexa.rt.close(); Nexa.state.user = null; location.hash = ''; location.reload(); } },
    ]);
  }
  function profile() {
    const u = Nexa.state.user;
    const name = h('input', { class: 'input', value: u.name });
    const title = h('input', { class: 'input', value: u.title || '', placeholder: 'e.g. Operations lead' });
    const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
    const nw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'Leave empty to keep it' });
    // a photo is optional: without one, people see your initials
    const face = h('span', {}, avatar(u, 'lg'));
    const setPhoto = (user) => { Nexa.state.user = user; const x = Nexa.state.users.find((p) => p.id === user.id); if (x) x.photo_v = user.photo_v; clear(face).append(avatar(user, 'lg')); removeBtn.hidden = !user.photo_v; };
    const removeBtn = h('button', { class: 'btn sm', type: 'button', hidden: !u.photo_v, onclick: async () => {
      try { setPhoto((await api.del('/api/me/photo')).user); toast('Photo removed'); } catch (e) { fail(e); }
    } }, 'Remove photo');
    const { close } = modal({ title: 'Your profile', body: [
      h('div', { class: 'row' }, face, h('div', { class: 'grow' }, h('b', {}, u.email), h('div', { class: 'muted small' }, 'Role: ' + u.role)),
        h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          try { const photo = await Nexa.pickPhoto(); if (photo) { setPhoto((await api.put('/api/me/photo', { photo })).user); toast('Photo saved'); } } catch (e) { fail(e); }
        } }, icon('image', 14), 'Photo'), removeBtn),
      h('label', { class: 'field' }, 'Name', name), h('label', { class: 'field' }, 'Job title', title),
      h('div', { class: 'divider' }), h('b', {}, 'Change password'),
      h('label', { class: 'field' }, 'Current password', cur), h('label', { class: 'field' }, 'New password', nw),
      h('div', { class: 'divider' }),
      h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } },
        h('button', { class: 'btn sm', type: 'button', onclick: () => { close(); deleteAccount(); } }, icon('trash', 14), 'Delete my account'),
        Nexa.state.cloud && u.role === 'owner' ? h('button', { class: 'btn sm', type: 'button', onclick: () => { close(); deleteWorkspace(); } }, icon('trash', 14), 'Delete this workspace') : null),
    ], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', submit: true, onClick: async () => {
      try {
        const body = { name: name.value, title: title.value };
        if (nw.value) Object.assign(body, { currentPassword: cur.value, newPassword: nw.value });
        const r = await api.patch('/api/me', body);
        Nexa.state.user = r.user; toast('Profile saved');
      } catch (e) { fail(e); return false; }
    } }] });
  }

  // Asks for the password (or, for Google and Apple accounts, the email) before something that can't be undone.
  async function dangerBox({ title, text, okLabel, extra, run }) {
    const me = await api.get('/api/me').catch(() => ({ hasPassword: true }));
    const pw = me.hasPassword
      ? h('input', { class: 'input', type: 'password', autocomplete: 'current-password', required: true })
      : h('input', { class: 'input', type: 'email', required: true, placeholder: Nexa.state.user.email });
    modal({ title, body: [h('p', { style: { margin: 0 } }, text), extra || null,
      h('label', { class: 'field' }, me.hasPassword ? 'Your password' : 'Type your email to confirm', pw)],
    actions: [{ label: 'Cancel' }, { label: okLabel, kind: 'danger', submit: true, onClick: async () => {
      try { await run(me.hasPassword ? { password: pw.value } : { confirm: pw.value }); } catch (e) { fail(e); return false; }
    } }] });
  }
  function signedOut(msg) { Nexa.rt.close(); Nexa.state.user = null; toast(msg); setTimeout(() => { location.hash = ''; location.href = Nexa.state.cloud ? '/cloud/' : '/'; }, 900); }
  function deleteAccount() {
    dangerBox({ title: 'Delete your account?', okLabel: 'Delete my account',
      text: 'Your files, mail, calendar events and sign-ins in this workspace are deleted for good. Files other people shared with you stay theirs. Your past chat messages stay, shown as from a former member.',
      run: async (b) => { await api('/api/me', { method: 'DELETE', body: b }); signedOut('Your account is deleted'); } });
  }
  function deleteWorkspace() {
    const name = Nexa.state.cloud.name;
    const typed = h('input', { class: 'input', required: true, autocomplete: 'off', autocapitalize: 'none', placeholder: name });
    dangerBox({ title: 'Delete this whole workspace?', okLabel: 'Delete the workspace',
      text: `Everything in ${Nexa.state.workspace} is deleted for good, for everyone: files, chat, mail, calendars and accounts. Its address, ${name}, becomes free for someone else. Download anything you want to keep first.`,
      extra: h('label', { class: 'field' }, `Type ${name} to confirm`, typed),
      run: async (b) => { await api.post('/api/workspace/delete', { ...b, name: typed.value }); signedOut('The workspace is deleted'); } });
  }
  // Opens the person's own mail app with a link filled in (this server can't send mail itself).
  const mailLink = (to, subject, body) => 'mailto:' + encodeURIComponent(to || '') + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);

  // ---------- search palette (Ctrl/Cmd+K) ----------
  function palette() {
    if ($('.palette')) return;
    const input = h('input', { class: 'input', placeholder: 'Search or type a command…', 'aria-label': 'Search' });
    const results = h('div', { class: 'results' });
    let items = [], sel = 0;
    const commands = [
      { label: 'New document', icon: 'write', run: () => Nexa.newFile('doc') },
      { label: 'New spreadsheet', icon: 'grid', run: () => Nexa.newFile('sheet') },
      { label: 'New presentation', icon: 'deck', run: () => Nexa.newFile('deck') },
      { label: 'Write an email', icon: 'relay', run: () => { Nexa.router.go('#/relay'); setTimeout(() => Nexa.apps.relay && Nexa.apps.relay.compose(), 300); } },
      { label: 'New calendar event', icon: 'cadence', run: () => { Nexa.router.go('#/cadence'); setTimeout(() => Nexa.apps.cadence && Nexa.apps.cadence.newEvent(), 300); } },
      { label: 'Import a file (.docx .xlsx .pptx .csv)', icon: 'upload', run: () => Nexa.importFiles() },
      ...APPS.map((a) => ({ label: 'Open ' + a.name, icon: a.id, run: () => Nexa.router.go(a.route) })),
      { label: 'Invite people', icon: 'people', run: () => Nexa.router.go('#/people') },
    ];
    function render() {
      clear(results);
      let idx = 0;
      let lastGroup = null;
      for (const it of items) {
        if (it.group !== lastGroup) { results.append(h('div', { class: 'group' }, it.group)); lastGroup = it.group; }
        const i = idx++;
        results.append(h('div', { class: 'item' + (i === sel ? ' sel' : ''), onmouseenter: () => { sel = i; mark(); }, onclick: () => go(i) }, it.lead, h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, it.label), it.sub ? h('div', { class: 'muted small ellipsis' }, it.sub) : null)));
      }
      if (!items.length) results.append(h('div', { class: 'empty' }, input.value.length < 2 ? 'Type to search' : 'Nothing found'));
    }
    const mark = () => $$('.item', results).forEach((el, i) => el.classList.toggle('sel', i === sel));
    function go(i) { const it = items[i]; if (!it) return; close(); it.run(); }
    const search = Nexa.debounce(async () => {
      const q = input.value.trim();
      const lq = q.toLowerCase();
      const cmd = commands.filter((c) => !q || c.label.toLowerCase().includes(lq)).slice(0, q ? 5 : 8).map((c) => ({ group: 'Actions', label: c.label, lead: appById(c.icon) ? appIcon(c.icon, true) : h('span', { class: 'app-ico sm', style: { background: '#64748B' } }, icon(c.icon, 15)), run: c.run }));
      let found = [];
      if (q.length >= 2) {
        try {
          const r = await api.get('/api/search?q=' + encodeURIComponent(q));
          found = [
            ...r.files.map((f) => ({ group: 'Files', label: f.title, sub: f.snippet || timeAgo(f.updated_at), lead: fileIcon(f), run: () => { const u = fileRoute(f); if (u.startsWith('#')) Nexa.router.go(u); else open(u); } })),
            ...r.messages.map((m) => ({ group: 'Messages', label: m.body.slice(0, 120), sub: `#${m.channel} · ${m.user_name || 'Nexa'} · ${timeAgo(m.created_at)}`, lead: avatar({ id: m.user_name || 'x', name: m.user_name }, 'sm'), run: () => Nexa.router.go(`#/huddle/${m.channel_id}`) })),
            ...Nexa.state.users.filter((u) => (u.name + ' ' + u.email).toLowerCase().includes(lq)).slice(0, 5).map((u) => ({ group: 'People', label: u.name, sub: u.email, lead: avatar(u, 'sm'), run: () => Nexa.apps.huddle.dm(u.id) })),
          ];
        } catch { /* offline */ }
      }
      items = [...found, ...cmd]; sel = 0; render();
    }, 150);
    input.addEventListener('input', search);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); mark(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); mark(); e.preventDefault(); }
      else if (e.key === 'Enter') { go(sel); e.preventDefault(); }
      else if (e.key === 'Escape') close();
    });
    const scrim = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === scrim) close(); } }, h('div', { class: 'modal palette' }, input, results));
    const close = () => scrim.remove();
    document.body.append(scrim);
    input.focus(); search();
  }
  Nexa.palette = palette;
  addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && Nexa.state.user) { e.preventDefault(); palette(); } });

  // ---------- creating and importing ----------
  Nexa.newFile = async (kind, parent_id) => {
    const titles = { doc: 'Untitled document', sheet: 'Untitled spreadsheet', deck: 'Untitled presentation', folder: 'New folder' };
    try {
      const r = await api.post('/api/files', { kind, title: titles[kind], parent_id: parent_id || null });
      if (kind !== 'folder') Nexa.router.go(fileRoute(r.file));
      return r.file;
    } catch (e) { fail(e); }
  };
  Nexa.importFiles = async (parent, files) => {
    files = files || await Nexa.pickFile('.docx,.xlsx,.csv,.pptx,.html,.htm,.md,.txt', true);
    let last = null;
    for (const f of files) {
      try {
        const r = await api(`/api/import${parent ? '?parent=' + parent : ''}`, { method: 'POST', raw: f, headers: { 'x-filename': encodeURIComponent(f.name), 'content-type': 'application/octet-stream' } });
        last = r.file; toast(`Imported ${f.name}`);
      } catch (e) { fail(e); }
    }
    if (last && files.length === 1) Nexa.router.go(fileRoute(last));
    return last;
  };

  // ---------- home ----------
  async function home() {
    const view = shell(null);
    const u = Nexa.state.user;
    const hr = new Date().getHours();
    const greet = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    const recent = h('div', {}, h('div', { class: 'empty' }, 'Loading…'));
    const today = h('div', {}, h('div', { class: 'muted small' }, 'Loading…'));
    const chats = h('div', {});
    const wrap = h('div', { class: 'home' },
      (!standalone() && !sessionStorageGet('hide-install')) ? h('div', { class: 'install-banner' }, logo(34),
        h('div', { class: 'grow' }, h('b', {}, 'Put Nexa on your dock or home screen'), h('div', { class: 'muted small' }, 'It opens in its own window and works like a desktop app.')),
        h('button', { class: 'btn primary', onclick: install }, icon('install', 16), 'Install'),
        h('button', { class: 'btn ghost icon', 'aria-label': 'Hide', onclick: (e) => { sessionStorageSet('hide-install', '1'); e.currentTarget.parentElement.remove(); } }, icon('close', 16))) : null,
      h('div', { class: 'hello' },
        h('div', {}, h('div', { class: 'muted' }, fmtDate(Date.now(), { weekday: 'long', month: 'long' })), h('h1', {}, `${greet}, ${u.name.split(' ')[0]}`)),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: () => Nexa.importFiles() }, icon('upload', 16), 'Import'),
          h('button', { class: 'btn primary', onclick: (e) => menu(e.currentTarget, [
            { label: 'Document', icon: 'write', onClick: () => Nexa.newFile('doc') },
            { label: 'Spreadsheet', icon: 'grid', onClick: () => Nexa.newFile('sheet') },
            { label: 'Presentation', icon: 'deck', onClick: () => Nexa.newFile('deck') },
            '-',
            { label: 'Email', icon: 'relay', onClick: () => { Nexa.router.go('#/relay'); setTimeout(() => Nexa.apps.relay.compose(), 300); } },
            { label: 'Event', icon: 'cadence', onClick: () => { Nexa.router.go('#/cadence'); setTimeout(() => Nexa.apps.cadence.newEvent(), 300); } },
          ]) }, icon('plus', 16), 'New'))),
      h('nav', { class: 'launch' }, APPS.map((a) => h('a', { href: a.route }, appIcon(a.id), h('div', {}, h('b', {}, a.name), h('br'), h('span', {}, a.blurb)),
        a.id === 'relay' && unread.mail ? h('span', { class: 'badge' }, unread.mail) : null, a.id === 'huddle' && unread.chat ? h('span', { class: 'badge' }, unread.chat) : null))),
      h('div', { class: 'cards' },
        h('section', { class: 'card' }, h('h3', {}, icon('history', 16), 'Recent files', h('span', { class: 'grow' }), h('a', { href: '#/vault', class: 'small' }, 'All files')), recent),
        h('div', { class: 'col', style: { gap: '18px' } },
          h('section', { class: 'card' }, h('h3', {}, icon('cadence', 16), 'Today', h('span', { class: 'grow' }), h('a', { href: '#/cadence', class: 'small' }, 'Calendar')), today),
          h('section', { class: 'card' }, h('h3', {}, icon('huddle', 16), 'Conversations', h('span', { class: 'grow' }), h('a', { href: '#/huddle', class: 'small' }, 'Huddle')), chats),
          ['owner', 'admin'].includes(u.role) ? h('section', { class: 'card' }, h('h3', {}, icon('people', 16), 'Bring your team'),
            h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Anyone with your team link can make an account in seconds.'),
            h('a', { class: 'btn', href: '#/people' }, icon('link', 16), 'Get the team link')) : null)),
      h('footer', { class: 'home-foot muted small' }, `Astute Nexa ${Nexa.state.version || ''} · Free software under AGPL-3.0`,
        Nexa.state.sourceUrl ? [' · ', h('a', { href: Nexa.state.sourceUrl, target: '_blank', rel: 'noopener' }, 'Source code')] : null,
        Nexa.state.cloud ? [' · ', h('a', { href: '/w/' }, 'Switch workspace'), ' · ', h('a', { href: '/cloud/privacy.html', target: '_blank', rel: 'noopener' }, 'Privacy'), ' · ', h('a', { href: '/cloud/terms.html', target: '_blank', rel: 'noopener' }, 'Terms')] : null));
    view.append(wrap);
    try {
      const r = await api.get('/api/files?view=recent');
      clear(recent);
      if (!r.files.length) recent.append(h('div', { class: 'empty' }, 'Nothing yet. Create a document or import one you have.'));
      for (const f of r.files.slice(0, 10)) recent.append(h('a', { class: 'file-row', href: fileRoute(f), target: f.kind === 'upload' ? '_blank' : null }, fileIcon(f), h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, f.title), h('div', { class: 'muted small' }, `${f.owner_id === u.id ? 'You' : f.owner_name} · ${timeAgo(f.updated_at)}`))));
    } catch (e) { clear(recent).append(h('div', { class: 'empty' }, e.message)); }
    try {
      const s = new Date(); s.setHours(0, 0, 0, 0);
      const r = await api.get(`/api/events?from=${+s}&to=${+s + 86400000}`);
      clear(today);
      if (r.pending.length) today.append(h('a', { class: 'pill brand', href: '#/cadence', style: { marginBottom: '8px', textDecoration: 'none' } }, `${r.pending.length} invite${r.pending.length > 1 ? 's' : ''} waiting`));
      if (!r.events.length) today.append(h('div', { class: 'muted small' }, 'Nothing on your calendar today.'));
      for (const e of r.events) today.append(h('a', { class: 'file-row', href: '#/cadence' }, h('span', { style: { width: '4px', alignSelf: 'stretch', borderRadius: '4px', background: e.color || 'var(--cadence)' } }),
        h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, e.title), h('div', { class: 'muted small' }, e.all_day ? 'All day' : `${Nexa.fmtTime(e.start_at)} to ${Nexa.fmtTime(e.end_at)}`))));
    } catch { clear(today); }
    try {
      const r = await api.get('/api/channels');
      for (const c of r.channels.sort((a, b) => (b.last_at || 0) - (a.last_at || 0)).slice(0, 5)) {
        chats.append(h('a', { class: 'file-row', href: '#/huddle/' + c.id }, c.kind === 'dm' ? avatar(c.people[0], 'sm') : h('span', { class: 'app-ico sm', style: { background: 'var(--huddle)' } }, icon(c.kind === 'private' ? 'lock' : 'hash', 14)),
          h('span', { class: 'grow ellipsis' }, c.kind === 'dm' ? c.people.map((p) => p.name).join(', ') : c.name), c.unread ? h('span', { class: 'badge' }, c.unread) : null));
      }
    } catch { /* ignore */ }
  }
  const sessionStorageGet = (k) => { try { return sessionStorage.getItem(k); } catch { return null; } };
  const sessionStorageSet = (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } };

  // ---------- people & admin ----------
  async function people() {
    const view = shell(null);
    document.title = 'People · Astute Nexa';
    const me = Nexa.state.user;
    const admin = ['owner', 'admin'].includes(me.role);
    const list = h('div', {});
    const wrap = h('div', { class: 'people' }, h('div', { class: 'hello' }, h('h1', {}, 'People'),
      admin ? h('div', { class: 'row', style: { gap: '8px' } }, h('a', { class: 'btn', href: '#/admin' }, icon('shield', 16), 'Admin console'),
        h('button', { class: 'btn primary', onclick: () => invite() }, icon('plus', 16), 'Invite by email')) : null));
    view.append(wrap);
    let settings = null;
    if (admin) {
      const s = settings = await api.get('/api/settings').catch(() => null);
      if (s) {
        const link = location.origin + (Nexa.state.linkBase || '') + '/#/join/' + s.join_token;
        const linkInput = h('input', { class: 'input', readonly: true, value: link });
        const toggle = h('input', { type: 'checkbox', checked: s.join_enabled, disabled: me.role !== 'owner' });
        const domain = h('input', { class: 'input', placeholder: 'Any email (or type company.com)', value: s.join_domain, disabled: me.role !== 'owner' });
        toggle.addEventListener('change', async () => { try { await api.patch('/api/settings', { join_enabled: toggle.checked }); toast(toggle.checked ? 'Team link is on' : 'Team link is off'); } catch (e) { fail(e); toggle.checked = !toggle.checked; } });
        domain.addEventListener('change', async () => { try { await api.patch('/api/settings', { join_domain: domain.value }); toast('Saved'); } catch (e) { fail(e); } });
        wrap.append(h('section', { class: 'card', style: { marginBottom: '18px' } },
          h('h3', {}, icon('link', 16), 'Team link', h('span', { class: 'grow' }), h('label', { class: 'check small' }, toggle, 'On')),
          h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Share this link in an email or chat. Anyone who opens it can make a member account with their name, email and a password.'),
          h('div', { class: 'copy-box' }, linkInput, h('button', { class: 'btn', onclick: () => copyText(link) }, icon('copy', 16), 'Copy'),
            h('a', { class: 'btn', title: 'Open your own mail app with the link filled in', href: mailLink('', `Join ${Nexa.state.workspace} on Astute Nexa`, `Hi,\n\nJoin ${Nexa.state.workspace} on Astute Nexa for our docs, chat, video calls, mail and calendar. Make your account here:\n\n${link}\n`) }, icon('relay', 16), 'Email it'),
            me.role === 'owner' ? h('button', { class: 'btn', title: 'Make a new link and turn off the old one', onclick: async () => {
              if (!(await confirmBox('Make a new team link?', 'The old link will stop working right away.', 'Make new link'))) return;
              await api.patch('/api/settings', { new_join_link: true }); people();
            } }, 'Reset') : null),
          h('label', { class: 'field', style: { marginTop: '12px' } }, 'Only allow emails at this domain', domain),
          h('p', { class: 'muted small', style: { marginBottom: 0 } }, `${s.users} active ${s.users === 1 ? 'person' : 'people'} · Plan: ${s.plan === 'pro' ? 'Pro' : s.plan === 'free' ? 'Free' : s.plan}`, s.external_mail ? ' · Outside email is on' : ' · Outside email is off (mail stays inside the workspace)')));
      }
    }
    if (admin && settings && settings.billing && settings.billing.enabled) wrap.append(planCard(settings, me.role === 'owner'));

    if (admin && settings) wrap.append(...Nexa.pro.peopleCards(settings, me));
    if (me.role === 'owner') {
      const pl = await api.get('/api/settings/links').catch(() => null);
      if (pl) {
        const t = h('input', { type: 'checkbox', checked: !!pl.public_links });
        t.addEventListener('change', async () => { try { await api.patch('/api/settings/links', { public_links: t.checked }); toast(t.checked ? 'Public links are on' : 'Public links are off, and existing ones stop working'); } catch (e) { fail(e); t.checked = !t.checked; } });
        wrap.append(h('section', { class: 'card', style: { marginBottom: '18px' } },
          h('h3', {}, icon('shield', 16), 'Public file links', h('span', { class: 'grow' }), h('label', { class: 'check small' }, t, 'On')),
          h('p', { class: 'muted small', style: { margin: 0 } }, 'Lets people share a Vault file or folder with anyone who has the link, no sign-in needed. Turn it off and every public link stops working right away.')));
      }
    }
    // approve-first admin: changes AI agents and Nexa's red-flag checks propose wait here for an owner or admin
    if (admin) { const pc = h('section', { class: 'card', style: { marginBottom: '18px' } }); wrap.append(pc); proposalsCard(pc); }
    wrap.append(h('section', { class: 'card' }, h('h3', {}, icon('people', 16), 'Everyone'), list));
    const agentList = h('div', {});
    const agentCard = h('section', { class: 'card', style: { marginTop: '18px' }, hidden: true }, h('h3', {}, icon('sparkle', 16), 'AI agents'),
      h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Each AI assistant someone connects works as its own agent account. It sees only what its person can see, and stops when its person is turned off or removed. Its person or an admin can pause or remove it.'), agentList);
    wrap.append(agentCard);
    const r = await api.get('/api/users');
    Nexa.state.users = r.users;
    for (const u of r.users) {
      const roleSel = admin && u.id !== me.id ? h('select', { class: 'select', style: { width: '120px' } }, ['owner', 'admin', 'member', 'guest'].map((x) => h('option', { value: x, selected: u.role === x }, x[0].toUpperCase() + x.slice(1)))) : h('span', { class: 'pill' }, u.role);
      if (roleSel.tagName === 'SELECT') roleSel.addEventListener('change', async () => { if (await changePerson(u, { role: roleSel.value })) { u.role = roleSel.value; toast('Role updated'); } else roleSel.value = u.role; });
      list.append(h('div', { class: 'person' }, avatar(u), h('div', { class: 'grow' }, h('b', {}, u.name, u.id === me.id ? ' (you)' : ''), h('div', { class: 'muted small' }, [u.title, u.email].filter(Boolean).join(' · '), u.status === 'disabled' ? ' · disabled' : '')),
        u.id !== me.id ? h('button', { class: 'btn sm', onclick: () => Nexa.apps.huddle.dm(u.id) }, icon('huddle', 14), 'Message') : null,
        roleSel,
        admin && u.id !== me.id ? h('button', { class: 'btn ghost icon sm', 'aria-label': 'More', onclick: (e) => menu(e.currentTarget, [
          u.status !== 'disabled' && { label: 'Make a password reset link', icon: 'link', onClick: () => resetLink(u) },
          { label: u.status === 'disabled' ? 'Turn account back on' : 'Turn off account', danger: u.status !== 'disabled', onClick: async () => {
            if (await changePerson(u, { status: u.status === 'disabled' ? 'active' : 'disabled' })) people();
          } },
          { label: 'Remove from workspace', danger: true, onClick: async () => {
            if (!(await confirmBox(`Remove ${u.name}?`, `${u.name}'s account, files, mail and calendar events are deleted for good. Files of other people inside their folders move to those people's own files. Their past chat messages stay, shown as from a former member.`, 'Remove', true))) return;
            try { await api.del('/api/users/' + u.id); toast(`${u.name} was removed`); people(); } catch (e2) { fail(e2); }
          } }].filter(Boolean)) }, icon('more', 16)) : null));
    }
    agents(agentList, agentCard, admin);
    if (admin) {
      const box = h('div', { style: { maxHeight: '320px', overflow: 'auto' } });
      const render = (events) => {
        box.textContent = '';
        if (!events.length) box.append(h('p', { class: 'muted small' }, 'Nothing matches.'));
        for (const ev of events.slice(0, 200)) box.append(h('div', { class: 'audit-row' }, h('span', { class: 'muted' }, new Date(ev.at).toLocaleString()), h('span', {}, ev.agent_name ? `${ev.agent_name} (agent of ${ev.user_name || 'a former member'})` : ev.user_name || 'System'), h('span', { class: 'ellipsis' }, ev.action.replace(/[._]/g, ' '), ev.target ? h('span', { class: 'muted' }, ' · ' + ev.target) : null)));
      };
      wrap.append(h('section', { class: 'card', style: { marginTop: '18px' } }, h('h3', {}, icon('shield', 16), 'Activity log'), Nexa.pro.auditTools(box, render), box));
      const a = await api.get('/api/audit').catch(() => ({ events: [] }));
      render(a.events);
    }
  }
  // AI agent accounts on the People page: one row each, with its person, and pause, photo and remove for its person or an admin
  async function agents(list, card, admin) {
    let r;
    try { r = await api.get('/api/agents'); } catch { return; }
    card.hidden = !r.agents.length;
    clear(list);
    for (const a of r.agents) {
      const by = a.paused_by_admin ? 'paused by an admin' : 'paused';
      const actions = a.can_manage ? h('button', { class: 'btn ghost icon sm', 'aria-label': 'More', onclick: (e) => menu(e.currentTarget, [
        { label: a.status === 'paused' ? 'Turn back on' : 'Pause', icon: a.status === 'paused' ? 'check' : 'close', onClick: async () => {
          try { await api.patch('/api/agents/' + a.id, { status: a.status === 'paused' ? 'active' : 'paused' }); toast(a.status === 'paused' ? `${a.name} is back on` : `${a.name} is paused`); agents(list, card, admin); } catch (e2) { fail(e2); }
        } },
        { label: a.photo_v ? 'Change photo' : 'Add a photo', icon: 'image', onClick: async () => {
          try { const photo = await Nexa.pickPhoto(); if (photo) { await api.put(`/api/agents/${a.id}/photo`, { photo }); toast('Photo saved'); agents(list, card, admin); } } catch (e2) { fail(e2); }
        } },
        a.photo_v && { label: 'Remove photo', onClick: async () => { try { await api.del(`/api/agents/${a.id}/photo`); agents(list, card, admin); } catch (e2) { fail(e2); } } },
        { label: 'Remove agent', danger: true, onClick: async () => {
          if (!(await confirmBox(`Remove ${a.name}?`, `It stops working right away, and ${a.user_name} would need to connect it again. What it made stays.`, 'Remove', true))) return;
          try { await api.del('/api/agents/' + a.id); toast(`${a.name} was removed`); agents(list, card, admin); } catch (e2) { fail(e2); }
        } }].filter(Boolean)) }, icon('more', 16)) : null;
      list.append(h('div', { class: 'person' }, avatar({ ...a, agent: true }),
        h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', {}, a.name, ' ', h('span', { class: 'pill' }, 'AI agent')),
          h('div', { class: 'muted small' }, `Connected by ${a.user_name}${a.user_id === Nexa.state.user.id ? ' (you)' : ''} · ${a.kind === 'key' ? 'key' : 'signed in with Allow'} · ${a.last_used ? 'last used ' + timeAgo(a.last_used) : 'not used yet'}${a.status === 'paused' ? ' · ' + by : ''}`)),
        actions));
    }
  }
  // Proposed changes to people: from an AI agent (only what its person could do) or from Nexa's red-flag checks.
  // Nothing changes until an owner or admin approves; approving runs the change as them, with the usual seat confirmation.
  async function proposalsCard(card) {
    let r;
    try { r = await api.get('/api/admin/proposals'); } catch { card.hidden = true; return; }
    clear(card);
    const reload = () => proposalsCard(card);
    const fromLine = (p) => (p.source === 'nexa'
      ? `Nexa found: ${p.flag ? p.flag.label.toLowerCase() : 'a red flag'}`
      : `Proposed by ${p.agent.name}, AI agent of ${p.for_user ? p.for_user.name : 'a former member'}`);
    const approve = async (p, confirm) => {
      try {
        const out = await api.post(`/api/admin/proposals/${p.id}/approve`, confirm ? { confirm_seat: true } : {});
        toast('Approved');
        if (out.invite) {
          const link = location.origin + out.invite.path;
          modal({ title: 'Invite link ready', body: [h('p', { style: { margin: 0 } }, `Send this link to ${out.invite.email}. It works once and expires in ${out.invite.expiresInDays} days.`),
            h('div', { class: 'copy-box' }, h('input', { class: 'input', readonly: true, value: link }), h('button', { class: 'btn', type: 'button', onclick: () => copyText(link) }, icon('copy', 16), 'Copy'))],
          actions: [{ label: 'Done', kind: 'primary' }] });
        }
        people();
      } catch (e) {
        const sc = e.status === 409 && e.data && e.data.seat_confirm;
        if (!sc || confirm) { fail(e); return; }
        const cost = sc.total_cents ? `, so ${money(sc.total_cents)} a ${sc.interval}` : '';
        const each = sc.cents ? ` Each seat is ${money(sc.cents)} a ${sc.interval}, and Stripe charges the difference for the rest of this ${sc.interval}.` : ' Stripe charges the difference for the rest of this billing period.';
        if (await confirmBox('Add a Pro seat?', `${p.summary} adds a seat. The workspace goes to ${sc.seats} seats${cost}.${each}`, 'Add seat')) approve(p, true);
      }
    };
    const reject = async (p) => {
      const note = h('input', { class: 'input', placeholder: 'Optional: why, for the agent to see' });
      modal({ title: 'Reject this change?', body: [h('p', { style: { margin: 0 } }, p.summary), h('label', { class: 'field' }, 'Note', note)],
        actions: [{ label: 'Cancel' }, { label: 'Reject', kind: 'danger', submit: true, onClick: async () => {
          try { await api.post(`/api/admin/proposals/${p.id}/reject`, { note: note.value }); toast('Rejected'); reload(); } catch (e) { fail(e); return false; }
        } }] });
    };
    const settingsBtn = h('button', { class: 'btn sm', onclick: () => flagSettings(r.red_flags, r.limits, reload) }, icon('settings', 14), 'Red flags');
    const scanBtn = h('button', { class: 'btn sm', onclick: async () => { try { const x = await api.post('/api/admin/proposals/scan', {}); toast(x.added ? `Found ${x.added} new ${x.added === 1 ? 'issue' : 'issues'}` : 'Nothing new found'); reload(); } catch (e) { fail(e); } } }, 'Check now');
    card.append(h('h3', {}, icon('shield', 16), 'Waiting for approval', r.open.length ? h('span', { class: 'pill brand', style: { marginLeft: '8px' } }, String(r.open.length)) : null,
      h('span', { class: 'grow' }), h('div', { class: 'row', style: { gap: '6px' } }, scanBtn, settingsBtn)),
    h('p', { class: 'muted small', style: { marginTop: 0 } }, 'AI agents can propose changes to people, and Nexa proposes fixes for red flags it finds. Nothing changes until an owner or admin approves. Proposals expire after 7 days.'));
    if (!r.open.length) card.append(h('p', { class: 'muted small', style: { margin: 0 } }, 'Nothing is waiting.'));
    for (const p of r.open) {
      const lead = p.source === 'agent' ? avatar({ id: p.agent.id || p.id, name: p.agent.name, photo_v: p.agent.photo_v, agent: true }) : h('span', { class: 'avatar' }, icon('shield', 16));
      card.append(h('div', { class: 'person', style: { alignItems: 'flex-start' } }, lead,
        h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', {}, p.summary),
          h('div', { class: 'muted small' }, `${fromLine(p)} · ${timeAgo(p.created_at)} · expires ${new Date(p.expires_at).toLocaleDateString()}`,
            p.agent && (p.agent.paused || p.agent.removed) ? ` · agent ${p.agent.removed ? 'removed' : 'paused'}` : ''),
          p.reason ? h('div', { class: 'small', style: { marginTop: '4px' } }, p.reason) : null),
        h('div', { class: 'row', style: { gap: '6px' } }, h('button', { class: 'btn sm', onclick: () => reject(p) }, 'Reject'), h('button', { class: 'btn sm primary', onclick: () => approve(p) }, 'Approve'))));
    }
    if (r.recent.length) {
      const box = h('details', { style: { marginTop: '10px' } }, h('summary', { class: 'muted small' }, 'Recently decided'));
      for (const p of r.recent) box.append(h('div', { class: 'muted small', style: { padding: '4px 0' } }, `${p.status === 'approved' ? 'Approved' : p.status === 'rejected' ? 'Rejected' : 'Expired'}: ${p.summary}${p.decided_by && p.status !== 'expired' ? ' · ' + p.decided_by : ''}${p.note ? ' · "' + p.note + '"' : ''}`));
      card.append(box);
    }
  }
  function flagSettings(s, limits, done) {
    const on = h('input', { type: 'checkbox', checked: s.enabled });
    const num = (k) => h('input', { class: 'input', type: 'number', min: limits[k][0], max: limits[k][1], value: s[k], style: { width: '110px' } });
    const f = { inactive_days: num('inactive_days'), max_admins: num('max_admins'), spike_per_hour: num('spike_per_hour'), new_files_per_day: num('new_files_per_day'), stale_invite_days: num('stale_invite_days') };
    const row = (label, el, help) => h('label', { class: 'field' }, label, el, help ? h('span', { class: 'muted small' }, help) : null);
    modal({ title: 'Red-flag checks', body: [
      h('label', { class: 'check' }, on, 'Look for red flags and propose fixes'),
      row('Inactive after (days)', f.inactive_days, 'People and AI agents with no sign-in or activity this long. Owners are never flagged.'),
      row('Most owners and admins', f.max_admins),
      row('Agent changes in one hour', f.spike_per_hour, 'Flags an agent above this, when it is also far above its usual rate.'),
      row('New files an agent touches in a day', f.new_files_per_day, 'Files it never opened before, once it has a week of history.'),
      row('Invite not accepted after (days)', f.stale_invite_days, 'Invite links expire after 7 days.')],
    actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', submit: true, onClick: async () => {
      try { await api.patch('/api/admin/red-flags', { enabled: on.checked, ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, +el.value])) }); toast('Saved'); done(); } catch (e) { fail(e); return false; }
    } }] });
  }
  // The Pro plan, paid by card through Stripe Checkout. Shown only when the server has Stripe switched on.
  function planCard(s, owner) {
    const b = s.billing, pro = s.plan === 'pro';
    const back = (location.hash.split('?')[1] || '').match(/(?:^|&)billing=(done|cancelled)/);
    if (back && !sessionStorageGet('nexa_billing_seen_' + back[1])) {
      sessionStorageSet('nexa_billing_seen_' + back[1], '1');
      const ent = /(?:^|&)enterprise=1/.test(location.hash.split('?')[1] || '');
      toast(back[1] !== 'done' ? 'Checkout cancelled. Nothing was charged.'
        : ent ? 'Payment received. Your enterprise workspace is set up within 2 business days.'
          : pro ? 'Payment received. This workspace is on Pro.' : 'Payment received. Pro turns on as soon as Stripe confirms it.');
    }
    // per seat: each person (not guests) and each AI agent account
    const n = b.seats || { people: 0, claude: 0, total: 0 };
    const counted = `${n.people} ${n.people === 1 ? 'person' : 'people'}${n.claude ? ` and ${n.claude} AI agent${n.claude === 1 ? '' : 's'}` : ''}`;
    const each = b.priceCents ? `${money(b.priceCents)} a ${b.interval} for each person and AI agent. Guests and paused agents are free` : `Billed every ${b.interval} for each person and AI agent. Guests and paused agents are free`;
    const total = b.priceCents ? `, so ${money(b.priceCents * n.total)} a ${b.interval}` : '';
    const button = (label, kind, path, ico) => {
      const x = h('button', { class: 'btn' + (kind ? ' ' + kind : '') }, ico ? icon(ico, 16) : null, label);
      x.onclick = async () => {
        x.disabled = true;
        try { const r = await api.post(path, {}); location.href = r.url; } catch (e) { fail(e); x.disabled = false; }
      };
      return x;
    };
    const action = !owner ? h('span', { class: 'muted small' }, 'Only an owner can change the plan.')
      : pro ? (b.can_manage ? button('Manage billing', '', '/api/billing/portal') : null)
        : button('Upgrade to Pro', 'primary', '/api/billing/checkout', 'star');
    return h('section', { class: 'card', style: { marginBottom: '18px' } },
      h('h3', {}, icon('star', 16), 'Plan', h('span', { class: 'grow' }),
        b.testMode ? h('span', { class: 'pill', title: 'Stripe test keys are in use, so no real card is charged.' }, 'Test mode') : null,
        h('span', { class: 'pill' + (pro ? ' brand' : '') }, s.enterprise && s.enterprise.status ? 'Enterprise' : pro ? 'Pro' : 'Free')),
      h('p', { class: 'muted small', style: { marginTop: 0 } }, pro
        ? `${b.name} is on.${b.per_seat ? ` ${each}. You have ${counted}${total}. Adding or removing someone changes the bill, and Stripe charges or credits the difference.` : ''}${b.status === 'past_due' ? ' The last payment did not go through, so Stripe is trying the card again.' : ''} Change the card or cancel from Manage billing.`
        : `${b.name}: ${each}. You have ${counted} now${total}.${b.proStorageBytes ? ` Includes ${+(b.proStorageBytes / 1024 ** 3).toFixed(1)} GB of storage for the workspace.` : ''} Pay by card on Stripe's secure checkout page. Cancel any time.`),
      action, enterpriseRow(s, owner));
  }
  // Enterprise: for large organizations. The owner picks a seat count and pays by card; hosting is upgraded and
  // Enterprise limits turned on within 2 business days. "Contact us" opens the person's own mail app.
  function enterpriseRow(s, owner) {
    const e = s.enterprise || {}, b = s.billing || {}, pro = s.plan === 'pro';
    const contact = e.contact ? h('a', { class: 'small', href: mailLink(e.contact, `Enterprise question about ${s.workspace || 'our workspace'}`, '') }, 'Questions? Contact us') : null;
    const box = (...kids) => h('div', { style: { marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--line)' } }, ...kids);
    if (e.status === 'setting_up') {
      return box(h('b', {}, 'Enterprise: setting up'),
        h('p', { class: 'muted small', style: { margin: '4px 0' } }, `Your enterprise workspace is set up within 2 business days${e.seats ? `, for ${e.seats} seats` : ''}. Until then it works as Pro, and nothing else is needed from you.`), contact);
    }
    if (e.status === 'ready') {
      const gb = e.storageBytes ? ` and ${Math.round(e.storageBytes / 1024 ** 3).toLocaleString()} GB of storage` : '';
      return box(h('b', {}, 'Enterprise is on'), h('p', { class: 'muted small', style: { margin: '4px 0' } }, `${e.seats ? `${e.seats} seats` : 'Your seats'}${gb}, with higher limits for calls, mail and AI.`), contact);
    }
    if (!e.offered) return null;
    if (pro || !owner) {
      return box(h('b', {}, 'Enterprise'), h('p', { class: 'muted small', style: { margin: '4px 0' } }, pro
        ? 'More storage, dedicated hosting and higher limits for a large organization. To move this workspace to Enterprise, contact us.'
        : 'More storage, dedicated hosting and higher limits for a large organization. An owner can start it here.'), contact);
    }
    const each = e.priceCents ? `${money(e.priceCents)} a ${b.interval} per seat` : `billed per seat every ${b.interval}`;
    return box(h('div', { class: 'row', style: { gap: '12px', flexWrap: 'wrap' } },
      h('div', { class: 'grow', style: { minWidth: '200px' } }, h('b', {}, 'Enterprise'),
        h('div', { class: 'muted small' }, `More storage, dedicated hosting and higher limits for a large organization. From ${e.minSeats} seats, ${each}.`)),
      h('button', { class: 'btn', onclick: () => enterpriseCheckout(s) }, icon('star', 16), 'Get Enterprise')), contact);
  }
  function enterpriseCheckout(s) {
    const e = s.enterprise, b = s.billing;
    const n = h('input', { class: 'input', type: 'number', min: e.minSeats, max: 100000, step: 1, required: true, value: e.minSeats });
    const sum = h('p', { class: 'muted small', style: { margin: 0 } });
    const show = () => {
      const k = Math.floor(+n.value) || 0;
      sum.textContent = k < e.minSeats ? `Enterprise starts at ${e.minSeats} seats.`
        : `${k} seats${e.priceCents ? `, so ${money(e.priceCents * k)} a ${b.interval}` : ''}. The bill stays at ${k} seats or more, and anyone past ${k} adds a seat. Your workspace is set up within 2 business days, and works as Pro until then.`;
    };
    n.addEventListener('input', show); show();
    modal({ title: 'Get Enterprise', body: [h('label', { class: 'field' }, 'How many seats?', n), sum,
      h('p', { class: 'muted small', style: { margin: 0 } }, "You pay by card on Stripe's secure checkout page. Cancel any time from Manage billing.")],
    actions: [{ label: 'Cancel' }, { label: 'Continue to checkout', kind: 'primary', submit: true, onClick: async () => {
      try { const r = await api.post('/api/billing/enterprise-checkout', { seats: Math.floor(+n.value) }); location.href = r.url; } catch (err) { fail(err); return false; }
    } }] });
  }
  async function resetLink(u) {
    try {
      const r = await api.post(`/api/users/${u.id}/reset-link`);
      const link = location.origin + r.path;
      modal({ title: 'Password reset link ready', body: [
        h('p', { style: { margin: 0 } }, `Send this link to ${r.name} yourself. It works once, for ${r.expiresInHours} hours, and only the newest link works.`),
        h('div', { class: 'copy-box' }, h('input', { class: 'input', readonly: true, value: link }), h('button', { class: 'btn', type: 'button', onclick: () => copyText(link) }, icon('copy', 16), 'Copy')),
        h('a', { class: 'btn', href: mailLink(r.email, `Reset your ${Nexa.state.workspace} password`, `Hi ${r.name.split(' ')[0]},\n\nOpen this link to pick a new password for ${Nexa.state.workspace} on Astute Nexa. It works once, for ${r.expiresInHours} hours:\n\n${link}\n`) }, icon('relay', 16), 'Open in my mail app')],
        actions: [{ label: 'Done', kind: 'primary' }] });
    } catch (e) { fail(e); }
  }
  const money = (cents) => '$' + (cents / 100).toFixed(cents % 100 ? 2 : 0);
  /**
   * Changes a person's role or status. On per-seat Pro, when the change adds a seat, the server answers with the new
   * count and total first, and this asks the admin to confirm before trying again. Returns true when the change was made.
   */
  async function changePerson(u, body) {
    try { await api.patch('/api/users/' + u.id, body); return true; } catch (e) {
      const sc = e.status === 409 && e.data && e.data.seat_confirm;
      if (!sc) { fail(e); return false; }
      const what = body.role ? `Making ${u.name} ${body.role === 'admin' || body.role === 'owner' ? 'an' : 'a'} ${body.role}` : `Turning ${u.name}'s account back on`;
      const cost = sc.total_cents ? `, so ${money(sc.total_cents)} a ${sc.interval}` : '';
      const each = sc.cents ? ` Each seat is ${money(sc.cents)} a ${sc.interval}, and Stripe charges the difference for the rest of this ${sc.interval}.` : ' Stripe charges the difference for the rest of this billing period.';
      if (!(await confirmBox('Add a Pro seat?', `${what} adds a seat. The workspace goes to ${sc.seats} seats${cost}.${each}`, 'Add seat'))) return false;
      try { await api.patch('/api/users/' + u.id, { ...body, confirm_seat: true }); return true; } catch (e2) { fail(e2); return false; }
    }
  }
  // On per-seat Pro, what one more person adds to the bill. Empty when the workspace isn't billed per seat.
  function seatNote(b, role) {
    if (!b || !b.per_seat || !b.seats) return '';
    if (role === 'guest') return 'Guests are free.';
    const n = b.seats.total + 1;
    const each = b.priceCents ? `${money(b.priceCents)} a ${b.interval}` : `one more seat every ${b.interval}`;
    return `Pro is ${each} for each person. Once they join, the workspace has ${n} seats${b.priceCents ? `, so ${money(b.priceCents * n)} a ${b.interval}` : ''}. Stripe charges the difference for the rest of this ${b.interval}.`;
  }
  function invite(done) {
    const email = h('input', { class: 'input', type: 'email', required: true, placeholder: 'name@company.com' });
    const role = h('select', { class: 'select' }, h('option', { value: 'member' }, 'Member: full access to team chat and shared files'), h('option', { value: 'guest' }, 'Guest: only what is shared with them'), Nexa.state.user.role === 'owner' ? h('option', { value: 'admin' }, 'Admin: can manage people') : null);
    const cost = h('p', { class: 'muted small', style: { margin: 0 } });
    let billing = null;
    const showCost = () => { cost.textContent = seatNote(billing, role.value); };
    role.addEventListener('change', showCost);
    api.get('/api/settings').then((s) => { billing = s.billing; showCost(); }).catch(() => {});
    modal({ title: 'Invite someone', body: [h('label', { class: 'field' }, 'Email', email), h('label', { class: 'field' }, 'Role', role), cost],
      actions: [{ label: 'Cancel' }, { label: 'Create invite link', kind: 'primary', submit: true, onClick: async () => {
        try {
          const r = await api.post('/api/invites', { email: email.value, role: role.value });
          const link = location.origin + r.path;
          modal({ title: 'Invite link ready', body: [h('p', { style: { margin: 0 } }, `Send this link to ${email.value}. It works once and expires in ${r.expiresInDays} days.`),
            h('div', { class: 'copy-box' }, h('input', { class: 'input', readonly: true, value: link }), h('button', { class: 'btn', type: 'button', onclick: () => copyText(link) }, icon('copy', 16), 'Copy')),
            h('a', { class: 'btn', href: mailLink(email.value, `Join ${Nexa.state.workspace} on Astute Nexa`, `Hi,\n\nHere's your invite to ${Nexa.state.workspace} on Astute Nexa, for docs, chat, video calls, mail and calendar in one place. The link works once and expires in ${r.expiresInDays} days:\n\n${link}\n`) }, icon('relay', 16), 'Open in my mail app')],
            actions: [{ label: 'Done', kind: 'primary', onClick: () => { if (done) done(); } }] });
        } catch (e) { fail(e); return false; }
      } }] });
  }

  Object.assign(Nexa, { shell, home, people, invitePerson: invite, resetLink, changePerson });
})();
