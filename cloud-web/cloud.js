/* Start page for Astute Nexa online: make a workspace or open one. */
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const host = location.host + '/w/';
  $('host').textContent = host; $('host2').textContent = host;
  const tabs = { new: $('tab-new'), open: $('tab-open') };
  function show(which) {
    for (const k of Object.keys(tabs)) { tabs[k].setAttribute('aria-selected', String(k === which)); $(k).hidden = k !== which; }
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

  // Basic (free) or Pro at sign-up. The plans come from the paid add-on; without it the choice stays hidden.
  const picked = () => { const r = cf.querySelector('input[name=plan]:checked'); return r ? r.value : 'basic'; };
  fetch('/cloud/plans').then((r) => (r.ok ? r.json() : null)).then((p) => {
    if (!p || !p.pro) return;
    const each = p.pro.priceCents ? '$' + (p.pro.priceCents / 100).toFixed(p.pro.priceCents % 100 ? 2 : 0) + ' a person' : 'per person';
    $('pro-price').textContent = each + ' a ' + (p.pro.interval || 'month');
    if (p.pro.line) $('pro-line').textContent = p.pro.line;
    $('plan-pick').hidden = false;
    if (/[?&#]plan=pro\b/.test(location.search + location.hash)) cf.querySelector('input[value=pro]').checked = true;
  }).catch(() => {});
  const btnText = () => { cf.querySelector('button[type=submit]').textContent = picked() === 'pro' ? 'Make my workspace and go to checkout' : 'Make my workspace'; };
  cf.addEventListener('change', (e) => { if (e.target.name === 'plan') btnText(); });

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
        if (picked() === 'pro') { try { sessionStorage.setItem('nexa_start_pro', '1'); } catch { /* private window */ } }
        location.href = `/sso/${p}/start?create=${encodeURIComponent(n)}&workspace=${encodeURIComponent(cf.workspace.value.trim())}`;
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
      workspace: cf.workspace.value.trim() || (person.split(/\s+/)[0] + '’s team'), sampleContent: cf.sample.checked };
    try {
      const r = await fetch('/cloud/create?name=' + encodeURIComponent(n), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nexa-csrf': '1' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not make the workspace.');
      // Pro: the workspace opens straight onto card checkout (the add-on reads this once, for the owner)
      if (picked() === 'pro') { try { sessionStorage.setItem('nexa_start_pro', '1'); } catch { /* private window */ } }
      location.href = '/w/' + n + '#/home';
    } catch (ex) { $('create-err').textContent = ex.message; btn.disabled = false; }
  });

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
