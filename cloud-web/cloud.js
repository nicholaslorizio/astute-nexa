/* Start page for Astute Nexa online: make a workspace or open one. */
'use strict';
(function () {
  // a Circle profile or company link from inside the app (astutenexa.pro/#/circle/people/...): its public page
  const circ = location.hash.match(/^#\/circle\/(?:people|companies)\/([A-Za-z0-9_-]{3,60})$/);
  if (circ) { location.replace('/circle/to/' + circ[1]); return; }
  const $ = (id) => document.getElementById(id);
  const host = location.host + '/w/';
  $('host').textContent = host; $('host2').textContent = host;
  const tabs = { new: $('tab-new'), open: $('tab-open') };
  function show(which) {
    for (const k of Object.keys(tabs)) { tabs[k].setAttribute('aria-selected', String(k === which)); $(k).hidden = k !== which; }
    $('verify').hidden = true;
  }
  tabs.new.onclick = () => show('new');
  tabs.open.onclick = () => show('open');
  $('to-open').onclick = (e) => { e.preventDefault(); show('open'); $('open-form').elements.namedItem('name').focus(); };
  if (location.hash === '#open') show('open');

  const cf = $('create-form');
  // phones capitalise the first letter and people paste whole links, so reduce what they type to the bare address
  const clean = (v) => String(v || '').trim().toLowerCase().replace(/^.*\/w\//, '').replace(/[/#?].*$/, '').trim();
  const tidy = (input) => input.addEventListener('input', () => {
    const v = clean(input.value);
    if (v !== input.value) input.value = v;
  });
  const openWith = (n) => {
    show('open');
    const f = $('open-form').elements.namedItem('name');
    f.value = n; f.focus();
  };
  tidy(cf.name);
  tidy($('open-form').elements.namedItem('name'));
  let timer;
  cf.name.addEventListener('input', () => {
    clearTimeout(timer);
    const v = clean(cf.name.value);
    timer = setTimeout(async () => {
      if (!v) return;
      try {
        const r = await (await fetch('/cloud/check?name=' + encodeURIComponent(v))).json();
        const hint = $('name-hint');
        hint.className = 'small ' + (r.ok ? 'ok' : 'bad');
        if (r.exists) {
          // the address is someone's workspace already, most likely theirs: offer to sign in to it
          hint.textContent = v + ' already exists. ';
          const a = document.createElement('a');
          a.href = '#open'; a.textContent = 'Sign in to ' + v;
          a.onclick = (e) => { e.preventDefault(); openWith(v); };
          hint.append(a);
        } else hint.textContent = r.ok ? 'That address is free.' : r.reason;
      } catch { /* offline */ }
    }, 300);
  });

  // "Just me" or "My team". Just me skips the team name and keeps the team link off; it is one seat on either plan,
  // and inviting someone later turns the same workspace into a team.
  const solo = () => { const r = cf.querySelector('input[name=who]:checked'); return !!r && r.value === 'solo'; };
  const TERMS = 'Priced per person a month. Each person and each connected AI agent is one seat. You review the price and renewal terms before you pay, and you can cancel in Nexa at any time.';
  const SOLO_TERMS = 'Priced per person a month, so Just me is one seat. Each connected AI agent is one more. You review the price and renewal terms before you pay, and you can cancel in Nexa at any time.';
  const whoChanged = () => {
    const one = solo();
    $('team-name').hidden = one;
    cf.name.placeholder = one ? 'your-name' : 'your-team';
    $('new-lead').textContent = one
      ? 'You’ll be the owner and the only person in it. You can invite people any time, and everything stays where it is.'
      : 'You’ll be the owner, and you can invite your team with one link.';
    $('plan-terms').textContent = one ? SOLO_TERMS : TERMS;
  };
  if (/[?&#]for=me\b/.test(location.search + location.hash)) cf.querySelector('input[value=solo]').checked = true;
  whoChanged();

  // Basic or Pro at sign-up. The plans and prices come from the paid add-on; without it the choice stays hidden.
  // Either plan opens card checkout once the new workspace loads for its owner (the add-on reads nexa_start_plan).
  const picked = () => { const r = cf.querySelector('input[name=plan]:checked'); return r ? r.value : 'basic'; };
  let plans = null;
  const price = (c, iv) => (c ? '$' + (c / 100).toFixed(c % 100 ? 2 : 0) + ' a person a ' + (iv || 'month') : 'per person');
  fetch('/cloud/plans').then((r) => (r.ok ? r.json() : null)).then((p) => {
    if (!p || !p.pro) return;
    plans = p;
    if (p.basic) {
      $('basic-price').textContent = p.basic.priceCents ? price(p.basic.priceCents, p.basic.interval) : 'free';
      if (p.basic.line) $('basic-line').textContent = p.basic.line;
    }
    $('pro-price').textContent = price(p.pro.priceCents, p.pro.interval);
    if (p.pro.line) $('pro-line').textContent = p.pro.line;
    if (p.pro.trialDays) $('pro-price').textContent += ', ' + p.pro.trialDays + ' days free';
    $('plan-pick').hidden = false;
    if (/[?&#]plan=pro\b/.test(location.search + location.hash)) cf.querySelector('input[value=pro]').checked = true;
    btnText();
  }).catch(() => {});
  // paid plans go to checkout; a free Basic (an older server) opens the workspace straight away
  const paid = () => !!plans && (picked() === 'pro' || !!(plans.basic && plans.basic.priceCents));
  const remember = () => { if (!paid()) return; try { sessionStorage.setItem('nexa_start_plan', picked()); if (picked() === 'pro') sessionStorage.setItem('nexa_start_pro', '1'); } catch { /* private window */ } };
  const btnText = () => {
    const trial = picked() === 'pro' && plans && plans.pro.trialDays;
    cf.querySelector('button[type=submit]').textContent = trial ? 'Make my workspace and start my free trial' : paid() ? 'Make my workspace and go to checkout' : 'Make my workspace';
  };
  cf.addEventListener('change', (e) => { if (e.target.name === 'plan') btnText(); if (e.target.name === 'who') whoChanged(); });

  const names = { google: 'Continue with Google', apple: 'Continue with Apple' };
  const size = (b) => (b >= 1024 ** 3 ? +(b / 1024 ** 3).toFixed(1) + ' GB' : Math.round(b / 1024 ** 2) + ' MB');
  fetch('/cloud/config').then((r) => r.json()).then((c) => {
    if (c.workspaceBytes > 0) $('quota').textContent = 'Each workspace gets ' + size(c.workspaceBytes) + '.';
    if (c.current) {
      // this browser has opened a workspace before: lead with signing back in to it
      show('open');
      $('open-form').elements.namedItem('name').value = c.current;
      const b = document.createElement('a');
      b.className = 'btn primary big'; b.href = '/w/' + encodeURIComponent(c.current); b.textContent = 'Go to ' + c.current;
      const or = document.createElement('p'); or.className = 'muted small'; or.style.textAlign = 'center'; or.style.margin = '2px 0'; or.textContent = 'or type another address';
      $('last').append(b, or); $('last').hidden = false;
    }
    const list = (c.sso || []).filter((p) => names[p]);
    if (!list.length) return;
    const box = $('sso-new');
    for (const p of list) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn big'; b.textContent = names[p];
      b.onclick = () => {
        const n = clean(cf.name.value);
        if (!cf.name.checkValidity() || !n) { cf.name.reportValidity(); return; }
        remember();
        location.href = `/sso/${p}/start?create=${encodeURIComponent(n)}` + (solo() ? '&solo=1' : `&workspace=${encodeURIComponent(cf.workspace.value.trim())}`);
      };
      box.append(b);
    }
    const or = document.createElement('p'); or.className = 'muted small'; or.style.textAlign = 'center'; or.style.margin = '2px 0'; or.textContent = 'or use your email';
    box.append(or);
    box.hidden = false;
  }).catch(() => {});

  cf.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('create-err').textContent = '';
    const btn = cf.querySelector('button[type=submit]'); btn.disabled = true;
    const n = clean(cf.name.value);
    try {
      const c = await (await fetch('/cloud/check?name=' + encodeURIComponent(n))).json();
      if (c.exists) { btn.disabled = false; openWith(n); $('open-err').textContent = n + ' already exists, so sign in to it here.'; return; }
    } catch { /* offline: let the create call answer */ }
    const person = cf.person.value.trim();
    const body = { name: person, email: cf.email.value.trim(), password: cf.password.value,
      workspace: solo() ? person : cf.workspace.value.trim() || (person.split(/\s+/)[0] + '’s team'), sampleContent: cf.sample.checked, solo: solo() };
    try {
      const j = await create(n, body);
      // the server emailed a code first: the workspace is made once the code checks out
      if (j.verify) { btn.disabled = false; askCode(n, body, j); return; }
      done(n);
    } catch (ex) { $('create-err').textContent = ex.message; btn.disabled = false; }
  });

  const create = async (n, body, path = '/cloud/create') => {
    const r = await fetch(path + '?name=' + encodeURIComponent(n), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nexa-csrf': '1' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Could not make the workspace.');
    return j;
  };
  // a paid plan: the workspace opens straight onto card checkout (the add-on reads this once, for the owner)
  const done = (n) => { remember(); location.href = '/w/' + n + '#/home'; };

  // The code step: the same details go again with the ticket and the code from the email.
  let pendingCode = null;
  function askCode(n, body, j) {
    pendingCode = { n, body, ticket: j.ticket };
    $('verify-email').textContent = j.email || body.email;
    $('verify-err').textContent = ''; $('resend-note').textContent = '';
    const vf = $('verify-form'); vf.reset();
    $('new').hidden = true; $('verify').hidden = false;
    vf.elements.namedItem('code').focus();
  }
  $('verify-back').onclick = (e) => {
    e.preventDefault(); pendingCode = null;
    $('verify').hidden = true; $('new').hidden = false; cf.email.focus();
  };
  $('verify-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingCode) return;
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    $('verify-err').textContent = '';
    const code = e.target.elements.namedItem('code').value.replace(/\D/g, '');
    try {
      await create(pendingCode.n, { ...pendingCode.body, ticket: pendingCode.ticket, code });
      done(pendingCode.n);
    } catch (ex) { $('verify-err').textContent = ex.message; btn.disabled = false; }
  });
  $('resend').onclick = async () => {
    if (!pendingCode) return;
    const b = $('resend'); b.disabled = true;
    $('verify-err').textContent = ''; $('resend-note').textContent = '';
    try {
      await create(pendingCode.n, { ticket: pendingCode.ticket }, '/cloud/create/resend');
      $('resend-note').textContent = 'A new code is on its way. The old one no longer works.';
    } catch (ex) { $('verify-err').textContent = ex.message; }
    setTimeout(() => { b.disabled = false; }, 30000);
  };

  $('open-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const n = clean(e.target.name.value);
    try {
      const r = await (await fetch('/cloud/check?name=' + encodeURIComponent(n))).json();
      if (!r.exists) { $('open-err').textContent = 'No workspace uses that address. Check the spelling with your team.'; return; }
    } catch { /* try anyway */ }
    location.href = '/w/' + n;
  });
})();
