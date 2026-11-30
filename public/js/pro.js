/* Nexa Pro in the browser: branding, policies, the activity log tools, fonts, stock images and Claude.
   Every Pro check here is for the screen only; the server enforces the plan on its own. */
'use strict';
(function () {
  const { h, icon, logo, api, toast, fail, modal, readAsDataURL, pickFile } = Nexa;

  const plan = () => Nexa.state.plan || { plan: 'pro', pro: true, enforced: false, ai: false, stock: true, limits: {} };
  const isPro = () => !!plan().pro;
  const PRO_LINE = 'Pro adds 100 GB of storage, 16-person calls with no time limit and recording, roles and an activity log you can search and export, named versions, your logo and colors, more fonts, stock images and Claude.';

  // ---------- branding ----------
  function applyBrand(brand) {
    Nexa.state.brand = brand || null;
    const root = document.documentElement.style;
    const c = brand && brand.color;
    if (c && /^#[0-9a-f]{6}$/i.test(c)) {
      root.setProperty('--brand', c);
      root.setProperty('--brand-soft', c + '1f');
      root.setProperty('--grad', `linear-gradient(135deg, ${c}, ${c}cc)`);
    } else for (const k of ['--brand', '--brand-soft', '--grad']) root.removeProperty(k);
    for (const el of document.querySelectorAll('.topbar .brand')) {
      const old = el.querySelector('.brand-mark, svg');
      if (old) old.replaceWith(brandLogo(28));
    }
  }
  // the workspace logo when one is set, otherwise the Nexa mark
  function brandLogo(size = 28) {
    const b = Nexa.state.brand;
    if (b && b.logo && /^data:image\/(png|jpeg|webp);base64,/.test(b.logo)) {
      return h('img', { class: 'brand-mark', src: b.logo, alt: '', width: size, height: size, style: { width: size + 'px', height: size + 'px', objectFit: 'contain', borderRadius: '6px' } });
    }
    return logo(size);
  }

  function badge() { return h('span', { class: 'pill brand', title: 'Part of Nexa Pro' }, 'Pro'); }

  // ---------- People: what Pro adds, policies, branding ----------
  function freeCard() {
    return h('section', { class: 'card', style: { marginBottom: '18px' } },
      h('h3', {}, icon('star', 16), 'What Pro adds'),
      h('p', { class: 'muted small', style: { margin: 0 } }, PRO_LINE, ' Free keeps calls of up to ', String(plan().limits.callPeople || 8), ' people',
        plan().limits.callMinutes ? `, ${plan().limits.callMinutes} minutes each` : '', '.'));
  }

  const POLICY_ROWS = [
    ['invite', 'Who can invite people', [['admins', 'Admins and owners'], ['members', 'Members too']]],
    ['public_links', 'Who can make public file links', [['everyone', 'Everyone'], ['admins', 'Admins and owners']]],
    ['call_links', 'Who can make guest call links', [['everyone', 'Everyone'], ['admins', 'Admins and owners']]],
    ['channels', 'Who can create channels', [['everyone', 'Everyone'], ['admins', 'Admins and owners']]],
    ['outside_mail', 'Who can email outside addresses', [['everyone', 'Everyone'], ['admins', 'Admins and owners']]],
  ];
  function policiesCard(policies, owner) {
    const rows = POLICY_ROWS.map(([key, label, choices]) => {
      const sel = h('select', { class: 'select', style: { width: '190px' }, disabled: !owner }, choices.map(([v, l]) => h('option', { value: v, selected: policies[key] === v }, l)));
      sel.addEventListener('change', async () => {
        const was = policies[key];
        try { policies = (await api.patch('/api/settings/policies', { [key]: sel.value })).policies; toast('Saved'); } catch (e) { fail(e); sel.value = was; }
      });
      return h('div', { class: 'person' }, h('div', { class: 'grow' }, label), sel);
    });
    return h('section', { class: 'card', style: { marginBottom: '18px' } },
      h('h3', {}, icon('shield', 16), 'Who can do what', h('span', { class: 'grow' }), badge()),
      h('p', { class: 'muted small', style: { marginTop: 0 } }, owner ? 'Every change is written to the activity log.' : 'Only an owner can change these.'),
      rows);
  }

  function brandCard(brand) {
    brand = brand || {};
    const preview = h('span', { style: { display: 'inline-flex' } });
    const showLogo = () => { preview.textContent = ''; preview.append(brand.logo ? h('img', { src: brand.logo, alt: 'Workspace logo', style: { width: '40px', height: '40px', objectFit: 'contain', borderRadius: '8px' } }) : logo(40)); };
    showLogo();
    const color = h('input', { type: 'color', value: brand.color || '#6d4bff', 'aria-label': 'Accent color' });
    const save = async (changes) => {
      try { brand = (await api.patch('/api/settings/brand', changes)).brand; applyBrand(brand.logo || brand.color ? brand : null); showLogo(); toast('Branding saved'); } catch (e) { fail(e); }
    };
    color.addEventListener('change', () => save({ color: color.value }));
    return h('section', { class: 'card', style: { marginBottom: '18px' } },
      h('h3', {}, icon('sparkle', 16), 'Branding', h('span', { class: 'grow' }), badge()),
      h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Your logo and accent color show across the workspace and on guest call links. Use a PNG, JPEG or WebP under 300 KB.'),
      h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } }, preview,
        h('button', { class: 'btn', type: 'button', onclick: async () => {
          const [f] = await pickFile('image/png,image/jpeg,image/webp');
          if (!f) return;
          if (f.size > 300 * 1024) return toast('Use a logo under 300 KB.', 'bad');
          save({ logo: await readAsDataURL(f) });
        } }, icon('upload', 16), 'Upload logo'),
        brand.logo ? h('button', { class: 'btn ghost', type: 'button', onclick: () => save({ logo: null }) }, 'Remove logo') : null,
        h('label', { class: 'check small' }, color, 'Accent color'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => save({ color: null }) }, 'Default color')));
  }

  /** Cards for People, placed above the list of people. */
  function peopleCards(settings, me) {
    const out = [];
    if (!settings || !settings.features || !settings.features.enforced) {
      if (settings && settings.features && settings.policies) out.push(policiesCard(settings.policies, me.role === 'owner'), brandCard(settings.brand));
      return out;
    }
    if (!settings.features.pro) { out.push(freeCard()); return out; }
    out.push(policiesCard(settings.policies, me.role === 'owner'), brandCard(settings.brand));
    return out;
  }

  // ---------- the activity log: search and CSV on Pro ----------
  function auditTools(box, render) {
    if (!isPro()) return h('p', { class: 'muted small', style: { margin: '0 0 8px' } }, 'Searching and exporting the log is part of Pro.');
    const q = h('input', { class: 'input', type: 'search', placeholder: 'Search actions, people or files', style: { flex: '1 1 200px' } });
    const from = h('input', { class: 'input', type: 'date', 'aria-label': 'From', style: { width: '150px' } });
    const to = h('input', { class: 'input', type: 'date', 'aria-label': 'To', style: { width: '150px' } });
    const params = () => {
      const p = new URLSearchParams();
      if (q.value.trim()) p.set('q', q.value.trim());
      if (from.value) p.set('from', String(new Date(from.value + 'T00:00:00').getTime()));
      if (to.value) p.set('to', String(new Date(to.value + 'T23:59:59').getTime()));
      return p.toString();
    };
    const run = Nexa.debounce(async () => {
      try { render((await api.get('/api/audit?' + params())).events); } catch (e) { fail(e); }
    }, 300);
    q.addEventListener('input', run); from.addEventListener('change', run); to.addEventListener('change', run);
    return h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } }, q, from, to,
      h('a', { class: 'btn', href: '#', onclick: (e) => { e.preventDefault(); location.href = '/api/audit.csv?' + params(); } }, icon('download', 16), 'Download CSV'));
  }

  // ---------- fonts ----------
  const fonts = () => (window.NexaFonts ? window.NexaFonts.FONTS : []);
  /** A font select. onPick gets the font's CSS value, or '' for the default. */
  function fontSelect(onPick, current = '') {
    const sel = h('select', { class: 'select', title: isPro() ? 'Font' : 'More fonts are part of Pro', style: { width: '150px' } },
      h('option', { value: '' }, isPro() ? 'Font' : 'Fonts (Pro)'),
      fonts().map((f) => h('option', { value: f.name, disabled: !isPro(), style: { fontFamily: f.css }, selected: current === f.name }, f.name + (isPro() ? '' : ' (Pro)'))));
    sel.addEventListener('change', () => { const f = window.NexaFonts && window.NexaFonts.byName(sel.value); onPick(f ? f.css : '', f); });
    return sel;
  }

  // ---------- stock images ----------
  /** Opens the picker. Resolves with { data_url, credit } or null. */
  function stockPicker() {
    return new Promise((resolve) => {
      if (!plan().stock) { toast(isPro() ? 'Stock images are not reachable right now.' : 'Stock images are part of Nexa Pro.', 'bad'); return resolve(null); }
      let done = false, page = 1, source = '';
      const q = h('input', { class: 'input', type: 'search', placeholder: 'Search free photos, for example "mountains"' });
      const src = h('select', { class: 'select', style: { width: '140px' } });
      const grid = h('div', { class: 'stock-grid', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '8px', minHeight: '120px', maxHeight: '50vh', overflow: 'auto', marginTop: '10px' } });
      const more = h('button', { class: 'btn', type: 'button', hidden: true, onclick: () => search(page + 1) }, 'More');
      const note = h('p', { class: 'muted small', style: { margin: '8px 0 0' } }, 'Photos come from Openverse and Pexels under free licenses. Nexa adds the credit the license asks for under the image.');
      async function search(p = 1) {
        if (!q.value.trim()) return;
        page = p;
        if (p === 1) { grid.textContent = ''; grid.append(h('p', { class: 'muted small' }, 'Searching…')); }
        try {
          const r = await api.get(`/api/stock/search?q=${encodeURIComponent(q.value.trim())}&page=${p}${source ? '&source=' + source : ''}`);
          if (!src.options.length && r.sources) for (const s of r.sources) src.append(h('option', { value: s, selected: s === r.source }, s[0].toUpperCase() + s.slice(1)));
          if (p === 1) grid.textContent = '';
          if (!r.results.length && p === 1) grid.append(h('p', { class: 'muted small' }, 'No photos matched. Try other words.'));
          for (const it of r.results) {
            grid.append(h('button', { class: 'stock-item', type: 'button', title: `${it.title || 'Photo'} by ${it.creator || 'unknown'} (${it.license || ''})`,
              style: { padding: 0, border: '1px solid var(--line, #ddd)', borderRadius: '8px', overflow: 'hidden', background: 'none', cursor: 'pointer', aspectRatio: '4 / 3' },
              onclick: async () => {
                try {
                  const img = await api.post('/api/stock/image', { provider: it.provider, id: it.id });
                  done = true; m.close(); resolve(img);
                } catch (e) { fail(e); }
              } }, h('img', { src: `/api/stock/thumb/${encodeURIComponent(it.provider)}/${encodeURIComponent(it.id)}`, alt: it.title || '', loading: 'lazy', style: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' } })));
          }
          more.hidden = r.results.length < 10;
        } catch (e) { grid.textContent = ''; fail(e); }
      }
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(1); } });
      src.addEventListener('change', () => { source = src.value; search(1); });
      const m = modal({ title: 'Stock images', wide: true, onClose: () => { if (!done) resolve(null); },
        body: [h('div', { style: { display: 'flex', gap: '8px' } }, q, src, h('button', { class: 'btn primary', type: 'button', onclick: () => search(1) }, icon('search', 16), 'Search')), grid, more, note] });
    });
  }
  /** One line of credit text for an image, as the license asks. */
  function creditText(c) {
    if (!c) return '';
    const who = c.creator ? ` by ${c.creator}` : '';
    return `Photo${c.title ? ' "' + c.title + '"' : ''}${who}, ${c.license || 'free license'}, via ${c.provider === 'pexels' ? 'Pexels' : 'Openverse'}`;
  }

  // ---------- Claude ----------
  const TASKS = [['write', 'Write something new'], ['rewrite', 'Rewrite the selected text'], ['summarize', 'Summarize'], ['ask', 'Ask a question about it']];
  /**
   * The Claude panel. getText gives the selected text (or the whole document); onInsert(text, replace) puts the answer in.
   * tasks limits the choices (slides use ['slides']).
   */
  function aiPanel({ getText, onInsert, tasks }) {
    const p = plan();
    if (!p.pro) return toast('Claude is part of Nexa Pro.', 'bad');
    if (!p.ai) return toast('Claude is not set up on this server yet. An admin adds an Anthropic API key in the server settings.', 'bad');
    const list = tasks ? TASKS.filter(([k]) => tasks.includes(k)).concat(tasks.includes('slides') ? [['slides', 'Draft slides']] : []) : TASKS;
    const task = h('select', { class: 'select' }, list.map(([v, l]) => h('option', { value: v }, l)));
    const prompt = h('textarea', { class: 'input', rows: 3, placeholder: 'What should Claude do? For example: "a friendly reminder about Friday\'s deadline"' });
    const out = h('div', { class: 'ai-out', style: { whiteSpace: 'pre-wrap', maxHeight: '40vh', overflow: 'auto', marginTop: '10px', padding: '10px', border: '1px solid var(--line, #ddd)', borderRadius: '8px', display: 'none' } });
    const meta = h('p', { class: 'muted small', style: { margin: '6px 0 0' } }, 'Claude can make mistakes, so read the answer before you use it.');
    let answer = '';
    const go = async () => {
      out.style.display = 'block'; out.textContent = 'Claude is writing…'; answer = '';
      try {
        const r = await api.post('/api/ai', { task: task.value, prompt: prompt.value, text: getText ? getText() : '' });
        answer = r.text; out.textContent = r.text + (r.truncated ? '\n\n(The answer was cut short.)' : '');
        meta.textContent = `Used ${r.used} of ${r.cap} Claude requests today. Claude can make mistakes, so read the answer before you use it.`;
      } catch (e) { out.textContent = ''; out.style.display = 'none'; fail(e); }
    };
    modal({ title: 'Claude', wide: true,
      body: [h('label', { class: 'field' }, 'Task', task), h('label', { class: 'field' }, 'Instructions', prompt),
        h('button', { class: 'btn primary', type: 'button', onclick: go }, icon('sparkle', 16), 'Ask Claude'), out, meta],
      actions: [{ label: 'Close' },
        { label: 'Replace selection', onClick: () => { if (!answer) return false; onInsert(answer, true); } },
        { label: 'Insert', kind: 'primary', onClick: () => { if (!answer) return false; onInsert(answer, false); } }] });
  }

  Nexa.pro = { plan, isPro, applyBrand, brandLogo, peopleCards, auditTools, fontSelect, stockPicker, creditText, aiPanel, PRO_LINE };
})();
