/* The Contact page's form: sends the message to the server, which emails it on (server/cloud.js). */
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const form = $('contact-form'), err = $('contact-err'), btn = form.querySelector('button[type=submit]');
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText('nick@astutenexa.pro'); $('copy').textContent = 'Copied'; } catch { $('copy').textContent = 'nick@astutenexa.pro'; }
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    btn.disabled = true;
    try {
      const r = await fetch('/cloud/contact', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nexa-Csrf': '1' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'We couldn’t send that just now. Email nick@astutenexa.pro instead.');
      form.hidden = true;
      $('contact-ok').hidden = false;
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
})();
