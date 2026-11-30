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

    wrap.append(await peopleCard(me), invitesCard(ov, me), permissionsCard(ov), await domainsCard(), await directoryCard(), await claudeCard(me),
      h('p', { class: 'muted small', style: { marginTop: '18px' } }, 'The team link, public file links, plan and the activity log are on ',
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
      h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', {}, u.name, self ? ' (you)' : ''),
        h('div', { class: 'muted small ellipsis' }, [u.title, u.email].filter(Boolean).join(' · ')),
        h('div', { class: 'muted small' }, u.status === 'disabled' ? h('span', { class: 'pill', style: { marginRight: '6px' } }, 'Turned off') : null, seen)),
      role,
      canChange ? h('button', { class: 'btn ghost icon sm', 'aria-label': `More for ${u.name}`, onclick: (e) => menu(e.currentTarget, [
        u.status !== 'disabled' && { label: 'Make a password reset link', icon: 'link', onClick: () => Nexa.resetLink(u) },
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

  // ---------- Pro: email from the organization's own domain ----------
  const PURPOSE = {
    ownership: 'Proves this workspace owns the domain',
    brevo_code: 'Lets Brevo send for the domain',
    dkim: 'Signs your mail so it is trusted (DKIM)',
    spf: 'Says Brevo may send for you (SPF). If the domain already has a "v=spf1" record, add include:spf.brevo.com to it instead of making a second one.',
    dmarc: 'Tells mail services what to do with fakes (DMARC). Keep yours if the domain already has one.',
  };
  async function domainsCard() {
    let d;
    try { d = await api.get('/api/admin/mail-domains'); } catch (e) { fail(e); return null; }
    const box = h('section', { class: 'card', style: { marginBottom: '18px' } }, h('h3', {}, icon('relay', 16), 'Email domains', !d.pro ? h('span', { class: 'pill brand', style: { marginLeft: '8px' } }, 'Pro') : null));
    const redraw = async () => { const fresh = await domainsCard(); if (fresh) box.replaceWith(fresh); };
    if (!d.pro) {
      box.append(h('p', { class: 'muted small', style: { marginTop: 0 } }, 'On Nexa Pro, people send and receive mail as name@yourcompany.com instead of a shared Nexa address. An owner can upgrade on ',
        h('a', { href: '#/people' }, 'People'), ', under Plan.'));
      return box;
    }
    if (!d.ready) {
      box.append(h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Your own domain needs Brevo for sending. Whoever runs this Nexa server adds NEXA_BREVO_API_KEY (see deploy/MAIL.md in the Nexa source).'));
      return box;
    }
    box.append(h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Add a domain your organization owns, copy the records below into its DNS (where you bought the domain, or Cloudflare), then press Check. Once it says Ready, people send as their address on it.'));
    for (const dom of d.domains) box.append(domainBlock(dom, d, redraw));
    if (d.domains.length < d.max) {
      box.append(h('button', { class: 'btn primary', onclick: async () => {
        const v = await promptBox('Add an email domain', 'Domain, like yourcompany.com', '', 'Add');
        if (!v) return;
        try { await api.post('/api/admin/mail-domains', { domain: v }); toast('Added. Now copy the records into DNS.'); redraw(); } catch (e) { fail(e); }
      } }, icon('plus', 16), 'Add a domain'));
    }
    box.append(addressesBlock(d, redraw));
    return box;
  }

  function copyBtn(text, label) {
    return h('button', { class: 'btn ghost sm', 'aria-label': label, onclick: () => { copyText(text); toast('Copied'); } }, icon('copy', 14), 'Copy');
  }

  function domainBlock(dom, d, redraw) {
    const ready = dom.status === 'verified';
    const rows = h('tbody', {});
    for (const r of dom.records) {
      const state = r.ok ? h('span', { class: 'pill brand' }, 'Found') : r.dns === true ? h('span', { class: 'pill' }, 'In DNS') : h('span', { class: 'pill' }, r.optional ? 'Recommended' : 'Missing');
      rows.append(h('tr', {},
        h('td', {}, r.type),
        h('td', { style: { textAlign: 'left' } }, h('code', {}, r.host || '@'), ' ', copyBtn(r.host || '@', `Copy the name for the ${r.purpose} record`)),
        h('td', { style: { textAlign: 'left', wordBreak: 'break-all' } }, h('code', {}, r.value), ' ', copyBtn(r.value, `Copy the value for the ${r.purpose} record`),
          h('div', { class: 'muted small' }, PURPOSE[r.purpose] || '')),
        h('td', {}, state)));
    }
    const catchSel = h('select', { class: 'select', style: { width: '200px' }, 'aria-label': `Who gets mail for unknown addresses at ${dom.domain}` },
      h('option', { value: '' }, 'Nobody (drop it)'), d.people.map((p) => h('option', { value: p.id, selected: dom.catchall && dom.catchall.id === p.id }, p.name)));
    catchSel.addEventListener('change', async () => {
      try { await api.patch('/api/admin/mail-domains/' + encodeURIComponent(dom.domain), { catchall_user: catchSel.value || null }); toast('Saved'); } catch (e) { fail(e); }
    });
    return h('div', { class: 'card', style: { margin: '12px 0', background: 'var(--bg-2)' } },
      h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
        h('b', { style: { fontSize: '16px' } }, dom.domain), h('span', { class: 'pill' + (ready ? ' brand' : '') }, ready ? 'Ready' : 'Waiting for DNS'),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn sm', onclick: async () => {
          try {
            const r = await api.post('/api/admin/mail-domains/' + encodeURIComponent(dom.domain) + '/check', {});
            toast(r.domain.status === 'verified' ? `${dom.domain} is ready` : 'Not all records are there yet. DNS changes can take up to an hour.');
            redraw();
          } catch (e) { fail(e); }
        } }, 'Check'),
        h('button', { class: 'btn ghost sm', onclick: async () => {
          if (!(await confirmBox(`Remove ${dom.domain}?`, 'People stop sending from it right away, and their addresses on it are cleared. Mail already received stays.', 'Remove', true))) return;
          try { await api.del('/api/admin/mail-domains/' + encodeURIComponent(dom.domain)); toast('Removed'); redraw(); } catch (e) { fail(e); }
        } }, 'Remove')),
      dom.checked_at ? h('p', { class: 'muted small' }, 'Last checked ' + timeAgo(dom.checked_at)) : null,
      h('h4', {}, '1. Sending: add these DNS records'),
      h('div', { class: 'perm-wrap' }, h('table', { class: 'perm-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Type'), h('th', {}, 'Name'), h('th', {}, 'Value'), h('th', {}, ''))), rows)),
      h('h4', {}, '2. Receiving: forward the domain\'s mail to Nexa'),
      dom.forward_to
        ? h('div', {},
          h('p', { class: 'small', style: { marginTop: 0 } }, 'Forward all mail for @', dom.domain, ' to ', h('code', { style: { wordBreak: 'break-all' } }, dom.forward_to), ' ', copyBtn(dom.forward_to, 'Copy the forwarding address')),
          h('p', { class: 'muted small' }, 'If the domain already has mailboxes (Google Workspace, Microsoft 365), add this as a forwarding address for everyone. If it has none, a free forwarder like Cloudflare Email Routing or ImprovMX can send all of it here; it shows you the MX records to add. Nexa gives each message to the person it was sent to.'),
          h('p', { class: 'muted small' }, dom.last_mail_at ? 'Last forwarded mail arrived ' + timeAgo(dom.last_mail_at) + '.' : 'No forwarded mail has arrived yet.'),
          h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, h('span', { class: 'small' }, 'Mail to an address nobody has goes to'), catchSel))
        : h('p', { class: 'muted small' }, 'Receiving outside mail is not set up on this server yet (see deploy/MAIL.md, Receiving).'));
  }

  // each person's address on the workspace's domains
  function addressesBlock(d, redraw) {
    if (!d.domains.length) return h('div', {});
    const list = h('div', {});
    for (const p of d.people) {
      list.append(h('div', { class: 'person' }, h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', {}, p.name), h('div', { class: 'muted small ellipsis' }, p.address || 'Sends from the shared Nexa address')),
        h('button', { class: 'btn sm', onclick: async () => {
          const guess = p.address || (p.email.split('@')[0] + '@' + d.domains[0].domain);
          const v = await promptBox(`${p.name}'s address`, 'Email address on one of your domains (leave empty to clear)', guess, 'Save');
          if (v === null || v === undefined) return;
          try { await api.put('/api/admin/mail-addresses/' + p.id, { address: v.trim() || null }); toast('Saved'); redraw(); } catch (e) { fail(e); }
        } }, p.address ? 'Change' : 'Give an address')));
    }
    return h('div', { style: { marginTop: '14px' } }, h('h4', {}, 'People\'s addresses'),
      h('p', { class: 'muted small', style: { marginTop: 0 } }, 'People whose sign-in email is on a domain get that address when it is ready. Their mail goes out from it once its domain says Ready.'), list);
  }

  // ---------- single sign-on (OpenID Connect) and directory sync (SCIM) ----------
  async function directoryCard() {
    let d;
    try { d = await api.get('/api/admin/directory'); } catch (e) { fail(e); return null; }
    const box = h('section', { class: 'card', style: { marginBottom: '18px' } }, h('h3', {}, icon('shield', 16), 'Single sign-on and directory sync', !d.pro ? h('span', { class: 'pill brand', style: { marginLeft: '8px' } }, 'Pro') : null));
    const redraw = async () => { const fresh = await directoryCard(); if (fresh) box.replaceWith(fresh); };
    const intro = 'Connect your company directory so people sign in with their work account, and are added, changed and removed here when IT changes them there. It works with any identity provider that supports OpenID Connect and SCIM 2.0. Setup steps are in deploy/DIRECTORY.md in the Nexa source.';
    if (!d.pro) {
      box.append(h('p', { class: 'muted small', style: { marginTop: 0 } }, intro + ' This is part of Nexa Pro. An owner can upgrade on ', h('a', { href: '#/people' }, 'People'), ', under Plan.'));
      if (!d.sso.configured) return box;
    } else box.append(h('p', { class: 'muted small', style: { marginTop: 0 } }, intro));
    const owner = d.can_edit && d.pro;
    const copyRow = (label, value) => h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap', margin: '6px 0' } },
      h('span', { class: 'muted small', style: { minWidth: '150px' } }, label), h('code', { style: { wordBreak: 'break-all' } }, value), copyBtn(value, 'Copy ' + label));

    // --- single sign-on ---
    const s = d.sso;
    box.append(h('h4', { style: { margin: '14px 0 4px' } }, 'Single sign-on'),
      h('p', { class: 'muted small', style: { margin: '0 0 6px' } }, s.configured
        ? `On: people with ${s.domains.map((x) => '@' + x).join(', ')} email can use Sign in with ${s.label}.${s.enforce ? ' They must use it; owners can still use their password.' : ''}${s.jit ? ' Anyone your provider lets in gets an account as a member.' : ' Only people who already have an account (or an invite) get in.'}`
        : 'Off. In your identity provider, make an OpenID Connect web app with the sign-in redirect address below, then enter its details here.'),
      copyRow('Sign-in redirect URI', s.redirect_uri), copyRow('Sign-in start address', s.sign_in_url));
    if (!s.key_ready) box.append(h('p', { class: 'muted small' }, 'Before single sign-on can be saved, whoever runs this Nexa server adds NEXA_SECRET_KEY (see deploy/DIRECTORY.md).'));
    if (owner && s.key_ready) {
      const f = (label, attrs) => h('label', { class: 'field' }, label, h('input', { class: 'input', ...attrs }));
      const check = (name, label, on) => h('label', { class: 'row', style: { gap: '8px', alignItems: 'flex-start', margin: '6px 0' } }, h('input', { type: 'checkbox', name, checked: on }), h('span', { class: 'small' }, label));
      const err = h('div', { class: 'err', role: 'alert' });
      const form = h('form', { style: { marginTop: '8px' } },
        f('Issuer address', { name: 'issuer', required: true, value: s.issuer || '', placeholder: 'https://sign-in.yourprovider.com/...' }),
        f('Client ID (application ID)', { name: 'client_id', required: true, value: s.client_id || '', autocomplete: 'off' }),
        f(s.secret_saved ? 'Client secret (leave empty to keep the saved one)' : 'Client secret', { name: 'client_secret', type: 'password', autocomplete: 'new-password', required: !s.secret_saved }),
        f('Email domains, separated by commas', { name: 'domains', required: true, value: (s.domains || []).join(', '), placeholder: 'yourcompany.com' }),
        f('Button name (optional)', { name: 'label', value: s.configured ? s.label : '', placeholder: 'your work account' }),
        check('jit', 'Give an account to anyone your provider lets in (as a member)', s.configured ? s.jit : true),
        check('enforce', 'Require it for these domains: no passwords, Google or Apple for them. Owners keep their password in case sign-on breaks.', !!s.enforce),
        err,
        h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } },
          h('button', { class: 'btn primary', type: 'submit' }, s.configured ? 'Save changes' : 'Turn on single sign-on'),
          s.configured ? h('button', { class: 'btn', type: 'button', onclick: async () => {
            if (!(await confirmBox('Turn off single sign-on?', 'The Sign in button goes away. People who have no password ask an admin for a password reset link.', 'Turn off', true))) return;
            try { await api.del('/api/admin/sso'); toast('Single sign-on is off'); redraw(); } catch (e) { fail(e); }
          } }, 'Turn off') : null));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.textContent = '';
        const btn = form.querySelector('button[type=submit]');
        btn.disabled = true;
        const v = Object.fromEntries(new FormData(form));
        try {
          const r = await api.put('/api/admin/sso', { ...v, jit: form.elements.jit.checked, enforce: form.elements.enforce.checked });
          toast(`Saved. Try Sign in with ${r.label} in a private window before you sign out.`);
          redraw();
        } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
      });
      box.append(form);
    } else if (!d.can_edit) box.append(h('p', { class: 'muted small' }, 'Only an owner can change single sign-on.'));

    // --- directory sync ---
    const c = d.scim;
    box.append(h('h4', { style: { margin: '18px 0 4px' } }, 'Directory sync (SCIM)'),
      h('p', { class: 'muted small', style: { margin: '0 0 6px' } }, c.on
        ? `On. ${c.people} ${c.people === 1 ? 'person' : 'people'} and ${c.groups.length} ${c.groups.length === 1 ? 'group' : 'groups'} came from your directory.${c.last_used_at ? ' Last sync ' + timeAgo(c.last_used_at) + '.' : ' No sync yet.'} People it adds join as members, sign in with single sign-on, and count toward your seats.`
        : 'Off. Make a token, then paste it and the address below into your identity provider’s provisioning settings.'),
      copyRow('SCIM base URL', c.base_url));
    if (owner) {
      box.append(h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', margin: '8px 0' } },
        h('button', { class: c.on ? 'btn' : 'btn primary', onclick: async () => {
          if (c.on && !(await confirmBox('Make a new token?', 'The old token stops working at once. Paste the new one into your identity provider.', 'Make new token', true))) return;
          let r;
          try { r = await api.post('/api/admin/scim/token', {}); } catch (e) { return fail(e); }
          const tokenBox = h('div', { class: 'card', style: { margin: '8px 0' } }, h('b', {}, 'Your SCIM token. Copy it now: it is shown only once.'), copyRow('Token', r.token));
          await redraw();
          const fresh = document.querySelector('.admin section .scim-token-slot');
          if (fresh) fresh.append(tokenBox);
        } }, c.on ? 'Make a new token' : 'Turn on and make a token'),
        c.on ? h('button', { class: 'btn', onclick: async () => {
          if (!(await confirmBox('Turn off directory sync?', 'Your identity provider can no longer add or change people. Everyone here keeps their account.', 'Turn off', true))) return;
          try { await api.del('/api/admin/scim/token'); toast('Directory sync is off'); redraw(); } catch (e) { fail(e); }
        } }, 'Turn off') : null));
    }
    box.append(h('div', { class: 'scim-token-slot' }));
    if (c.groups.length) {
      const sel = h('select', { class: 'input', disabled: !owner, 'aria-label': 'Group whose members are admins' },
        h('option', { value: '' }, 'No group: roles are set here'),
        c.groups.map((g) => h('option', { value: g.id, selected: g.id === c.admin_group }, `${g.name} (${g.members})`)));
      sel.addEventListener('change', async () => {
        try { await api.patch('/api/admin/scim', { admin_group: sel.value || null }); toast(sel.value ? 'Members of that group are now admins' : 'Saved'); } catch (e) { fail(e); }
      });
      box.append(h('label', { class: 'field' }, 'Members of this directory group are admins', sel),
        h('p', { class: 'muted small', style: { margin: 0 } }, 'People leaving the group go back to members. Owners are never changed.'));
    }
    if (!d.can_edit) box.append(h('p', { class: 'muted small' }, 'Only an owner can change directory sync.'));
    return box;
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
