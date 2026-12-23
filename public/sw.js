/* Astute Nexa service worker: makes Nexa installable on a phone's home screen (and as an app on a
   computer) and keeps the app shell available offline. Only the shared app files below are ever cached:
   they are the same for everyone. Your files, messages, workspace pages and sign-in always come live
   from the server and never go in the cache, so nothing of one person's can be shown to another. */
'use strict';
const CACHE = 'nexa-shell-v17';
const OFFLINE = '/offline.html';
const SHELL = ['/index.html', OFFLINE, '/css/nexa.css', '/css/fonts.css', '/manifest.webmanifest', '/icons/icon.svg', '/shared/formula.js', '/shared/summary.js', '/shared/themes.js', '/shared/fonts.js', '/shared/emoji.js', '/shared/stickers.js', '/shared/callmedia.js', '/shared/callnet.js', '/shared/callchat.js', '/shared/callbg.js', '/shared/home.js', '/shared/recipients.js',
  ...['core', 'pro', 'auth', 'shell', 'crews', 'editor-common', 'write', 'grid', 'deck', 'huddle', 'relay', 'cadence', 'vault', 'admin', 'claude', 'main'].map((n) => `/js/${n}.js`)];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // Pages: always from the network. Offline, show a plain page that says so, never a stored copy.
  if (e.request.mode === 'navigate') { e.respondWith(fetch(e.request).catch(() => caches.match(OFFLINE))); return; }
  if (/^\/(api|dav|s|ws|w|sso|cloud|call)(\/|$)/.test(u.pathname)) return; // live data, workspace links and sign-in are never cached
  if (!SHELL.includes(u.pathname)) return; // anything else that isn't a shared app file goes straight to the network
  // Network first so updates land at once (a fingerprinted file, ?v=, comes straight from the browser's own cache);
  // fall back to the cached shell offline. One copy per file, kept under its plain address.
  // A redirected answer (the start page sends signed-out visitors elsewhere) is never stored.
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok && r.type === 'basic' && !r.redirected) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(u.pathname, copy)); }
    return r;
  }).catch(() => caches.match(u.pathname).then((m) => m || Response.error())));
});
