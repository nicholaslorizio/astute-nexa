/* Crews: groups of people with a color tag, an @handle that reaches all of them, an always-open Huddle room and an
   invite link the owner can share. Also each person's status (online, busy, away, appear offline). */
'use strict';
(function () {
  const { h, api, icon, toast, fail, modal, confirmBox, copyText, avatar, clear } = Nexa;
  const S = Nexa.state;
  const COLOR_NAMES = { blue: 'Blue', teal: 'Teal', green: 'Green', amber: 'Amber', orange: 'Orange', red: 'Red', pink: 'Pink', purple: 'Purple' };
  const STATUS = [['', 'Automatic'], ['busy', 'Busy'], ['away', 'Away'], ['offline', 'Appear offline']];

  const byId = (id) => S.crews.find((c) => c.id === id);
  const crewsOf = (uid) => S.crews.filter((c) => c.member_ids.includes(uid));
  const isGuest = () => !S.user || S.user.role === 'guest';

  async function load() {
    if (isGuest()) { S.crews = []; return S.crews; }
    try { S.crews = (await api.get('/api/crews')).crews; } catch { S.crews = S.crews || []; }
    repaint();
    return S.crews;
  }
  const tag = (c, small) => h('span', { class: 'crew-tag' + (small ? ' sm' : ''), 'data-color': c.color, title: `${c.name} crew · @${c.handle}` }, h('i'), c.name);
  // the colored tags shown next to a person's name, up to two and a count for the rest
  function paintTags(el) {
    const list = crewsOf(el.dataset.crewTags);
    clear(el).append(...list.slice(0, 2).map((c) => tag(c, true)));
    if (list.length > 2) el.append(h('span', { class: 'crew-tag sm more', title: list.slice(2).map((c) => c.name).join(', ') }, '+' + (list.length - 2)));
    el.hidden = !list.length;
  }
  function tags(uid) { const el = h('span', { class: 'crew-tags', 'data-crew-tags': uid }); paintTags(el); return el; }
  function repaint() { document.querySelectorAll('[data-crew-tags]').forEach(paintTags); }

  Nexa.rt.on('crews.changed', () => load());
  Nexa.rt.on('hello', () => { if (!S.crews.length) load(); });
  // someone wrote @crew and you are in it
  Nexa.rt.on('mention', (m) => {
    const where = m.where || (m.channel_name ? '#' + m.channel_name : 'a message');
    toast(`${m.from} mentioned @${m.crew.handle} in ${where}`);
  });

  // ---------- your status ----------
  async function setStatus(choice) {
    try { await api.put('/api/me/presence', { choice }); S.myStatus = choice; toast(choice === 'offline' ? 'You appear offline' : choice ? `You show as ${choice}` : 'Your status is automatic'); } catch (e) { fail(e); }
  }
  // one item in the account menu, which opens the four choices
  const statusItem = (anchor) => (isGuest() || S.dotsOff ? null : { label: 'Your status', icon: 'people', hint: (STATUS.find(([v]) => v === S.myStatus) || STATUS[0])[1],
    onClick: () => Nexa.menu(anchor, [{ label: 'Your status', header: true },
      ...STATUS.map(([v, label]) => ({ label, hint: S.myStatus === v ? '✓' : '', onClick: () => setStatus(v) }))]) });

  // ---------- People page ----------
  function editCrew(crew, done) {
    const name = h('input', { class: 'input', value: crew ? crew.name : '', maxlength: '40', placeholder: 'e.g. Design or Night shift' });
    const handle = h('span', { class: 'muted small' });
    const showHandle = () => { const v = name.value.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30); handle.textContent = v ? `People reach everyone in it with @${v}` : ''; };
    name.addEventListener('input', showHandle); showHandle();
    let color = crew ? crew.color : Object.keys(COLOR_NAMES)[S.crews.length % 8];
    const swatches = h('div', { class: 'row crew-swatches', role: 'radiogroup', 'aria-label': 'Color' }, Object.entries(COLOR_NAMES).map(([k, label]) => {
      const b = h('button', { type: 'button', class: 'crew-swatch' + (k === color ? ' on' : ''), 'data-color': k, role: 'radio', 'aria-checked': String(k === color), 'aria-label': label, title: label,
        onclick: () => { color = k; swatches.querySelectorAll('.crew-swatch').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); }); } });
      return b;
    }));
    const people = S.users.filter((u) => u.role !== 'guest' && u.status !== 'disabled');
    const picked = new Set(crew ? crew.member_ids : [S.user.id]);
    const boxes = h('div', { class: 'col', style: { maxHeight: '260px', overflow: 'auto', gap: '2px' } }, people.map((u) => h('label', { class: 'person check' },
      h('input', { type: 'checkbox', checked: picked.has(u.id), onchange: (e) => (e.target.checked ? picked.add(u.id) : picked.delete(u.id)) }), avatar(u, 'sm'), h('div', {}, u.name, h('div', { class: 'muted small' }, u.email)))));
    modal({ title: crew ? `Edit ${crew.name}` : 'New crew',
      body: [h('label', { class: 'field' }, 'Name', name, handle), h('div', { class: 'field' }, 'Color', swatches), h('div', { class: 'field' }, 'Who is in it', boxes)],
      actions: [{ label: 'Cancel' }, { label: crew ? 'Save' : 'Make crew', kind: 'primary', onClick: async () => {
        const body = { name: name.value, color, member_ids: [...picked] };
        try { crew ? await api.patch('/api/crews/' + crew.id, body) : await api.post('/api/crews', body); } catch (e) { fail(e); return false; }
        toast(crew ? 'Crew saved' : 'Crew made, with its own room in Huddle');
        await load(); done && done();
      } }] });
  }

  function linkRow(c, done) {
    const url = location.origin + (S.linkBase || '') + '/#/crew/' + c.link.token;
    const toggle = h('input', { type: 'checkbox', checked: c.link.enabled });
    toggle.addEventListener('change', async () => {
      try { await api.patch(`/api/crews/${c.id}/link`, { enabled: toggle.checked }); toast(toggle.checked ? 'Invite link is on' : 'Invite link is off'); await load(); done(); } catch (e) { fail(e); toggle.checked = !toggle.checked; }
    });
    return h('div', { class: 'crew-link' },
      h('label', { class: 'check small' }, toggle, 'Invite link'),
      c.link.enabled && c.link.token ? [
        h('input', { class: 'input', readonly: true, value: url }),
        h('button', { class: 'btn sm', onclick: () => copyText(url) }, icon('copy', 14), 'Copy'),
        h('button', { class: 'btn sm', title: 'Make a new link and turn off the old one', onclick: async () => {
          if (!(await confirmBox(`Make a new link for ${c.name}?`, 'The old link stops working right away.', 'Make new link'))) return;
          try { await api.patch(`/api/crews/${c.id}/link`, { enabled: true, reset: true }); await load(); done(); } catch (e) { fail(e); }
        } }, 'Reset'),
      ] : h('span', { class: 'muted small' }, 'Anyone with the link joins the workspace as a member and lands in this crew. It never makes anyone an admin.'));
  }

  // the Crews card: each crew with its color, its people and their status dots, and its room
  function card() {
    const box = h('div', {});
    const sec = h('section', { class: 'card', style: { marginBottom: '18px' } });
    const draw = async () => {
      let r;
      try { r = await api.get('/api/crews'); } catch { sec.hidden = true; return; }
      S.crews = r.crews; repaint();
      clear(sec).append(h('h3', {}, icon('people', 16), 'Crews', h('span', { class: 'grow' }),
        r.can_manage ? h('button', { class: 'btn sm', onclick: () => editCrew(null, draw) }, icon('plus', 14), 'New crew') : null));
      clear(box);
      if (!r.crews.length) box.append(h('p', { class: 'muted small', style: { margin: 0 } }, r.can_manage
        ? 'Group people into crews, such as Design or Night shift. Each crew gets a color tag, an @handle that reaches everyone in it, and a room in Huddle that is always open.'
        : 'No crews yet. An owner or admin can make them.'));
      for (const c of r.crews) {
        const people = c.member_ids.map((id) => Nexa.userById(id)).filter(Boolean);
        box.append(h('div', { class: 'crew' },
          h('div', { class: 'row', style: { gap: '8px' } }, tag(c), h('span', { class: 'muted small' }, '@' + c.handle, ` · ${people.length} ${people.length === 1 ? 'person' : 'people'}`), h('span', { class: 'grow' }),
            c.channel_id && c.member_ids.includes(S.user.id) ? h('a', { class: 'btn sm', href: '#/huddle/' + c.channel_id }, icon('huddle', 14), 'Open room') : null,
            r.can_manage ? h('button', { class: 'btn ghost icon sm', 'aria-label': `Edit ${c.name}`, onclick: () => editCrew(c, draw) }, icon('edit', 15)) : null,
            r.can_manage ? h('button', { class: 'btn ghost icon sm', 'aria-label': `Delete ${c.name}`, onclick: async () => {
              if (!(await confirmBox(`Delete the ${c.name} crew?`, 'Its tag and @handle go away. Its room in Huddle is archived, with what people wrote there kept.', 'Delete', true))) return;
              try { await api.del('/api/crews/' + c.id); await load(); draw(); } catch (e) { fail(e); }
            } }, icon('trash', 15)) : null),
          h('div', { class: 'crew-people' }, people.length ? people.map((u) => h('span', { class: 'row', style: { gap: '6px' } }, avatar(u), h('span', { class: 'small' }, u.name)))
            : h('span', { class: 'muted small' }, 'Nobody yet')),
          c.link ? linkRow(c, draw) : null));
      }
      sec.append(box);
    };
    draw();
    return sec;
  }

  // owner only: status dots on or off for the whole workspace
  function dotsCard(settings) {
    if (!settings || S.user.role !== 'owner') return null;
    const t = h('input', { type: 'checkbox', checked: settings.status_dots !== false });
    t.addEventListener('change', async () => { try { await api.patch('/api/settings', { status_dots: t.checked }); toast(t.checked ? 'Status dots are on' : 'Status dots are off for everyone'); } catch (e) { fail(e); t.checked = !t.checked; } });
    return h('section', { class: 'card', style: { marginBottom: '18px' } },
      h('h3', {}, icon('people', 16), 'Status dots', h('span', { class: 'grow' }), h('label', { class: 'check small' }, t, 'On')),
      h('p', { class: 'muted small', style: { margin: 0 } }, 'Shows who is online, busy or away. Each person can still choose to appear offline. Turn this off and nobody sees anyone’s status.'));
  }

  // ---------- the invite link ----------
  // signed out: make an account (or sign in, then come back here)
  async function joinScreen(token) {
    let info;
    try { info = await api.get('/api/crew-join/' + encodeURIComponent(token)); } catch (e) { return Nexa.auth.dead(e.message); }
    try { sessionStorage.setItem('nexa_crew', token); } catch { /* storage blocked */ }
    return Nexa.auth.crewJoin(token, info);
  }
  // signed in: one button joins the crew
  async function joinHere(token) {
    try { sessionStorage.removeItem('nexa_crew'); } catch { /* storage blocked */ }
    const view = Nexa.shell(null);
    let info;
    try { info = await api.get('/api/crew-join/' + encodeURIComponent(token)); } catch (e) { view.append(h('div', { class: 'empty' }, e.message)); return; }
    if (info.in_crew) { toast(`You're already in ${info.crew.name}`); return Nexa.router.go('#/people'); }
    const go = h('button', { class: 'btn primary', onclick: async () => {
      go.disabled = true;
      try { const r = await api.post('/api/crew-join/' + encodeURIComponent(token), {}); await load(); toast(`You joined ${info.crew.name}`); Nexa.router.go(r.channel_id ? '#/huddle/' + r.channel_id : '#/people'); } catch (e) { fail(e); go.disabled = false; }
    } }, `Join ${info.crew.name}`);
    view.append(h('div', { class: 'people' }, h('section', { class: 'card', style: { maxWidth: '460px', margin: '40px auto' } },
      h('h3', {}, tag({ ...info.crew, name: info.crew.name })), h('p', {}, `You were invited to the ${info.crew.name} crew in ${info.workspace}. You'll get its tag, its @${info.crew.handle} mentions and its room in Huddle.`),
      h('div', { class: 'row', style: { gap: '8px' } }, go, h('a', { class: 'btn', href: '#/home' }, 'Not now')))));
  }

  Nexa.crews = { load, tags, tag, byId, crewsOf, card, dotsCard, statusItem, setStatus, joinScreen, joinHere, COLOR_NAMES };
})();
