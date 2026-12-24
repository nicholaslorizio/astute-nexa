/* Sign-up, sign-in, join link and invite screens. */
'use strict';
(function () {
  const { h, icon, logo, api, APPS, clear, toast } = Nexa;

  function hero() {
    return h('div', { class: 'auth-hero' },
      h('div', { class: 'row auth-logo', style: { gap: '12px' } }, logo(40), h('b', { style: { fontSize: '20px' } }, 'Astute Nexa')),
      h('div', {},
        h('h1', {}, 'Business Operations Platform (BOP).', h('br'), 'One sign-in.'),
        h('p', {}, 'Docs, sheets, slides, chat, video calls, mail, calendar and files that work together. All in the cloud, private by default, and ready when you sign in.'),
        h('div', { class: 'app-dots' }, APPS.map((a) => h('span', {}, h('i', { style: { background: a.color } }), a.name)))),
      h('div', { class: 'muted small', style: { color: '#8D95C2' } }, 'Opens your .docx, .xlsx and .pptx files.'));
  }
  function frame(card) {
    const root = clear(document.getElementById('app'));
    root.append(h('div', { class: 'auth' }, hero(), h('div', { class: 'auth-card' }, h('div', { class: 'auth-brand' }, logo(36), h('span', {}, 'Astute Nexa')), card,
      Nexa.state.cloud ? h('p', { class: 'auth-foot' }, h('a', { href: '/cloud/contact.html' }, 'Contact')) : null)));
    setTimeout(() => { const i = root.querySelector('.auth-card input'); if (i) i.focus(); }, 30);
  }
  const field = (label, attrs) => h('label', { class: 'field' }, label, h('input', { class: 'input', required: true, ...attrs }));
  function pwField(label = 'Password') {
    const input = h('input', { class: 'input', type: 'password', name: 'password', required: true, minlength: '12', autocomplete: 'new-password', placeholder: 'At least 12 characters' });
    const meter = h('div', { style: { height: '4px', borderRadius: '4px', background: 'var(--bg-4)', overflow: 'hidden' } }, h('i', { style: { display: 'block', height: '100%', width: '0', transition: 'width .2s, background .2s' } }));
    const hint = h('span', { class: 'muted small' }, 'Use letters plus a number or symbol.');
    input.addEventListener('input', () => {
      const v = input.value;
      let s = 0; if (v.length >= 12) s++; if (v.length >= 16) s++; if (/[a-z]/i.test(v) && /[\d\W_]/.test(v)) s++; if (/[A-Z]/.test(v) && /[a-z]/.test(v)) s++;
      const bar = meter.firstChild;
      bar.style.width = (s / 4 * 100) + '%';
      bar.style.background = s <= 1 ? 'var(--bad)' : s === 2 ? 'var(--warn)' : 'var(--ok)';
    });
    const toggle = h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; toggle.textContent = input.type === 'password' ? 'Show' : 'Hide'; } }, 'Show');
    return h('label', { class: 'field' }, h('span', { class: 'row' }, label, h('span', { class: 'grow' }), toggle), input, meter, hint);
  }
  // Google and Apple buttons appear only when the server has them switched on.
  const SSO_NAMES = { google: 'Continue with Google', apple: 'Continue with Apple' };
  // The workspace's own single sign-on (OpenID Connect), when an owner has set it up.
  function ssoButtons(extra) {
    const list = (Nexa.state.sso || []).filter((p) => SSO_NAMES[p]);
    const ws = Nexa.state.workspaceSso;
    if (!list.length && !ws) return null;
    const q = new URLSearchParams(extra || {}).toString();
    const wsQ = extra && extra.invite ? '?' + new URLSearchParams({ invite: extra.invite }).toString() : '';
    return h('div', { class: 'col', style: { gap: '8px' } },
      ws ? h('a', { class: 'btn primary big', href: ws.start + wsQ }, `Sign in with ${ws.label}`) : null,
      list.map((p) => h('a', { class: 'btn big', href: `/sso/${p}/start${q ? '?' + q : ''}` }, SSO_NAMES[p])),
      h('p', { class: 'muted small', style: { textAlign: 'center', margin: '2px 0' } },
        ws && ws.required ? `People with ${ws.domains.map((d) => '@' + d).join(', ')} email sign in with ${ws.label}. Others use their email.` : 'or use your email'));
  }
  const otherWorkspace = () => (Nexa.state.cloud ? h('p', { class: 'auth-foot' }, h('a', { href: '/w/' }, 'Open a different workspace')) : null);
  function submitter(form, fn) {
    const err = h('div', { class: 'err', role: 'alert' });
    const btn = form.querySelector('button[type=submit]');
    btn.before(err);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      btn.disabled = true;
      const data = Object.fromEntries(new FormData(form));
      try { await fn(data); } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    });
  }

  Nexa.auth = {
    setup() {
      const form = h('form', {},
        field('Your name', { name: 'name', autocomplete: 'name', placeholder: 'Alex Rivera' }),
        field('Work email', { name: 'email', type: 'email', autocomplete: 'email', placeholder: 'you@company.com' }),
        pwField(),
        h('details', {}, h('summary', { class: 'muted small', style: { cursor: 'pointer' } }, 'More options'),
          h('div', { class: 'col', style: { marginTop: '10px' } },
            h('label', { class: 'field' }, 'Crew or company name', h('input', { class: 'input', name: 'workspace', placeholder: 'Defaults to your name' })),
            h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'sample', checked: true }), 'Add a sample doc, budget and deck'))),
        h('button', { class: 'btn primary big', type: 'submit' }, 'Create my workspace'));
      submitter(form, async (d) => {
        const workspace = (d.workspace || '').trim() || (d.name.trim().split(/\s+/)[0] + '’s crew');
        await api.post('/api/setup', { name: d.name, email: d.email, password: d.password, workspace, sampleContent: !!d.sample });
        location.hash = '#/home';
        await Nexa.boot(true);
      });
      frame([h('span', { class: 'pill brand' }, icon('sparkle', 14), 'Free while in early access'),
        h('h2', { style: { marginTop: '14px' } }, 'Create your workspace'),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Three fields and you’re in. You’ll be the owner, and you can invite your crew with one link.'),
        form,
        h('p', { class: 'auth-foot' }, 'Your data stays on this server. Nothing is sent to Astute.')]);
    },
    login() {
      const form = h('form', {},
        field('Email', { name: 'email', type: 'email', autocomplete: 'username' }),
        h('label', { class: 'field' }, 'Password', h('input', { class: 'input', type: 'password', name: 'password', required: true, autocomplete: 'current-password' })),
        h('button', { class: 'btn primary big', type: 'submit' }, 'Sign in'));
      submitter(form, async (d) => {
        const r = await api.post('/api/login', d);
        if (r && r.twoStep) return this.twoStep(r.ticket, r.methods);
        await Nexa.boot(true);
      });
      const forgot = Nexa.state.forgotByEmail
        ? h('p', { class: 'auth-foot', style: { marginTop: 0 } }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); this.forgot(form.email.value); } }, 'Forgot your password?'))
        : h('p', { class: 'auth-foot', style: { marginTop: 0 } }, 'Forgot your password? Ask an owner or admin of this workspace to reset it.');
      frame([h('h2', {}, 'Welcome back'), h('p', { class: 'muted', style: { margin: 0 } }, `Sign in to ${Nexa.state.workspace}.`), ssoButtons(), form,
        h('p', { class: 'auth-foot' }, 'New here? Ask your admin for the join link, or for an invite.'), forgot, otherWorkspace()]);
    },
    // the second step: a yes from their phone, the 6-digit code from their authenticator app, a code by email, or a backup code.
    // ticket is null after a Google or Apple sign-in: the server keeps it in a cookie for this browser.
    twoStep(ticket, methods) {
      const m = methods || { app: true, phone: false };
      const send = (body) => api.post('/api/login/two-step', ticket ? { ticket, ...body } : body);
      const signedIn = async (r) => {
        if (location.hash === '#/two-step') location.hash = '#/home';
        await Nexa.boot(true);
        // signed in with a backup code: say how many are left, and when to make new ones
        if (r && typeof r.backupLeft === 'number') toast(r.backupLeft <= 3
          ? `${r.backupLeft} backup ${r.backupLeft === 1 ? 'code' : 'codes'} left. Make new ones in Profile and password.`
          : `Signed in with a backup code. ${r.backupLeft} left.`);
      };
      const form = h('form', {},
        h('label', { class: 'field' }, m.app ? 'Code' : 'Backup code', h('input', { class: 'input', name: 'code', required: true, autocomplete: 'one-time-code', inputmode: m.app ? 'numeric' : 'text', maxlength: '12', placeholder: m.app ? '123456' : 'xxxxx-xxxxx', style: { fontSize: '20px', letterSpacing: '.2em', textAlign: 'center' } })),
        h('button', { class: m.phone ? 'btn big' : 'btn primary big', type: 'submit' }, 'Sign in'));
      submitter(form, async (d) => signedIn(await send({ code: d.code })));

      // this browser is itself a phone that approves this person's sign-ins: it can be the second step
      const mine = Nexa.thisPhone.keys();
      const here = async (btn) => {
        btn.disabled = true;
        for (const p of mine) {
          try { return await signedIn(await send({ device: p.key })); } catch (e) { if (e.status !== 401 || /too long/.test(e.message)) { toast(e.message); break; } }
        }
        btn.disabled = false;
        toast('This device can’t approve sign-ins for this account. Use your phone or a code.');
      };
      // ask the phone, show the number to tap there, and wait for its answer
      const phoneBox = h('div', { class: 'col', style: { gap: '10px' } });
      let waiting = 0;
      const askPhone = async () => {
        const run = ++waiting;
        let r;
        try { r = await api.post('/api/login/two-step/ask', ticket ? { ticket } : {}); } catch (e) { clear(phoneBox).append(h('p', { class: 'err' }, e.message)); return; }
        clear(phoneBox).append(
          h('p', { style: { margin: 0 } }, 'Open Astute Nexa on your phone and tap this number:'),
          h('div', { style: { fontSize: '44px', fontWeight: 700, textAlign: 'center', letterSpacing: '.05em' } }, String(r.number)),
          h('p', { class: 'muted small', style: { margin: 0 } }, 'The question shows when Nexa is open on your phone. If it was already open, it shows within a few seconds.'));
        const until = Date.now() + r.expiresInSeconds * 1000;
        while (run === waiting && Date.now() < until + 5000) {
          await new Promise((res) => setTimeout(res, 2000));
          if (run !== waiting) return;
          let w;
          try { w = await api.post('/api/login/two-step/wait', ticket ? { ticket } : {}); } catch (e) { clear(phoneBox).append(h('p', { class: 'err' }, e.message)); return; }
          if (w.ok) return signedIn(w);
          if (w.status === 'denied') { clear(phoneBox).append(h('p', { class: 'err' }, 'Your phone said no, or the wrong number was tapped.'), againBtn()); return; }
          if (w.status === 'expired') break;
        }
        if (run === waiting) clear(phoneBox).append(h('p', { class: 'muted' }, 'Your phone didn’t answer in time.'), againBtn());
      };
      // the simplest second step: Nexa emails a 6-digit code as soon as this page opens, so there is nothing to find or press first
      const emailBox = h('div', { class: 'col', style: { gap: '10px' } });
      const emailCode = async (btn) => {
        waiting++; // stop waiting on the phone
        if (btn) btn.disabled = true;
        clear(emailBox).append(h('p', { class: 'muted', style: { margin: 0 } }, 'Sending your code…'));
        let r;
        try { r = await api.post('/api/login/two-step/email', ticket ? { ticket } : {}); } catch (e) {
          clear(emailBox).append(h('p', { class: 'err', style: { margin: 0 } }, e.message),
            h('button', { class: 'btn primary big', type: 'button', onclick: (ev) => emailCode(ev.currentTarget) }, icon('inbox', 16), 'Email me a code'));
          return;
        }
        clear(phoneBox);
        const f = h('form', {},
          h('label', { class: 'field' }, 'Code from your email', h('input', { class: 'input', name: 'emailCode', required: true, autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: '7', placeholder: '123456', style: { fontSize: '28px', letterSpacing: '.3em', textAlign: 'center', padding: '14px' } })),
          h('button', { class: 'btn primary big', type: 'submit' }, 'Sign in'));
        submitter(f, async (d) => signedIn(await send({ emailCode: d.emailCode })));
        clear(emailBox).append(
          h('p', { style: { margin: 0, fontSize: '17px' } }, 'We emailed a 6-digit code to ', h('b', {}, r.to), '. Type it below.'),
          f,
          h('p', { class: 'muted small', style: { margin: 0, textAlign: 'center' } }, 'Didn’t get it? Check your spam or junk folder. The email is from Astute Nexa and the code works for 10 minutes. ',
            h('a', { href: '#', onclick: (e) => { e.preventDefault(); emailCode(); } }, 'Send a new code')));
        f.emailCode.focus();
      };
      const againBtn = () => h('button', { class: 'btn primary big', type: 'button', onclick: askPhone }, icon('phone', 16), 'Ask my phone again');
      if (m.phone) phoneBox.append(h('button', { class: m.email ? 'btn big' : 'btn primary big', type: 'button', onclick: askPhone }, icon('phone', 16), m.email ? 'Approve on my phone instead' : 'Approve on my phone'));
      const hereBtn = mine.length ? h('button', { class: 'btn big', type: 'button', onclick: (e) => here(e.currentTarget) }, 'This is my phone: sign in here') : null;

      // backup codes and authenticator apps stay available, folded away so they don't look like the code we just emailed
      const backupHelp = h('p', { class: 'muted small', style: { margin: 0 } }, m.app
        ? 'Type the 6-digit code your authenticator app shows for Astute Nexa, or one of your backup codes.'
        : 'Backup codes are the 10 codes Nexa showed you once, when you turned on two-step sign-in. They are never emailed or texted.');
      const other = h('div', { class: 'col', style: { gap: '10px', display: m.email ? 'none' : '' } }, backupHelp, form);
      const otherLink = m.email ? h('p', { class: 'auth-foot', style: { marginTop: 0 } }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); other.style.display = ''; e.currentTarget.parentNode.remove(); form.code.focus(); } },
        m.app ? 'Use my authenticator app or a backup code' : 'Use a backup code')) : null;

      const text = m.email ? null
        : m.phone && m.app ? 'Approve on your phone, or type the 6-digit code from your authenticator app.'
        : m.phone ? 'Open Astute Nexa on your phone and approve this sign-in.'
        : 'Open your authenticator app and type the 6-digit code for Astute Nexa.';
      frame([h('span', { class: 'pill brand' }, icon('lock', 14), 'Two-step sign-in'),
        h('h2', { style: { marginTop: '14px' } }, m.email ? 'Check your email' : m.phone ? 'Confirm it’s you' : 'Enter your code'),
        text ? h('p', { class: 'muted', style: { margin: 0 } }, text) : null,
        m.email ? emailBox : null, m.phone ? phoneBox : null, hereBtn,
        !m.email && m.phone ? h('div', { class: 'muted small', style: { textAlign: 'center' } }, m.app ? 'or use a code' : 'or use a backup code') : null,
        other, otherLink,
        h('p', { class: 'auth-foot' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); waiting++; api.post('/api/logout').catch(() => {}).then(() => this.login()); } }, 'Back to sign in'))]);
      if (m.email) emailCode(); // send it now: the person only has to open their email
    },
    forgot(email) {
      const form = h('form', {},
        field('Email', { name: 'email', type: 'email', autocomplete: 'username', value: email || '' }),
        h('button', { class: 'btn primary big', type: 'submit' }, 'Email me a link'));
      submitter(form, async (d) => {
        const r = await api.post('/api/password/forgot', { email: d.email });
        frame([h('h2', {}, 'Check your email'), h('p', { class: 'muted' }, r.message),
          h('p', { class: 'muted small' }, 'Nothing after a few minutes? Check spam, or ask an owner or admin of this workspace to reset your password.'),
          h('a', { class: 'btn', href: '#', onclick: (e) => { e.preventDefault(); this.login(); } }, 'Back to sign in')]);
      });
      frame([h('h2', {}, 'Set a new password'), h('p', { class: 'muted', style: { margin: 0 } }, `Type the email you use for ${Nexa.state.workspace}, and we’ll send a link to pick a new password.`),
        form, h('p', { class: 'auth-foot' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); this.login(); } }, 'Back to sign in'))]);
    },
    async join(token) {
      let info;
      try { info = await api.get('/api/join/' + encodeURIComponent(token)); } catch (e) { return this.dead(e.message); }
      const form = h('form', {},
        field('Your name', { name: 'name', autocomplete: 'name' }),
        field(info.domain ? `Email (@${info.domain})` : 'Email', { name: 'email', type: 'email', autocomplete: 'email', placeholder: info.domain ? `you@${info.domain}` : 'you@company.com' }),
        pwField(),
        h('button', { class: 'btn primary big', type: 'submit' }, `Join ${info.workspace}`));
      submitter(form, async (d) => { await api.post('/api/join/' + encodeURIComponent(token), d); location.hash = '#/home'; await Nexa.boot(true); });
      frame([h('span', { class: 'pill brand' }, 'Join link'), h('h2', { style: { marginTop: '14px' } }, `Join ${info.workspace}`),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Make your account and you’ll land straight in the crew chat.'), ssoButtons({ join: token }), form,
        h('p', { class: 'auth-foot' }, h('a', { href: '#/login' }, 'Already have an account? Sign in'))]);
    },
    // a crew's invite link (server/crews.js): make a member account and land in that crew's room
    crewJoin(token, info) {
      const form = h('form', {},
        field('Your name', { name: 'name', autocomplete: 'name' }),
        field(info.domain ? `Email (@${info.domain})` : 'Email', { name: 'email', type: 'email', autocomplete: 'email', placeholder: info.domain ? `you@${info.domain}` : 'you@company.com' }),
        pwField(),
        h('button', { class: 'btn primary big', type: 'submit' }, `Join ${info.crew.name}`));
      submitter(form, async (d) => {
        const r = await api.post('/api/crew-join/' + encodeURIComponent(token), d);
        try { sessionStorage.removeItem('nexa_crew'); } catch { /* storage blocked */ }
        location.hash = r && r.channel_id ? '#/huddle/' + r.channel_id : '#/home';
        await Nexa.boot(true);
      });
      frame([Nexa.crews.tag(info.crew), h('h2', { style: { marginTop: '14px' } }, `Join ${info.crew.name} at ${info.workspace}`),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Make your account and you’ll land straight in the crew’s room.'), form,
        h('p', { class: 'auth-foot' }, h('a', { href: '#/login' }, 'Already have an account? Sign in'), ' and you’ll come back here to join.')]);
    },
    async invite(token) {
      let info;
      try { info = await api.get('/api/invites/' + encodeURIComponent(token)); } catch (e) { return this.dead(e.message); }
      const form = h('form', {},
        h('label', { class: 'field' }, 'Email', h('input', { class: 'input', value: info.email, disabled: true })),
        field('Your name', { name: 'name', autocomplete: 'name' }),
        pwField(),
        h('button', { class: 'btn primary big', type: 'submit' }, 'Accept invite'));
      submitter(form, async (d) => { await api.post(`/api/invites/${encodeURIComponent(token)}/accept`, d); location.hash = '#/home'; await Nexa.boot(true); });
      frame([h('span', { class: 'pill brand' }, `Invited as ${info.role}`), h('h2', { style: { marginTop: '14px' } }, `Join ${info.workspace}`), ssoButtons({ invite: token }), form]);
    },
    async reset(token) {
      let info;
      try { info = await api.get('/api/reset/' + encodeURIComponent(token)); } catch (e) { return this.dead(e.message); }
      const form = h('form', {},
        h('label', { class: 'field' }, 'Email', h('input', { class: 'input', value: info.email, disabled: true })),
        pwField('New password'),
        h('button', { class: 'btn primary big', type: 'submit' }, 'Save my new password'));
      submitter(form, async (d) => {
        const r = await api.post('/api/reset/' + encodeURIComponent(token), { password: d.password });
        location.hash = '#/home';
        if (r && r.signIn) { toast('Password saved. Sign in with it and your code.'); return this.login(); }
        await Nexa.boot(true);
      });
      frame([h('span', { class: 'pill brand' }, 'Password reset'), h('h2', { style: { marginTop: '14px' } }, `Hi ${info.name.split(' ')[0]}`),
        h('p', { class: 'muted', style: { margin: 0 } }, `Pick a new password for ${info.workspace}. The link works once, and you'll be signed out everywhere else.`), form]);
    },
    // a step an owner or admin asked for (server/sign-in-rules.js): a new password, or two-step sign-in for everyone
    signInStep(step) {
      const out = h('button', { class: 'btn ghost', type: 'button', onclick: async () => { await api.post('/api/logout').catch(() => {}); location.hash = '#/login'; Nexa.boot(true); } }, 'Sign out');
      const first = String(Nexa.state.user.name || '').split(' ')[0] || 'there';
      if (step === 'password') {
        const form = h('form', {},
          h('label', { class: 'field' }, 'The password you just signed in with', h('input', { class: 'input', type: 'password', name: 'current', required: true, autocomplete: 'current-password' })),
          pwField('New password'),
          h('button', { class: 'btn primary big', type: 'submit' }, 'Save my new password'));
        submitter(form, async (d) => {
          await api.patch('/api/me', { currentPassword: d.current, newPassword: d.password });
          toast('Password saved');
          await Nexa.boot(true);
        });
        return frame([h('span', { class: 'pill brand' }, 'New password'), h('h2', { style: { marginTop: '14px' } }, `Hi ${first}`),
          h('p', { class: 'muted', style: { margin: 0 } }, `An owner or admin of ${Nexa.state.workspace} asked you to pick a new password before you go on.`), form, out]);
      }
      frame([h('span', { class: 'pill brand' }, 'Two-step sign-in'), h('h2', { style: { marginTop: '14px' } }, `Hi ${first}`),
        h('p', { class: 'muted', style: { margin: 0 } }, `${Nexa.state.workspace} needs two-step sign-in for everyone. After your password, you approve the sign-in on your phone, or type a code from an authenticator app such as Google Authenticator, Microsoft Authenticator or 1Password.`),
        h('button', { class: 'btn primary big', type: 'button', onclick: () => Nexa.twoStepOn(() => Nexa.boot(true)) }, icon('lock', 16), 'Turn on two-step sign-in'), out]);
    },
    dead(msg) {
      frame([h('h2', {}, 'That link didn’t work'), h('p', { class: 'muted' }, msg), h('a', { class: 'btn', href: '#/login' }, 'Go to sign in')]);
    },
  };
})();
