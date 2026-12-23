/* Start-up: decide between setup, sign-in, join links and the app, then route. */
'use strict';
(function () {
  const { api } = Nexa;
  const PUBLIC = [/^\/join\/([\w-]+)/, /^\/invite\/([\w-]+)/, /^\/reset\/([\w-]+)/, /^\/crew\/([\w-]+)/];

  Nexa.boot = async function boot(force) {
    let s;
    try { s = await api.get('/api/state'); } catch (e) {
      document.getElementById('app').textContent = 'Nexa could not reach its server. Check that it is running, then reload this page.';
      return;
    }
    Nexa.state.workspace = s.workspace;
    Nexa.state.user = s.user;
    Nexa.state.sourceUrl = s.sourceUrl; Nexa.state.version = s.version;
    Nexa.state.linkBase = s.linkBase || ''; Nexa.state.sso = s.sso || []; Nexa.state.cloud = s.cloud || null; Nexa.state.forgotByEmail = !!s.forgotByEmail;
    Nexa.state.onlineCalls = s.onlineCalls || null;
    Nexa.state.plan = s.plan || null;
    Nexa.state.planNeeded = !!s.planNeeded;
    // apps this person's owners and admins haven't given them stay out of the menus (the server refuses them too)
    if (!Nexa.ALL_APPS) Nexa.ALL_APPS = Nexa.APPS.slice();
    Nexa.state.appsOff = Array.isArray(s.appsOff) ? s.appsOff : [];
    Nexa.APPS.splice(0, Nexa.APPS.length, ...Nexa.ALL_APPS.filter((a) => !Nexa.state.appsOff.includes(a.id)));
    Nexa.pro.applyBrand(s.brand || null);
    if (s.update) watchUpdates(s.update);
    const hash = location.hash.slice(1);
    const [, joinTok] = hash.match(PUBLIC[0]) || [];
    const [, inviteTok] = hash.match(PUBLIC[1]) || [];
    const [, resetTok] = hash.match(PUBLIC[2]) || [];
    const [, crewTok] = hash.match(PUBLIC[3]) || [];
    if (s.setupNeeded) return Nexa.auth.setup();
    // a reset link opens the reset page even when someone else is signed in on this browser
    if (resetTok) { Nexa.rt.close(); return Nexa.auth.reset(resetTok); }
    if (!s.user) {
      Nexa.rt.close();
      if (joinTok) return Nexa.auth.join(joinTok);
      if (inviteTok) return Nexa.auth.invite(inviteTok);
      // signed in with Google or Apple, and two-step sign-in is on: the phone or the code comes next
      if (s.twoStepPending) return Nexa.auth.twoStep(null, s.twoStepPending);
      if (crewTok) return Nexa.crews.joinScreen(crewTok);
      // a Circle profile or company link from inside the app, opened signed out: its public page, when it has one
      const circ = hash.match(/^\/circle\/(?:people|companies)\/([A-Za-z0-9_-]{3,60})$/);
      if (circ) { location.replace('/circle/to/' + circ[1]); return; }
      return Nexa.auth.login();
    }
    // a new password or two-step sign-in that an owner or admin asked for comes before anything else
    if (s.signInStep) { Nexa.rt.close(); return Nexa.auth.signInStep(s.signInStep); }
    // back to connecting Claude (server/mcp.js) after signing in for it
    let next = null;
    try { next = sessionStorage.getItem('nexa_next'); sessionStorage.removeItem('nexa_next'); } catch { /* storage blocked */ }
    if (next && /^(\/w\/[A-Za-z0-9_-]+)?\/oauth\/authorize\?[^#]*$/.test(next)) { location.href = next; return; }
    if (joinTok || inviteTok || hash === '/login') location.hash = '#/home';
    try { Nexa.state.users = (await api.get('/api/users')).users; } catch { Nexa.state.users = [s.user]; }
    await Nexa.crews.load();
    // someone who opened a crew's invite link, then signed in instead of making an account, comes back to join it
    let crewNext = null;
    try { crewNext = sessionStorage.getItem('nexa_crew'); } catch { /* storage blocked */ }
    if (crewNext && /^[\w-]+$/.test(crewNext) && !crewTok) location.hash = '#/crew/' + crewNext;
    Nexa.rt.connect();
    if (Nexa.twoStepWatch) Nexa.twoStepWatch(); // this device answers "Is this you signing in?"
    if (force) document.getElementById('app').textContent = '';
    Nexa.router.resolve();
  };

  Nexa.Router.add('/home', () => { Nexa.home(); });
  Nexa.Router.add('/people', () => { Nexa.people(); });
  Nexa.Router.add('/login', () => Nexa.router.go('#/home'));
  Nexa.Router.add('/two-step', () => Nexa.router.go('#/home'));
  Nexa.Router.add('/join/:token', () => Nexa.router.go('#/home'));
  Nexa.Router.add('/invite/:token', () => Nexa.router.go('#/home'));
  Nexa.Router.add('/reset/:token', () => Nexa.router.go('#/home'));
  Nexa.Router.add('/crew/:token', ({ token }) => { Nexa.crews.joinHere(token); });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    addEventListener('load', () => navigator.serviceWorker?.register?.('/sw.js')?.catch(() => {}));
  }
  Nexa.boot();
})();

// The desktop app downloads new versions by itself. This tells people when one is ready.
function watchUpdates(first) {
  let shown = null;
  const show = (u) => {
    if (!u) return;
    const key = u.ready ? 'ready' + u.ready : u.download ? 'dl' + u.download.version : null;
    if (!key || key === shown) return;
    shown = key;
    const old = document.querySelector('.update-bar'); if (old) old.remove();
    const { h } = Nexa;
    const bar = h('div', { class: 'update-bar', role: 'status' },
      u.ready ? `Astute Nexa ${u.ready} is ready. Close this window and open Astute Nexa again to use it.`
        : h('span', {}, `Astute Nexa ${u.download.version} is out and needs a fresh download. `, h('a', { href: u.download.url, target: '_blank', rel: 'noopener' }, 'Get it here'), '. Your files stay as they are.'),
      h('button', { class: 'btn ghost sm', 'aria-label': 'Hide', onclick: () => bar.remove() }, '×'));
    document.body.append(bar);
  };
  show(first);
  setInterval(async () => { try { show((await Nexa.api.get('/api/state')).update); } catch { /* offline */ } }, 10 * 60 * 1000);
}
