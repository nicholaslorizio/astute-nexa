/* Admin console: for a workspace's owners and admins (an IT team). People, roles, pending invites,
   what each role may do, and a people list to download. */
'use strict';
(function () {
  const { h, clear, icon, api, toast, fail, menu, avatar, confirmBox, promptBox, timeAgo, copyText } = Nexa;

  const ROLE_INFO = {
    owner: 'Everything, always: billing, settings, and making admins and owners.',
    admin: 'Manages people: invites, roles, password reset links, turning accounts off.',
    member: 'Full use of chat, files, mail and calendar.',
    guest: 'Only what is shared with them, plus channels they are added to.',
  };
  const cap = (s) => s[0].toUpperCase() + s.slice(1);

  async function admin() {
    const view = Nexa.shell(null);
    document.title = 'Admin · Astute Nexa';
    const me = Nexa.state.user;
    const wrap = h('div', { class: 'people admin' });
    view.append(wrap);
    if (!['owner', 'admin'].includes(me.role)) {
      wrap.append(h('div', { class: 'empty' }, icon('lock', 34), 'Only owners and admins can open the admin console.'));
      return;
    }
    let ov;
    try { ov = await api.get('/api/admin/overview'); } catch (e) { return fail(e); }
    const c = ov.counts;
    wrap.append(h('div', { class: 'hello' }, h('h1', {}, 'Admin console'),
      h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } },
        h('a', { class: 'btn', href: '/api/admin/people.csv', download: 'people.csv' }, icon('download', 16), 'Download people list'),
        h('button', { class: 'btn primary', onclick: () => Nexa.invitePerson(() => admin()) }, icon('plus', 16), 'Invite by email'))),
      h('div', { class: 'admin-stats' },
        stat(c.active, 'active'), stat(c.owner, c.owner === 1 ? 'owner' : 'owners'), stat(c.admin, c.admin === 1 ? 'admin' : 'admins'),
        stat(c.member, c.member === 1 ? 'member' : 'members'), stat(c.guest, c.guest === 1 ? 'guest' : 'guests'),
        c.disabled ? stat(c.disabled, 'turned off') : null, ov.invites.length ? stat(ov.invites.length, ov.invites.length === 1 ? 'invite waiting' : 'invites waiting') : null));

    wrap.append(await peopleCard(me), await twoStepCard(), invitesCard(ov, me), permissionsCard(ov), ...(await Promise.resolve(Nexa.pro.adminCards ? Nexa.pro.adminCards(me) : []).catch(() => [])), await claudeCard(me),
      h('p', { class: 'muted small', style: { marginTop: '18px' } }, 'The join link, public file links, plan and the activity log are on ',
        h('a', { href: '#/people' }, 'People'), '. Every change here is written to the activity log.'));
  }

  function stat(n, label) { return h('div', { class: 'admin-stat' }, h('b', {}, String(n)), h('span', { class: 'muted small' }, label)); }

  // ---------- people: search, filter, change role, turn off, remove ----------
  async function peopleCard(me) {
    const list = h('div', {});
    const q = h('input', { class: 'input', type: 'search', placeholder: 'Search by name or email', 'aria-label': 'Search people', style: { flex: '1', minWidth: '180px' } });
    const roleF = h('select', { class: 'select', 'aria-label': 'Role', style: { width: '140px' } }, h('option', { value: '' }, 'All roles'), ['owner', 'admin', 'member', 'guest'].map((r) => h('option', { value: r }, cap(r) + 's')));
    const statusF = h('select', { class: 'select', 'aria-label': 'Status', style: { width: '140px' } }, h('option', { value: '' }, 'Any status'), h('option', { value: 'active' }, 'Active'), h('option', { value: 'disabled' }, 'Turned off'));
    let users = [];
    const draw = () => {
      clear(list);
      const lq = q.value.trim().toLowerCase();
      const rows = users.filter((u) => (!lq || (u.name + ' ' + u.email + ' ' + (u.title || '')).toLowerCase().includes(lq)) && (!roleF.value || u.role === roleF.value) && (!statusF.value || u.status === statusF.value));
      if (!rows.length) list.append(h('p', { class: 'muted small', style: { padding: '8px 12px' } }, 'Nobody matches.'));
      for (const u of rows) list.append(personRow(u, me, reload));
    };
    const reload = async () => {
      try { users = (await api.get('/api/users')).users; Nexa.state.users = users; } catch (e) { fail(e); }
      draw();
    };
    for (const el of [q, roleF, statusF]) el.addEventListener('input', draw);
    await reload();
    return h('section', { class: 'card', style: { marginBottom: '18px' } },
      h('h3', {}, icon('people', 16), 'People'),
      h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } }, q, roleF, statusF),
      list);
  }

  function personRow(u, me, reload) {
    const self = u.id === me.id;
    // Only owners can make or change admins and owners; the server checks this too.
    const canChange = !self && (me.role === 'owner' || !['owner', 'admin'].includes(u.role));
    const choices = me.role === 'owner' ? ['owner', 'admin', 'member', 'guest'] : ['member', 'guest'];
    const role = canChange
      ? h('select', { class: 'select', style: { width: '120px' }, 'aria-label': `Role for ${u.name}` }, (choices.includes(u.role) ? choices : [u.role, ...choices]).map((x) => h('option', { value: x, selected: u.role === x }, cap(x))))
      : h('span', { class: 'pill' }, cap(u.role));
    if (role.tagName === 'SELECT') role.addEventListener('change', async () => {
      const to = role.value;
      if ((to === 'owner' || to === 'admin') && !(await confirmBox(`Make ${u.name} ${to === 'owner' ? 'an owner' : 'an admin'}?`, ROLE_INFO[to], 'Change role'))) { role.value = u.role; return; }
      if (await Nexa.changePerson(u, { role: to })) { toast(`${u.name} is now ${to === 'admin' || to === 'owner' ? 'an' : 'a'} ${to}`); u.role = to; } else role.value = u.role;
    });
    const seen = u.last_login ? 'Signed in ' + timeAgo(u.last_login) : 'Never signed in';
    return h('div', { class: 'person' }, avatar(u),
      h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', { 'data-uid': u.id }, u.name, self ? ' (you)' : ''),
        h('div', { class: 'muted small ellipsis' }, [u.title, u.email].filter(Boolean).join(' · ')),
        h('div', { class: 'muted small' }, u.status === 'disabled' ? h('span', { class: 'pill', style: { marginRight: '6px' } }, 'Turned off') : null, u.two_step ? h('span', { class: 'pill', style: { marginRight: '6px' } }, 'Two-step on') : null, seen,
          self ? h('button', { class: 'btn sm ghost', type: 'button', style: { marginLeft: '6px' }, onclick: () => Nexa.twoStepPanel(reload) }, icon('lock', 14), u.two_step ? 'Your two-step sign-in' : 'Turn on your two-step sign-in') : null)),
      role,
      canChange ? h('button', { class: 'btn ghost icon sm', 'aria-label': `More for ${u.name}`, onclick: (e) => menu(e.currentTarget, [
        { label: 'Change name or title', icon: 'edit', onClick: () => Nexa.editPerson(u, reload) },
        u.status !== 'disabled' && { label: 'Make a password reset link', icon: 'link', onClick: () => Nexa.resetLink(u) },
        u.status !== 'disabled' && { label: 'Make them set a new password', icon: 'lock', onClick: () => Nexa.newPassword(u, reload) },
        u.two_step && { label: 'Turn off two-step sign-in', icon: 'lock', onClick: () => Nexa.twoStepReset(u, reload) },
        { label: u.status === 'disabled' ? 'Turn account back on' : 'Turn off account (signs them out)', danger: u.status !== 'disabled', onClick: async () => {
          if (await Nexa.changePerson(u, { status: u.status === 'disabled' ? 'active' : 'disabled' })) { toast(u.status === 'disabled' ? `${u.name} can sign in again` : `${u.name} is signed out and can't sign in`); reload(); }
        } },
        { label: 'Remove from workspace', danger: true, onClick: async () => {
          if (!(await confirmBox(`Remove ${u.name}?`, `${u.name}'s account, files, mail and calendar events are deleted for good. Files of other people inside their folders move to those people's own files. Their past chat messages stay, shown as from a former member.`, 'Remove', true))) return;
          try { await api.del('/api/users/' + u.id); toast(`${u.name} was removed`); reload(); } catch (e2) { fail(e2); }
        } }].filter(Boolean)) }, icon('more', 16)) : h('span', { style: { width: '32px' } }));
  }

  // ---------- invites that nobody has used yet ----------
  function invitesCard(ov, me) {
    const box = h('section', { class: 'card', style: { marginBottom: '18px' } }, h('h3', {}, icon('link', 16), 'Invites waiting'));
    if (!ov.invites.length) { box.append(h('p', { class: 'muted small', style: { margin: 0 } }, 'No invites are waiting. Invite links work once and expire after 7 days.')); return box; }
    for (const inv of ov.invites) {
      const can = inv.role !== 'admin' || me.role === 'owner';
      box.append(h('div', { class: 'person' }, h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', {}, inv.email),
        h('div', { class: 'muted small' }, `${cap(inv.role)} · invited ${timeAgo(inv.created_at)}${inv.invited_by ? ' by ' + inv.invited_by : ''} · expires ${new Date(inv.expires_at).toLocaleDateString()}`)),
        can ? h('button', { class: 'btn sm', onclick: async (e) => {
          if (!(await confirmBox(`Cancel the invite to ${inv.email}?`, 'Their link stops working right away. You can invite them again later.', 'Cancel invite', true))) return;
          try { await api.del('/api/admin/invites/' + inv.id); toast('Invite cancelled'); e.target.closest('.person').remove(); } catch (e2) { fail(e2); }
        } }, 'Cancel invite') : null));
    }
    return box;
  }

  // ---------- what each role may do ----------
  function permissionsCard(ov) {
    let matrix = ov.matrix;
    const edit = ov.can_edit;
    const head = h('tr', {}, h('th', { scope: 'col' }, 'Permission'), h('th', { scope: 'col' }, 'Owner'), ov.roles.map((r) => h('th', { scope: 'col' }, cap(r))));
    const body = h('tbody', {});
    for (const p of ov.permissions) {
      body.append(h('tr', {}, h('th', { scope: 'row' }, h('div', {}, p.label), h('div', { class: 'muted small' }, p.help)),
        h('td', {}, h('input', { type: 'checkbox', checked: true, disabled: true, 'aria-label': `Owners: ${p.label}`, title: 'Owners can always do everything' })),
        ov.roles.map((r) => {
          const box = h('input', { type: 'checkbox', checked: !!matrix[p.key][r], disabled: !edit, 'aria-label': `${cap(r)}s: ${p.label}` });
          box.addEventListener('change', async () => {
            try { matrix = (await api.patch('/api/admin/permissions', { matrix: { [p.key]: { [r]: box.checked } } })).matrix; toast('Saved'); } catch (e) { fail(e); box.checked = !box.checked; }
          });
          return h('td', {}, box);
        })));
    }
    return h('section', { class: 'card', style: { marginBottom: '18px' } },
      h('h3', {}, icon('shield', 16), 'Roles and permissions'),
      h('p', { class: 'muted small', style: { marginTop: 0 } }, edit ? 'Tick what each role may do. Changes apply right away, to everyone with that role.' : 'Only an owner can change these.'),
      h('div', { class: 'perm-wrap' }, h('table', { class: 'perm-table' }, h('thead', {}, head), body)),
      h('div', { class: 'role-info' }, Object.entries(ROLE_INFO).map(([r, t]) => h('div', { class: 'small' }, h('b', {}, cap(r) + ': '), h('span', { class: 'muted' }, t)))));
  }

  // ---------- two-step sign-in for everyone ----------
  async function twoStepCard() {
    let t;
    try { t = await api.get('/api/settings/two-step'); } catch { return null; }
    const box = h('input', { type: 'checkbox', checked: t.required, disabled: t.required && !t.can_turn_off, 'aria-label': 'Require two-step sign-in' });
    box.addEventListener('change', async () => {
      if (box.checked && !(await confirmBox('Require two-step sign-in for everyone?', `${t.without} ${t.without === 1 ? 'person doesn’t' : 'people don’t'} have it on yet. The next time they open Nexa, they turn it on before they can do anything else. People who sign in with Google, Apple or your company’s sign-in do their second step there. AI agents keep working.`, 'Require it'))) { box.checked = false; return; }
      try { await api.put('/api/settings/two-step', { required: box.checked }); toast(box.checked ? 'Two-step sign-in is required' : 'Two-step sign-in is up to each person'); admin(); } catch (e) { fail(e); box.checked = !box.checked; }
    });
    return h('section', { class: 'card', style: { marginBottom: '18px' } },
      h('h3', {}, icon('lock', 16), 'Two-step sign-in for everyone', h('span', { class: 'grow' }), h('label', { class: 'check small' }, box, 'Required')),
      h('p', { class: 'muted small', style: { margin: 0 } }, t.required
        ? `Everyone signs in with a code from an authenticator app. ${t.without ? `${t.without} ${t.without === 1 ? 'person is' : 'people are'} still to turn it on, and can do nothing else until they do.` : 'Everyone has it on.'}${t.can_turn_off ? '' : ' Only an owner can stop requiring it.'}`
        : `Off: each person chooses. ${t.without} ${t.without === 1 ? 'person signs' : 'people sign'} in with a password alone. Someone who lost their phone and backup codes can have it turned off from the people list.`));
  }

  // ---------- AI assistants (MCP) and call notes: workspace switches ----------
  async function claudeCard(me) {
    let c;
    try { c = await api.get('/api/admin/claude'); } catch (e) { fail(e); return null; }
    const box = h('section', { class: 'card', style: { marginBottom: '18px' } }, h('h3', {}, icon('sparkle', 16), 'AI assistants and call notes'));
    const owner = c.can_edit;
    const toggle = (label, text, on, save) => {
      const input = h('input', { type: 'checkbox', checked: on, disabled: !owner, 'aria-label': label });
      input.addEventListener('change', async () => {
        if (!input.checked && !(await confirmBox(`Turn off ${label.toLowerCase()}?`, text, 'Turn off', true))) { input.checked = true; return; }
        try { await save(input.checked); toast(input.checked ? 'Turned on' : 'Turned off'); } catch (e) { fail(e); input.checked = !input.checked; }
      });
      return h('label', { class: 'person', style: { cursor: owner ? 'pointer' : 'default' } }, input, h('div', { class: 'grow' }, h('b', {}, label)));
    };
    box.append(
      h('p', { class: 'muted small', style: { marginTop: 0 } }, `People bring their own AI assistant (Claude, ChatGPT or another MCP app) to this workspace from Connect an AI assistant in their account menu. Each one works as its own AI agent account, listed on the People page, where its person or an admin can pause or remove it. An agent can only see and do what its person can, and its changes to existing files wait as suggestions until someone accepts them. ${c.agents ?? c.people} AI ${(c.agents ?? c.people) === 1 ? 'agent is' : 'agents are'} on; ${c.suggestions_open} ${c.suggestions_open === 1 ? 'suggestion is' : 'suggestions are'} waiting in files.`),
      toggle('AI assistant connections', 'Every AI assistant connection stops working right away. People keep their keys and can use them again when you turn this back on.', c.on, (on) => api.patch('/api/admin/claude', { on })),
      c.call_notes === null ? null : toggle('Call notes', 'Notes in calls going on now stop, and nobody can turn them on. Notes already taken stay readable.', c.call_notes, (on) => api.patch('/api/admin/call-notes', { on })),
      h('p', { class: 'muted small' }, 'Which roles may connect an AI assistant or take call notes is set in Roles and permissions above.'),
      owner ? h('button', { class: 'btn', onclick: async () => {
        if (!(await confirmBox('Disconnect everyone\'s AI assistants?', 'Every key and connection in this workspace stops working for good. People can connect again.', 'Disconnect everyone', true))) return;
        try { await api.patch('/api/admin/claude', { disconnect_all: true }); toast('Everyone is disconnected'); admin(); } catch (e) { fail(e); }
      } }, 'Disconnect everyone') : h('p', { class: 'muted small' }, 'Only an owner can change these.'));
    return box;
  }

  Nexa.admin = admin;
  Nexa.Router.add('/admin', () => { admin(); });
})();
