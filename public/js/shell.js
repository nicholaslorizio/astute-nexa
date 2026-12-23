/* App shell: top bar, launcher, home, search palette, people and admin, profile. */
'use strict';
(function () {
  const { h, $, $$, clear, icon, logo, api, APPS, appById, appIcon, fileIcon, fileRoute, avatar, timeAgo, toast, fail, modal, menu, confirmBox, copyText, applyTheme, fmtDate } = Nexa;

  let deferredInstall = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; if (onPhone()) $$('[data-install]').forEach((b) => b.classList.remove('hidden')); });
  addEventListener('appinstalled', () => { deferredInstall = null; $$('[data-install]').forEach((b) => b.classList.add('hidden')); toast('Astute Nexa is installed'); });
  // Phones and tablets: Nexa goes on the home screen from the browser, with its own icon, full screen.
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const onPhone = () => isIos || isAndroid;
  const phoneSteps = () => isIos
    ? [h('li', {}, 'Tap ', h('b', {}, 'Share'), ' (the square with an arrow) in the browser bar.'),
      h('li', {}, 'Scroll down and tap ', h('b', {}, 'Add to Home Screen'), ', then ', h('b', {}, 'Add'), '.'),
      h('li', {}, 'Open Nexa from its new icon. You may need to sign in once more the first time.')]
    : [h('li', {}, 'Tap the browser menu (the three dots).'),
      h('li', {}, 'Tap ', h('b', {}, 'Install app'), ' or ', h('b', {}, 'Add to Home screen'), '.'),
      h('li', {}, 'Open Nexa from its new icon.')];
  async function install() {
    if (deferredInstall) { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; return; }
    modal({ title: 'Add Nexa to your home screen', body: [
      h('p', { style: { margin: 0 } }, 'Nexa gets its own icon on your phone and opens full screen, like any other app.'),
      h('ol', { style: { margin: 0, paddingLeft: '20px', lineHeight: 1.8 } }, ...phoneSteps()),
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
      if (deferredInstall && onPhone()) $('[data-install]').classList.remove('hidden');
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

  // the workspace's member list is called People, unless an add-on brings its own app named People (hiring and HR)
  const membersLabel = () => (APPS.some((a) => a.id === 'people-app') ? 'Members' : 'People');
  function toggleWaffle() {
    const ex = $('.waffle'); if (ex) return ex.remove();
    const w = h('nav', { class: 'waffle' }, APPS.map((a) => h('a', { href: a.route, onclick: () => w.remove() }, appIcon(a.id), a.name)),
      h('a', { href: '#/people', onclick: () => w.remove() }, h('span', { class: 'app-ico', style: { background: '#64748B' } }, icon('people')), membersLabel()),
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
      Nexa.crews.statusItem(anchor),
      { label: 'Profile and password', icon: 'settings', onClick: profile },
      { label: 'Two-step sign-in', icon: 'lock', onClick: () => twoStepPanel() },
      { label: 'My activity', icon: 'shield', onClick: () => myActivity() },
      { label: membersLabel(), icon: 'people', onClick: () => Nexa.router.go('#/people') },
      ['owner', 'admin'].includes(u.role) && { label: 'Admin console', icon: 'shield', onClick: () => Nexa.router.go('#/admin') },
      u.role !== 'guest' && { label: 'Connect an AI assistant', icon: 'sparkle', onClick: () => Nexa.router.go('#/claude') },
      { label: 'Call notes', icon: 'edit', onClick: () => Nexa.router.go('#/claude?notes') },
      '-',
      { label: 'Light theme', icon: 'sun', onClick: () => applyTheme('light') },
      { label: 'Dark theme', icon: 'moon', onClick: () => applyTheme('dark') },
      { label: 'Match my device', icon: 'settings', onClick: () => applyTheme('system') },
      onPhone() && !standalone() && { label: 'Add to home screen', icon: 'install', onClick: install },
      '-',
      { label: 'Sign out', icon: 'logout', onClick: async () => { await api.post('/api/logout'); Nexa.rt.close(); Nexa.state.user = null; location.hash = ''; location.reload(); } },
    ]);
  }
  // Your own lines of the activity log: sign-ins and what you (or your AI agents) changed. Owners and admins see everyone's on People.
  async function myActivity() {
    const box = h('div', { style: { maxHeight: '360px', overflow: 'auto' } }, h('p', { class: 'muted small' }, 'Loading…'));
    modal({ title: 'My activity', body: [h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Your sign-ins and the changes you and your AI agents made in this workspace. Only you, and the workspace’s owners and admins, can see this.'), box] });
    let r;
    try { r = await api.get('/api/me/activity'); } catch (e) { box.textContent = ''; box.append(h('p', { class: 'muted small' }, 'Nexa couldn’t load your activity. Try again in a moment.')); return; }
    box.textContent = '';
    if (!r.events.length) box.append(h('p', { class: 'muted small' }, 'Nothing yet.'));
    for (const ev of r.events) box.append(h('div', { class: 'audit-row' }, h('span', { class: 'muted' }, new Date(ev.at).toLocaleString()),
      h('span', {}, ev.agent_name ? `${ev.agent_name} (your agent)` : 'You'),
      h('span', { class: 'ellipsis' }, ev.action.replace(/[._]/g, ' '), ev.ip ? h('span', { class: 'muted' }, ' · ' + ev.ip) : null)));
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
    // your spirit animal: its mood faces come first in the emoji picker in every app
    const S = window.NexaStickers;
    let animal = u.animal || '';
    const animals = h('div', { class: 'sticker-row' });
    const drawAnimals = () => { if (S) clear(animals).append(...S.ANIMALS.map((a) => h('button', { type: 'button', class: a.id === animal ? 'on' : '', title: a.name, 'aria-label': a.name,
      onclick: () => { animal = animal === a.id ? '' : a.id; drawAnimals(); } }, Nexa.sticker(a.id, 'happy')))); };
    drawAnimals();
    const { close } = modal({ title: 'Your profile', body: [
      h('div', { class: 'row' }, face, h('div', { class: 'grow' }, h('b', {}, u.email), h('div', { class: 'muted small' }, 'Role: ' + u.role)),
        h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          try { const photo = await Nexa.pickPhoto(); if (photo) { setPhoto((await api.put('/api/me/photo', { photo })).user); toast('Photo saved'); } } catch (e) { fail(e); }
        } }, icon('image', 14), 'Photo'), removeBtn),
      h('label', { class: 'field' }, 'Name', name), h('label', { class: 'field' }, 'Job title', title),
      S ? h('div', { class: 'field' }, h('div', {}, 'Spirit animal'), h('div', { class: 'muted small' }, 'Its happy, sad, angry and other faces come first in the emoji picker in every app. Tap it again to clear it.'), animals) : null,
      h('div', { class: 'divider' }), h('b', {}, 'Change password'),
      h('label', { class: 'field' }, 'Current password', cur), h('label', { class: 'field' }, 'New password', nw),
      h('div', { class: 'divider' }), twoStepBox(() => close()),
      Nexa.state.cloud ? h('div', { class: 'divider' }) : null, Nexa.state.cloud ? marketingBox() : null,
      h('div', { class: 'divider' }),
      h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } },
        h('button', { class: 'btn sm', type: 'button', onclick: () => { close(); deleteAccount(); } }, icon('trash', 14), 'Delete my account'),
        Nexa.state.cloud && u.role === 'owner' ? h('button', { class: 'btn sm', type: 'button', onclick: () => { close(); deleteWorkspace(); } }, icon('trash', 14), 'Delete this workspace') : null),
    ], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', submit: true, onClick: async () => {
      try {
        const body = { name: name.value, title: title.value, animal };
        if (nw.value) Object.assign(body, { currentPassword: cur.value, newPassword: nw.value });
        const r = await api.patch('/api/me', body);
        Nexa.state.user = r.user; toast('Profile saved');
      } catch (e) { fail(e); return false; }
    } }] });
  }

  // ---------- news and offers from Astute Nexa: each person's own choice, saved as soon as they change it ----------
  function marketingBox() {
    const box = h('input', { type: 'checkbox', disabled: true });
    const note = h('p', { class: 'muted small', style: { margin: '4px 0 0' } }, 'You always get emails about your account and the service.');
    api.get('/api/me/marketing').then((s) => { box.checked = !s.optedOut; box.disabled = false; }).catch(() => { note.textContent = 'Couldn’t load this choice. Try again later.'; });
    box.onchange = async () => {
      box.disabled = true;
      try {
        const s = await api.put('/api/me/marketing', { optOut: !box.checked });
        box.checked = !s.optedOut;
        toast(s.optedOut ? 'No more news and offers' : 'You’ll get news and offers');
      } catch (e) { fail(e); box.checked = !box.checked; }
      box.disabled = false;
    };
    return h('div', {}, h('label', { class: 'check' }, box, 'Email me news and offers from Astute Nexa'), note);
  }

  // ---------- two-step sign-in: after the password (or Google), a yes on your phone or a code from an authenticator app ----------
  const small = (text, extra) => h('p', { class: 'muted small', style: { margin: '4px 0 8px', ...(extra || {}) } }, text);
  function twoStepBox(closeProfile, heading = true) {
    const head = () => (heading ? h('b', {}, 'Two-step sign-in') : null);
    const box = h('div', {}, head(), small('Checking…'));
    const draw = (st) => {
      clear(box).append(...[head()].filter(Boolean));
      if (!st.on) {
        box.append(small('Off. Turn it on so a stolen password or email account alone can’t open Nexa. You approve each new sign-in on your phone, or type a code from an authenticator app.'),
          h('button', { class: 'btn sm', type: 'button', onclick: () => { closeProfile(); twoStepOn(); } }, icon('lock', 14), 'Turn on two-step sign-in'));
        return;
      }
      const mine = Nexa.thisPhone.get();
      const onlyWay = (st.app ? 1 : 0) + st.phones.length === 1;
      const rows = [
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', padding: '4px 0' } },
          h('span', { class: 'grow' }, 'Authenticator app', h('span', { class: 'muted small' }, st.app ? ' · on' : ' · not set up')),
          st.app ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => { closeProfile(); appSetup(st); } }, 'Set up')),
        ...st.phones.map((p) => h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', padding: '4px 0' } },
          h('span', { class: 'grow' }, p.name, h('span', { class: 'muted small' }, (mine && mine.id === p.id ? ' · this device' : '') + ' · approves sign-ins')),
          onlyWay ? null : h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { closeProfile(); removePhone(p); } }, 'Remove'))),
      ];
      box.append(small(`On. ${st.backupLeft} backup ${st.backupLeft === 1 ? 'code' : 'codes'} left for when you don’t have your phone.`, { marginBottom: '4px' }), ...rows,
        h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px', marginTop: '8px' } },
          mine ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => { closeProfile(); addPhone(st); } }, icon('phone', 14), 'Approve sign-ins on this device'),
          h('button', { class: 'btn sm', type: 'button', onclick: () => { closeProfile(); newBackupCodes(st); } }, 'New backup codes'),
          h('button', { class: 'btn sm', type: 'button', onclick: () => { closeProfile(); twoStepOff(st); } }, 'Turn off')));
    };
    api.get('/api/me/two-step').then(draw).catch(() => box.remove());
    return box;
  }
  const pwField = () => h('input', { class: 'input', type: 'password', autocomplete: 'current-password', required: true });
  const codeField = (ph = '123456', required = true) => h('input', { class: 'input', inputmode: 'numeric', autocomplete: 'one-time-code', required, placeholder: ph, style: { letterSpacing: '2px' } });
  function showBackupCodes(codes, title, done) {
    const text = codes.join('\n');
    modal({ title, body: [
      h('p', { style: { margin: 0 } }, 'Keep these somewhere safe, away from your phone. Each one signs you in once if you lose your phone. Nexa won’t show them again.'),
      h('pre', { class: 'card', style: { margin: 0, padding: '12px', columns: 2, fontSize: '15px', lineHeight: 1.8, userSelect: 'all' } }, text),
    ], actions: [
      { label: 'Copy', keepOpen: true, onClick: () => copyText(text) },
      { label: 'I saved them', kind: 'primary', onClick: () => { if (done) setTimeout(done, 0); } },
    ] });
  }
  // "confirm it's you" before a change: the password, or for Google and Apple sign-ins a code Nexa emails them
  // (or, when this server can't send mail, a sign-in from the last 30 minutes, which the server checks)
  function confirmed(st, path, title, note, then) {
    const post = (b) => api.post(path, b);
    const next = (x) => setTimeout(() => then(x), 0);
    const byEmail = (r) => {
      const code = codeField();
      modal({ title: 'Check your email', body: [
        h('p', { style: { margin: 0 } }, `We emailed a 6-digit code to ${r.to}. It works for 10 minutes.`),
        h('label', { class: 'field' }, 'Code from the email', code),
      ], actions: [{ label: 'Cancel' }, { label: 'Next', kind: 'primary', submit: true, onClick: async () => {
        let x;
        try { x = await post({ emailCode: code.value }); } catch (e) { fail(e); return false; }
        next(x);
      } }] });
    };
    if (st.password) {
      const pw = pwField();
      modal({ title, body: [note ? h('p', { style: { margin: 0 } }, note) : null, h('label', { class: 'field' }, 'Your password', pw)],
        actions: [{ label: 'Cancel' }, { label: 'Next', kind: 'primary', submit: true, onClick: async () => {
          let x;
          try { x = await post({ password: pw.value }); } catch (e) { fail(e); return false; }
          next(x);
        } }] });
      return;
    }
    post({}).then((r) => (r && r.emailSent ? byEmail(r) : then(r))).catch(fail);
  }
  // turning it on: pick how to approve sign-ins (also used by the step an owner asks for, and by Books)
  async function twoStepOn(done) {
    let st;
    try { st = await api.get('/api/me/two-step'); } catch (e) { fail(e); return; }
    const pick = (fn) => () => setTimeout(() => fn(st, done), 0);
    const choice = (title, text, fn) => h('button', { class: 'card', type: 'button', onclick: pick(fn), style: { display: 'block', width: '100%', textAlign: 'left', padding: '12px', cursor: 'pointer' } },
      h('b', {}, title), h('div', { class: 'muted small', style: { marginTop: '4px' } }, text));
    const m = modal({ title: 'Turn on two-step sign-in', body: [
      h('p', { style: { margin: 0 } }, 'How do you want to confirm it’s you when you sign in? You can add the other way later.'),
      choice(onPhone() ? 'Approve on this phone' : 'Approve on this device',
        onPhone() ? 'When you sign in somewhere else, Nexa on this phone asks “Is this you?” and you tap the number that screen shows.'
          : 'For your phone, open Nexa on your phone and choose Two-step sign-in in your account menu. On this computer, Nexa asks “Is this you?” when you sign in elsewhere.', addPhone),
      choice('Use an authenticator app', 'Scan a QR code with Google Authenticator, Microsoft Authenticator, 1Password or another app, then type its 6-digit code when you sign in.', appSetup),
    ], actions: [{ label: 'Cancel' }] });
    m.el.querySelectorAll('button.card').forEach((b) => b.addEventListener('click', () => m.close()));
  }
  // its own window, from the account menu, so every member finds it (not only admins)
  function twoStepPanel(done) {
    const { close } = modal({ title: 'Two-step sign-in', body: [twoStepBox(() => close(), false)], actions: [{ label: 'Done', kind: 'primary' }], onClose: () => { if (done) setTimeout(done, 0); } });
  }
  // straight to one way, for a page that asks for two-step (Books opens these in place)
  const withState = (fn) => async (done) => {
    let st;
    try { st = await api.get('/api/me/two-step'); } catch (e) { fail(e); return; }
    fn(st, done);
  };
  function appSetup(st, done) {
    confirmed(st, '/api/me/two-step/start', 'Set up an authenticator app', 'First, confirm it’s you.', (r) => twoStepScan(r, done));
  }
  function addPhone(st, done) {
    confirmed(st, '/api/me/two-step/phone', onPhone() ? 'Approve sign-ins on this phone' : 'Approve sign-ins on this device', 'First, confirm it’s you.', (r) => {
      Nexa.thisPhone.save(r.id, r.key);
      watchAsks();
      toast(`${r.name} now approves your sign-ins`);
      const tip = isIos ? ' Keep Nexa on your home screen and open it when you sign in elsewhere.' : '';
      if (r.backupCodes) showBackupCodes(r.backupCodes, 'Save your backup codes', () => { if (tip) toast(tip.trim()); done && done(); });
      else done && done();
    });
  }
  function twoStepScan(r, done) {
    const code = codeField();
    modal({ title: 'Add Nexa to your authenticator app', body: [
      h('ol', { style: { margin: 0, paddingLeft: '18px', lineHeight: 1.7 } },
        h('li', {}, 'In your app, add an account and scan this QR code.'),
        h('li', {}, 'Type the 6-digit code the app shows below.')),
      h('div', { style: { textAlign: 'center' } }, h('img', { src: r.qr, alt: 'QR code for your authenticator app', width: 200, height: 200, style: { background: '#fff', padding: '8px', borderRadius: '8px' } })),
      h('details', {}, h('summary', { class: 'muted small', style: { cursor: 'pointer' } }, 'Can’t scan it?'),
        h('p', { class: 'small', style: { margin: '8px 0' } }, 'Choose to enter a setup key, with the account name ', h('b', {}, Nexa.state.user.email), ', and type this key:'),
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
          h('code', { class: 'card grow', style: { padding: '10px', fontSize: '15px', userSelect: 'all', wordBreak: 'break-all' } }, r.secret),
          h('button', { class: 'btn sm', type: 'button', onclick: () => copyText(r.secret.replace(/\s/g, '')) }, 'Copy')),
        h('p', { class: 'muted small', style: { margin: '8px 0 0' } }, 'On this phone? ', h('a', { href: r.uri }, 'Open it in your authenticator app'), ' instead.')),
      h('label', { class: 'field' }, 'Code from the app', code),
    ], actions: [{ label: 'Cancel' }, { label: 'Turn on', kind: 'primary', submit: true, onClick: async () => {
      let res;
      try { res = await api.post('/api/me/two-step/on', { code: code.value }); } catch (e) { fail(e); return false; }
      toast('Your authenticator app is set up');
      if (res.backupCodes) setTimeout(() => showBackupCodes(res.backupCodes, 'Save your backup codes', done), 0);
      else if (done) setTimeout(done, 0);
    } }] });
  }
  async function removePhone(p) {
    if (!(await confirmBox(`Remove ${p.name}?`, 'It stops approving your sign-ins.', 'Remove', true))) return;
    try { await api.del('/api/me/two-step/phone/' + encodeURIComponent(p.id)); Nexa.thisPhone.drop(p.id); toast(`${p.name} removed`); } catch (e) { fail(e); }
  }
  function twoStepOff(st) {
    const mine = Nexa.thisPhone.get();
    const pw = st.password ? pwField() : null;
    const code = mine ? null : codeField(st.app ? 'Code from your app, or a backup code' : 'A backup code');
    modal({ title: 'Turn off two-step sign-in?', body: [
      h('p', { style: { margin: 0 } }, st.password ? 'Then your password alone opens your account again.' : 'Then your Google or Apple sign-in alone opens your account again.'),
      pw ? h('label', { class: 'field' }, 'Your password', pw) : null, code ? h('label', { class: 'field' }, 'Code', code) : null,
    ], actions: [{ label: 'Cancel' }, { label: 'Turn off', kind: 'danger', submit: true, onClick: async () => {
      try {
        await api('/api/me/two-step/off', { method: 'POST', body: { password: pw ? pw.value : undefined, code: code ? code.value : undefined }, headers: mine ? { 'x-nexa-device': mine.key } : {} });
        Nexa.thisPhone.drop(); stopAsks();
        toast('Two-step sign-in is off');
      } catch (e) { fail(e); return false; }
    } }] });
  }
  function newBackupCodes(st) {
    confirmed(st, '/api/me/two-step/backup-codes', 'Make new backup codes?', 'Your old backup codes stop working.', (r) => showBackupCodes(r.backupCodes, 'Your new backup codes'));
  }

  // ---------- "Is this you signing in?" on a device that approves sign-ins ----------
  // Browsers and home-screen apps can't wake for this, so the question shows while Nexa is open: at once over the
  // live connection, and every few seconds while the page is in view.
  const shownAsks = new Set();
  let askTimer = null, askOff = null;
  async function checkAsks() {
    const p = Nexa.thisPhone.get();
    if (!p || !Nexa.state.user || document.hidden) return;
    let r;
    try { r = await api('/api/me/two-step/asks', { headers: { 'x-nexa-device': p.key } }); } catch { return; }
    if (r.phone === false) { Nexa.thisPhone.drop(p.id); stopAsks(); return; }
    for (const a of r.asks) if (!shownAsks.has(a.id)) { shownAsks.add(a.id); showAsk(a, p); }
  }
  function showAsk(a, p) {
    let m = null;
    const answer = async (body) => {
      try {
        const r = await api('/api/me/two-step/asks/' + encodeURIComponent(a.id), { method: 'POST', body, headers: { 'x-nexa-device': p.key } });
        toast(r.approved ? `${a.where} is signed in` : 'Sign-in turned away');
      } catch (e) { fail(e); }
      m && m.close();
    };
    m = modal({ title: 'Is this you signing in?', body: [
      h('p', { style: { margin: 0 } }, `${a.where} wants to sign in to ${Nexa.state.workspace} as you.`),
      h('p', { class: 'muted small', style: { margin: 0 } }, 'Tap the number that screen shows. If it isn’t you, tap No and change your password.'),
      h('div', { class: 'row', style: { gap: '10px', justifyContent: 'center', margin: '8px 0' } },
        a.choices.map((n) => h('button', { class: 'btn big', type: 'button', style: { fontSize: '24px', minWidth: '72px' }, onclick: () => answer({ pick: n }) }, String(n)))),
    ], actions: [{ label: 'No, it’s not me', kind: 'danger', keepOpen: true, onClick: () => answer({ deny: true }) }] });
  }
  function stopAsks() { clearInterval(askTimer); askTimer = null; if (askOff) askOff(); askOff = null; }
  function watchAsks() {
    stopAsks();
    if (!Nexa.thisPhone.get()) return;
    askOff = Nexa.rt.on('two_step.ask', checkAsks);
    askTimer = setInterval(checkAsks, 5000);
    checkAsks();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && askTimer) checkAsks(); });
  Nexa.twoStepWatch = watchAsks;
  // an admin helps someone who lost their phone and their backup codes
  async function twoStepReset(u, done) {
    if (!(await confirmBox(`Turn off two-step sign-in for ${u.name}?`, `${u.name} is signed out everywhere and can sign in with their password alone. Do this only when you’re sure it’s them asking, for example on a call.`, 'Turn off', true))) return;
    try { await api.post(`/api/users/${u.id}/two-step/off`); toast(`Two-step sign-in is off for ${u.name}`); done && done(); } catch (e) { fail(e); }
  }
  Nexa.twoStepReset = twoStepReset;
  Nexa.twoStepOn = twoStepOn;
  Nexa.twoStepPanel = twoStepPanel;
  Nexa.twoStepApp = withState(appSetup);
  Nexa.twoStepPhone = withState(addPhone);
  // an owner or admin makes someone pick a new password: they're signed out everywhere now, and set one when they sign in
  async function newPassword(u, done) {
    if (!(await confirmBox(`Make ${u.name} set a new password?`, `${u.name} is signed out everywhere right away. The next time they sign in with their current password, Nexa asks them for a new one before anything else. Their AI agents keep working.`, 'Sign out and ask', true))) return;
    try { await api.post(`/api/users/${u.id}/new-password`); toast(`${u.name} is signed out and will set a new password`); done && done(); } catch (e) { fail(e); }
  }
  Nexa.newPassword = newPassword;
  // A temporary password that's easy to read out: three short words and two digits, from the browser's own random numbers.
  const TEMP_WORDS = ['maple', 'river', 'cedar', 'harbor', 'summit', 'meadow', 'granite', 'willow', 'beacon', 'falcon', 'canyon', 'orchard', 'lantern', 'glacier', 'prairie', 'timber', 'copper', 'island', 'thunder', 'velvet', 'pebble', 'comet', 'garden', 'anchor'];
  function tempPassword() {
    const n = crypto.getRandomValues(new Uint32Array(4));
    const w = (i) => TEMP_WORDS[n[i] % TEMP_WORDS.length];
    return `${w(0)}-${w(1)}-${w(2)}-${String(n[3] % 90 + 10)}`;
  }
  // An owner or admin resets someone's password, in one step: they're signed out everywhere now, and get back in
  // with a link Nexa emails them or a temporary password the admin gives them. Either way they then pick their own.
  async function resetPassword(u, done) {
    let o;
    try { o = await api.get(`/api/users/${u.id}/reset-password`); } catch (e) { fail(e); return; }
    const first = String(o.name).split(' ')[0] || o.name;
    const choice = (value, label, note, checked, disabled) => {
      const r = h('input', { type: 'radio', name: 'reset-how', value, checked, disabled });
      return { r, el: h('label', { class: 'check', style: { alignItems: 'flex-start', opacity: disabled ? 0.55 : 1, cursor: disabled ? 'default' : 'pointer' } }, r,
        h('span', {}, h('b', {}, label), h('div', { class: 'muted small' }, note))) };
    };
    const emailNote = o.can_email ? `Nexa emails a link to ${o.email}. It works once, for 24 hours.`
      : o.mail_inside ? `${first}’s email comes into Nexa, so they can’t read it while signed out.` : 'This workspace can’t send email yet.';
    const byEmail = choice('email', 'Email them a link', emailNote, o.can_email, !o.can_email);
    const byTemp = choice('temporary', 'Give them a temporary password', `You tell ${first} this password. They pick their own the first time they sign in.`, !o.can_email, false);
    const temp = h('input', { class: 'input', value: tempPassword(), maxlength: 200, 'aria-label': 'Temporary password', spellcheck: 'false', autocomplete: 'off' });
    const tempBox = h('div', { class: 'copy-box' }, temp, h('button', { class: 'btn', type: 'button', onclick: () => copyText(temp.value) }, icon('copy', 16), 'Copy'));
    const sync = () => { tempBox.hidden = !byTemp.r.checked; };
    byEmail.r.addEventListener('change', sync); byTemp.r.addEventListener('change', sync); sync();
    modal({ title: `Reset ${o.name}’s password`, body: [
      h('p', { style: { margin: 0 } }, `${first} is signed out everywhere right away and picks a new password before doing anything else.`),
      byEmail.el, byTemp.el, tempBox,
      o.two_step ? h('p', { class: 'muted small', style: { margin: 0 } }, `Two-step sign-in stays on. If ${first} lost their phone, also choose Turn off two-step sign-in.`) : null],
    actions: [{ label: 'Cancel' }, { label: 'Reset password', kind: 'primary', submit: true, onClick: async () => {
      const how = byTemp.r.checked ? 'temporary' : 'email';
      let r;
      try { r = await api.post(`/api/users/${u.id}/reset-password`, how === 'temporary' ? { how, password: temp.value } : { how }); } catch (e) { fail(e); return false; }
      done && done();
      if (how === 'temporary') { toast(`${first} is signed out. Give them the temporary password.`); return; }
      if (r.sent) { toast(`Reset link sent to ${r.email}`); return; }
      // the email didn't go out (for example the day's mail limit): the same link, to send another way
      const link = location.origin + r.path;
      setTimeout(() => modal({ title: 'Send the link yourself', body: [
        h('p', { style: { margin: 0 } }, `The email didn’t go out. Copy this link and send it to ${first} another way. It works once, for ${r.expiresInHours} hours.`),
        h('div', { class: 'copy-box' }, h('input', { class: 'input', readonly: true, value: link }), h('button', { class: 'btn', type: 'button', onclick: () => copyText(link) }, icon('copy', 16), 'Copy'))],
      actions: [{ label: 'Done', kind: 'primary' }] }), 0);
    } }] });
  }
  Nexa.resetPassword = resetPassword;
  // an owner or admin fixes someone's name or job title (owners for anyone, admins for members and guests)
  // first and last name in their own boxes; Nexa keeps them together as one name, as people typed it on signing up
  const splitName = (n) => { const t = String(n || '').trim().split(/\s+/).filter(Boolean); return { first: t[0] || '', last: t.slice(1).join(' ') }; };
  Nexa.splitName = splitName;
  function editPerson(u, done) {
    const was = splitName(u.name);
    const first = h('input', { class: 'input', value: was.first, maxlength: 80, required: true, autocomplete: 'off' });
    const last = h('input', { class: 'input', value: was.last, maxlength: 80, autocomplete: 'off' });
    const title = h('input', { class: 'input', value: u.title || '', maxlength: 80, placeholder: 'Job title (optional)' });
    modal({ title: `Change ${u.name}'s name`, body: [h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
      h('label', { class: 'field', style: { flex: '1 1 140px' } }, 'First name', first), h('label', { class: 'field', style: { flex: '1 1 140px' } }, 'Last name', last)),
      h('label', { class: 'field' }, 'Job title', title),
      h('p', { class: 'muted small', style: { margin: 0 } }, 'Their email and sign-in stay the same, and so do their links. The new name shows across Nexa, and the change goes in the activity log.')],
    actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', submit: true, onClick: async () => {
      const n = [first.value.trim(), last.value.trim()].filter(Boolean).join(' ');
      if (!first.value.trim()) { fail(new Error('Add a first name.')); return false; }
      if (n.length > 80) { fail(new Error('That name is too long.')); return false; }
      try { await api.patch('/api/users/' + u.id, { name: n, title: title.value.trim() }); toast(`Saved as ${n}`); done && done(); } catch (e) { fail(e); return false; }
    } }] });
  }
  Nexa.editPerson = editPerson;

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
      { label: 'Import a folder of Office files', icon: 'folder', run: () => Nexa.importFolder() },
      { label: 'Import mail (.pst .mbox .eml)', icon: 'relay', run: () => { Nexa.router.go('#/relay'); setTimeout(() => Nexa.apps.relay && Nexa.apps.relay.importMail(), 300); } },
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
  const IMPORTABLE = /\.(docx|xlsx|csv|pptx|html?|md|txt|zip)$/i;
  Nexa.importFiles = async (parent, files) => {
    files = files || await Nexa.pickFile('.docx,.xlsx,.csv,.pptx,.html,.htm,.md,.txt,.zip', true);
    let last = null;
    for (const f of files) {
      try {
        const r = await api(`/api/import${parent ? '?parent=' + parent : ''}`, { method: 'POST', raw: f,
          headers: { 'x-filename': encodeURIComponent(f.name), 'x-modified': String(f.lastModified || ''), 'content-type': 'application/octet-stream' } });
        if (r.files) { toast(`Imported ${r.files.length} file${r.files.length === 1 ? '' : 's'} from ${f.name}${r.skipped.length ? `, ${r.skipped.length} left out` : ''}`); last = r.files[0] || last; }
        else { last = r.file; toast(`Imported ${f.name}`); }
      } catch (e) { fail(e); }
    }
    if (last && files.length === 1 && !/\.zip$/i.test(files[0].name)) Nexa.router.go(fileRoute(last));
    return last;
  };
  // A whole folder of Word, Excel and PowerPoint files: its subfolders are made here and each file keeps its dates.
  Nexa.importFolder = (parent) => new Promise((resolve) => {
    const i = h('input', { type: 'file', multiple: true, style: { display: 'none' } });
    i.webkitdirectory = true;
    i.addEventListener('change', async () => {
      const all = [...i.files]; i.remove();
      const files = all.filter((f) => IMPORTABLE.test(f.name) && !f.name.startsWith('~$') && !f.name.startsWith('.') && !/\.zip$/i.test(f.name));
      const old = all.filter((f) => /\.(doc|xls|ppt)$/i.test(f.name));
      if (!files.length) { toast(old.length ? 'Those are older Office files. Save them as .docx, .xlsx or .pptx first.' : 'That folder has no Word, Excel or PowerPoint files.'); return resolve(null); }
      const status = h('div', { class: 'muted small' });
      const bar = h('progress', { max: files.length, value: 0, style: { width: '100%' } });
      let stop = false;
      const m = modal({ title: 'Importing a folder', body: [status, bar], actions: [{ label: 'Stop', onClick: () => { stop = true; } }], onClose: () => { stop = true; } });
      let done = 0;
      const missed = [];
      for (const f of files) {
        if (stop) break;
        status.textContent = `${f.webkitRelativePath || f.name} (${done + 1} of ${files.length})`;
        const dir = String(f.webkitRelativePath || '').split('/').slice(0, -1).join('/');
        try {
          await api(`/api/import${parent ? '?parent=' + parent : ''}`, { method: 'POST', raw: f,
            headers: { 'x-filename': encodeURIComponent(f.name), 'x-path': encodeURIComponent(dir), 'x-modified': String(f.lastModified || ''), 'content-type': 'application/octet-stream' } });
          done++;
        } catch (e) {
          missed.push(`${f.name}: ${e.message}`);
          if (e.status === 507) break; // storage is full: the rest won't fit either
        }
        bar.value = done + missed.length;
      }
      m.close();
      const note = [`Imported ${done} of ${files.length} file${files.length === 1 ? '' : 's'}, with their folders and dates.`];
      if (old.length) note.push(`${old.length} older Office file${old.length === 1 ? ' was' : 's were'} left out; save ${old.length === 1 ? 'it' : 'them'} as .docx, .xlsx or .pptx and import again.`);
      if (missed.length) note.push(`${missed.length} couldn't be imported: ${missed.slice(0, 3).join('; ')}${missed.length > 3 ? '…' : ''}`);
      modal({ title: 'Folder imported', body: h('p', { style: { margin: 0 } }, note.join(' ')), actions: [{ label: 'Done', kind: 'primary' }] });
      resolve(done);
    });
    document.body.append(i); i.click();
  });
  Nexa.importMenu = (anchor, parent, after) => menu(anchor, [
    { label: 'Files (.docx .xlsx .pptx .csv .zip)', icon: 'upload', onClick: async () => { await Nexa.importFiles(parent); after && after(); } },
    { label: 'A whole folder, keeping its folders', icon: 'folder', onClick: async () => { await Nexa.importFolder(parent); after && after(); } },
    { label: 'Mail (.pst .mbox .eml)', icon: 'relay', onClick: () => { Nexa.router.go('#/relay'); setTimeout(() => Nexa.apps.relay && Nexa.apps.relay.importMail(), 300); } },
  ]);

  // ---------- home: what needs you first, then your files, mail, calendar, chats and each add-on app's own card ----------
  function homeCard(ic, title, link, body, attrs = {}) {
    return h('section', { class: 'card', ...attrs }, h('h3', {}, icon(ic, 16), title, h('span', { class: 'grow' }), link ? h('a', { href: link[0], class: 'small' }, link[1]) : null), body);
  }
  const homeRow = (href, lead, label, sub, end) => h(href ? 'a' : 'div', { class: 'file-row', href }, lead,
    h('div', { class: 'grow', style: { minWidth: 0 } }, h('div', { class: 'ellipsis' }, label), sub ? h('div', { class: 'muted small ellipsis' }, sub) : null), end || null);
  // one of an add-on's sections; the server checked it with shared/home.js, so it is only words, counts and links inside the app
  function sectionCard(s) {
    return homeCard(s.icon, s.title, s.href ? [s.href, 'Open'] : null,
      s.items.length ? s.items.map((it) => homeRow(it.href, h('span', { class: 'home-dot' + (it.tone ? ' ' + it.tone : '') }), it.label, it.sub))
        : h('div', { class: 'muted small' }, s.empty || 'Nothing needs you here.'),
      { 'data-section': s.id });
  }
  async function home() {
    const view = shell(null);
    const u = Nexa.state.user;
    const hr = new Date().getHours();
    const greet = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    const loading = () => h('div', { class: 'muted small' }, 'Loading…');
    const needsBox = h('section', { class: 'needs', 'aria-label': 'Needs you' }, h('div', { class: 'muted small' }, 'Checking what needs you…'));
    const recent = h('div', {}, loading());
    const inbox = h('div', {}, loading());
    const soon = h('div', {}, loading());
    const chats = h('div', {});
    const apps = h('div', { class: 'col', style: { gap: '18px' } });
    const wrap = h('div', { class: 'home' },
      (onPhone() && !standalone() && !sessionStorageGet('hide-install')) ? h('div', { class: 'install-banner' }, logo(34),
        h('div', { class: 'grow' }, h('b', {}, 'Add Nexa to your home screen'), h('div', { class: 'muted small' }, 'It gets its own icon and opens full screen.')),
        h('button', { class: 'btn primary', onclick: install }, icon('install', 16), isIos ? 'Show me' : 'Add'),
        h('button', { class: 'btn ghost icon', 'aria-label': 'Hide', onclick: (e) => { sessionStorageSet('hide-install', '1'); e.currentTarget.parentElement.remove(); } }, icon('close', 16))) : null,
      h('div', { class: 'hello' },
        h('div', {}, h('div', { class: 'muted' }, fmtDate(Date.now(), { weekday: 'long', month: 'long' })), h('h1', {}, `${greet}, ${u.name.split(' ')[0]}`)),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: (e) => Nexa.importMenu(e.currentTarget) }, icon('upload', 16), 'Import'),
          h('button', { class: 'btn primary', onclick: (e) => menu(e.currentTarget, [
            { label: 'Document', icon: 'write', onClick: () => Nexa.newFile('doc') },
            { label: 'Spreadsheet', icon: 'grid', onClick: () => Nexa.newFile('sheet') },
            { label: 'Presentation', icon: 'deck', onClick: () => Nexa.newFile('deck') },
            '-',
            { label: 'Email', icon: 'relay', onClick: () => { Nexa.router.go('#/relay'); setTimeout(() => Nexa.apps.relay.compose(), 300); } },
            { label: 'Event', icon: 'cadence', onClick: () => { Nexa.router.go('#/cadence'); setTimeout(() => Nexa.apps.cadence.newEvent(), 300); } },
          ]) }, icon('plus', 16), 'New'))),
      needsBox,
      h('nav', { class: 'launch' }, APPS.map((a) => h('a', { href: a.route }, appIcon(a.id), h('div', {}, h('b', {}, a.name), h('br'), h('span', {}, a.blurb)),
        a.id === 'relay' && unread.mail ? h('span', { class: 'badge' }, unread.mail) : null, a.id === 'huddle' && unread.chat ? h('span', { class: 'badge' }, unread.chat) : null))),
      h('div', { class: 'cards' },
        h('div', { class: 'col', style: { gap: '18px' } },
          homeCard('history', 'Recent files', ['#/vault', 'All files'], recent),
          homeCard('relay', 'Unread mail', ['#/relay', 'Relay'], inbox)),
        h('div', { class: 'col', style: { gap: '18px' } },
          homeCard('cadence', 'Coming up', ['#/cadence', 'Calendar'], soon),
          apps,
          homeCard('huddle', 'Conversations', ['#/huddle', 'Huddle'], chats),
          ['owner', 'admin'].includes(u.role) ? h('section', { class: 'card' }, h('h3', {}, icon('people', 16), 'Bring your crew'),
            h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Anyone with your join link can make an account in seconds.'),
            h('a', { class: 'btn', href: '#/people' }, icon('link', 16), 'Get the join link')) : null)),
      h('footer', { class: 'home-foot muted small' }, `Astute Nexa ${Nexa.state.version || ''}`,
        Nexa.state.cloud ? [' · ', h('a', { href: '/w/' }, 'Switch workspace'), ' · ', h('a', { href: '/cloud/privacy.html', target: '_blank', rel: 'noopener' }, 'Privacy'), ' · ', h('a', { href: '/cloud/terms.html', target: '_blank', rel: 'noopener' }, 'Terms')] : null));
    view.append(wrap);

    // everything at once, so a slow app doesn't hold up the rest
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(+start); end.setDate(end.getDate() + 2);
    const got = (p) => p.then((v) => v, () => null);
    const [files, mail, ev, ch, more] = await Promise.all([api.get('/api/files?view=recent'), api.get('/api/mail?folder=inbox'),
      api.get(`/api/events?from=${+start}&to=${+end}`), api.get('/api/channels'), api.get('/api/home')].map(got));

    clear(recent);
    if (!files) recent.append(h('div', { class: 'muted small' }, 'Your files could not load. Check your connection.'));
    else if (!files.files.length) recent.append(h('div', { class: 'empty' }, 'Nothing yet. Create a document or import one you have.'));
    else for (const f of files.files.slice(0, 8)) recent.append(h('a', { class: 'file-row', href: fileRoute(f), target: f.kind === 'upload' ? '_blank' : null }, fileIcon(f), h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, f.title), h('div', { class: 'muted small' }, `${f.owner_id === u.id ? 'You' : f.owner_name} · ${timeAgo(f.updated_at)}`))));

    clear(inbox);
    const letters = mail ? NexaHome.unreadMail(mail.threads) : [];
    if (!mail) inbox.append(h('div', { class: 'muted small' }, 'Your mail could not load.'));
    else if (!letters.length) inbox.append(h('div', { class: 'muted small' }, 'No unread mail.'));
    for (const t of letters) inbox.append(homeRow('#/relay', avatar({ id: t.from_addr || t.from_name || 'x', name: t.from_name || t.from_addr }, 'sm'),
      t.subject || '(no subject)', `${t.from_name || t.from_addr} · ${timeAgo(t.created_at)}`));
    if (mail && mail.unread > letters.length) inbox.append(h('a', { class: 'small', href: '#/relay', style: { display: 'block', padding: '6px 10px' } }, `${mail.unread - letters.length} more unread`));

    clear(soon);
    const next = ev ? NexaHome.comingUp(ev.events) : [];
    if (ev && !next.length) soon.append(h('div', { class: 'muted small' }, 'Nothing on your calendar today or tomorrow.'));
    let day = null;
    for (const { day: d, event: e } of next) {
      if (d !== day) { day = d; soon.append(h('div', { class: 'day-label' }, d)); }
      soon.append(homeRow('#/cadence', h('span', { style: { width: '4px', alignSelf: 'stretch', borderRadius: '4px', background: e.color || 'var(--cadence)' } }),
        e.title, e.all_day ? 'All day' : `${Nexa.fmtTime(e.start_at)} to ${Nexa.fmtTime(e.end_at)}`));
    }

    let unreadChat = 0;
    if (ch) {
      unreadChat = ch.channels.reduce((s, x) => s + (x.unread || 0), 0);
      for (const c of ch.channels.sort((a, b) => (b.unread ? 1 : 0) - (a.unread ? 1 : 0) || (b.last_at || 0) - (a.last_at || 0)).slice(0, 5)) {
        chats.append(h('a', { class: 'file-row', href: '#/huddle/' + c.id }, c.kind === 'dm' ? avatar(c.people[0], 'sm') : h('span', { class: 'app-ico sm', style: { background: 'var(--huddle)' } }, icon(c.kind === 'private' ? 'lock' : 'hash', 14)),
          h('span', { class: 'grow ellipsis' }, c.kind === 'dm' ? c.people.map((p) => p.name).join(', ') : c.name), c.unread ? h('span', { class: 'badge' }, c.unread) : null));
      }
    }

    // each add-on app (when there is one) adds its own card, and the "Needs you" row counts what it says needs you
    const sections = (more && more.sections) || [];
    apps.append(...sections.map(sectionCard));
    if (!sections.length) apps.remove();

    const list = NexaHome.needs({ mail: mail ? mail.unread : 0, invites: ev ? ev.pending.length : 0, chat: unreadChat, sections });
    clear(needsBox).append(list.length
      ? [h('div', { class: 'needs-title' }, 'Needs you'), h('div', { class: 'needs-row' }, list.map((n) => h(n.href ? 'a' : 'span', { class: 'needs-item', href: n.href, 'data-need': n.id },
        h('span', { class: 'app-ico sm', style: { background: n.color || 'var(--brand)' } }, icon(n.icon, 14)), n.label)))]
      : h('div', { class: 'needs-clear' }, icon('check', 16), (mail && ev && ch) ? 'You\'re all caught up.' : 'Nothing new that we could check.'));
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
        toggle.addEventListener('change', async () => { try { await api.patch('/api/settings', { join_enabled: toggle.checked }); toast(toggle.checked ? 'Join link is on' : 'Join link is off'); } catch (e) { fail(e); toggle.checked = !toggle.checked; } });
        domain.addEventListener('change', async () => { try { await api.patch('/api/settings', { join_domain: domain.value }); toast('Saved'); } catch (e) { fail(e); } });
        wrap.append(h('section', { class: 'card', style: { marginBottom: '18px' } },
          h('h3', {}, icon('link', 16), 'Join link', h('span', { class: 'grow' }), h('label', { class: 'check small' }, toggle, 'On')),
          h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Share this link in an email or chat. Anyone who opens it can make a member account with their name, email and a password.'),
          h('div', { class: 'copy-box' }, linkInput, h('button', { class: 'btn', onclick: () => copyText(link) }, icon('copy', 16), 'Copy'),
            h('a', { class: 'btn', title: 'Open your own mail app with the link filled in', href: mailLink('', `Join ${Nexa.state.workspace} on Astute Nexa`, `Hi,\n\nJoin ${Nexa.state.workspace} on Astute Nexa for our docs, chat, video calls, mail and calendar. Make your account here:\n\n${link}\n`) }, icon('relay', 16), 'Email it'),
            me.role === 'owner' ? h('button', { class: 'btn', title: 'Make a new link and turn off the old one', onclick: async () => {
              if (!(await confirmBox('Make a new join link?', 'The old link will stop working right away.', 'Make new link'))) return;
              await api.patch('/api/settings', { new_join_link: true }); people();
            } }, 'Reset') : null),
          h('label', { class: 'field', style: { marginTop: '12px' } }, 'Only allow emails at this domain', domain),
          h('p', { class: 'muted small', style: { marginBottom: 0 } }, `${s.users} active ${s.users === 1 ? 'person' : 'people'} · Plan: ${s.plan === 'pro' ? 'Pro' : s.plan === 'free' ? 'Basic' : s.plan}`, s.external_mail ? ' · Outside email is on' : ' · Outside email is off (mail stays inside the workspace)')));
      }
    }
    // crews (groups of people with a color tag, an @handle and a room), and the owner's switch for status dots
    if (me.role !== 'guest') wrap.append(Nexa.crews.card());
    const dots = Nexa.crews.dotsCard(settings); if (dots) wrap.append(dots);
    // an add-on (served at /addon/addon.js) can put its own cards here, such as a plan; it may load them first
    const extra = await Promise.resolve(Nexa.pro.peopleCards(admin ? settings : null, me)).catch(() => []);
    wrap.append(...(extra || []));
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
      list.append(h('div', { class: 'person' }, avatar(u), h('div', { class: 'grow' }, h('b', { 'data-uid': u.id }, u.name, u.id === me.id ? ' (you)' : ''), Nexa.crews.tags(u.id), h('div', { class: 'muted small' }, [u.title, u.email].filter(Boolean).join(' · '), u.status === 'disabled' ? ' · disabled' : '')),
        u.id !== me.id ? h('button', { class: 'btn sm', onclick: () => Nexa.apps.huddle.dm(u.id) }, icon('huddle', 14), 'Message') : null,
        u.id !== me.id && u.status !== 'disabled' ? h('button', { class: 'btn sm', title: `Start a Huddle call with ${u.name}`, onclick: () => Nexa.call.to(u.id, false) }, icon('phone', 14), 'Call') : null,
        Nexa.pro.personBadge ? Nexa.pro.personBadge(u) : null,
        roleSel,
        admin && u.id !== me.id ? h('button', { class: 'btn ghost icon sm', 'aria-label': 'More', onclick: (e) => menu(e.currentTarget, [
          (me.role === 'owner' || !['owner', 'admin'].includes(u.role)) && { label: 'Change name or title', icon: 'edit', onClick: () => editPerson(u, people) },
          u.status !== 'disabled' && (me.role === 'owner' || !['owner', 'admin'].includes(u.role)) && { label: 'Reset password', icon: 'lock', onClick: () => resetPassword(u, people) },
          u.two_step && (me.role === 'owner' || !['owner', 'admin'].includes(u.role)) && { label: 'Turn off two-step sign-in', icon: 'lock', onClick: () => twoStepReset(u, people) },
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
      const by = a.paused_by_guard ? 'paused by a safety check' : a.paused_by_admin ? 'paused by an admin' : 'paused';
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
        h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', {}, a.name, ' ', h('span', { class: 'pill' }, 'AI agent'), Nexa.pro.agentBadge ? Nexa.pro.agentBadge(a) : null),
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
    const role = h('select', { class: 'select' }, h('option', { value: 'member' }, 'Member: full access to crew chat and shared files'), h('option', { value: 'guest' }, 'Guest: only what is shared with them'), Nexa.state.user.role === 'owner' ? h('option', { value: 'admin' }, 'Admin: can manage people') : null);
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
