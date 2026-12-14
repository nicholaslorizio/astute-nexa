/* The free suite's side of paid features. Each function here is what Nexa does on Free; an add-on's browser
   script (/addon/addon.js, loaded right after this file) can replace Nexa.pro with its own. The server enforces
   the plan on its own, so these are for the screen only. */
'use strict';
(function () {
  const { h, logo, toast } = Nexa;

  const plan = () => Nexa.state.plan || { plan: 'free', pro: false, enforced: true, ai: false, stock: false, limits: {} };
  const isPro = () => !!plan().pro;
  const PRO_LINE = '';

  // ---------- branding: the workspace's own logo and color, when a plan has set them ----------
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

  /** Cards for the People page, above the list of people. settings is null for people who aren't admins. */
  function peopleCards() { return []; }
  /** Something to show beside a person or an AI agent on the People page, or null. */
  function personBadge() { return null; }
  function agentBadge() { return null; }

  /** Tools above the activity log. */
  function auditTools() { return null; }

  /** A font select. On Free it has the default font only. onPick gets the font's CSS value, or '' for the default. */
  function fontSelect(onPick) {
    const sel = h('select', { class: 'select', title: 'Font', style: { width: '150px' } }, h('option', { value: '' }, 'Font'));
    sel.addEventListener('change', () => onPick('', null));
    return sel;
  }

  /** Stock images. Resolves with { data_url, credit } or null. */
  function stockPicker() {
    toast('Stock images are not part of this version of Nexa.', 'bad');
    return Promise.resolve(null);
  }
  /** One line of credit text for an image, as its license asks. */
  function creditText() { return ''; }

  /** Writing help from an AI model. */
  function aiPanel() { toast('Writing help is not part of this version of Nexa.', 'bad'); }
  /** An AI button for a text box (chat, event notes). None here: the box stands alone. */
  function aiButton() { return null; }
  function aiBox(ta) { return ta; }
  /** Nexa AI writing up call notes. None here: notes are saved as they were said. */
  function notesAiButton() { return null; }

  /** Connecting someone's own mail or calendar account, at the foot of Relay's and Cadence's sidebars. Not on Free. */
  function accountsPanel() { return null; }

  Nexa.pro = { accountsPanel, plan, isPro, applyBrand, brandLogo, peopleCards, personBadge, agentBadge, auditTools, fontSelect, stockPicker, creditText, aiPanel, aiButton, aiBox, notesAiButton, PRO_LINE };
})();
