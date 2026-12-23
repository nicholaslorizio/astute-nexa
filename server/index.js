'use strict';
// Start Astute Nexa. Settings come from environment variables (see README).
const path = require('node:path');
const os = require('node:os');
const { createServer } = require('./app');
const { proxyHops } = require('./proxy');
const PKG_VERSION = require('../package.json').version;

// Every NEXA_ setting Nexa reads. A name close to one of these is likely a typo.
const KNOWN = ['NEXA_INBOUND_ADDRESS', 'NEXA_INBOUND_SECRET', 'NEXA_INBOUND_PER_DAY', 'NEXA_INBOUND_SPAM_SCORE',
  'NEXA_MAIL_FROM', 'NEXA_SMTP_FROM', 'NEXA_SMTP_URL', 'NEXA_SMTP_OK', 'NEXA_BREVO_API_KEY'];
// one letter added, missing or changed, or two next to each other swapped
function nearMiss(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const d = [...a].map((c, i) => (c !== b[i] ? i : -1)).filter((i) => i >= 0);
    if (d.length === 2 && d[1] === d[0] + 1 && a[d[0]] === b[d[1]] && a[d[1]] === b[d[0]]) return true;
  }
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Plain-words warnings about mail settings that are half set or misspelled, for the startup log. */
function settingWarnings(env = process.env) {
  const out = [];
  const has = (k) => String(env[k] || '').trim() !== '';
  if (has('NEXA_INBOUND_ADDRESS') !== has('NEXA_INBOUND_SECRET')) {
    const missing = has('NEXA_INBOUND_ADDRESS') ? 'NEXA_INBOUND_SECRET' : 'NEXA_INBOUND_ADDRESS';
    out.push(`Outside email: receiving stays off because ${missing} is missing or empty.`);
  }
  for (const k of Object.keys(env)) {
    if (!/^NEXA_(INBOUND|MAIL|SMTP|BREVO)/.test(k) || KNOWN.includes(k)) continue;
    const meant = KNOWN.find((n) => nearMiss(k, n));
    if (meant) out.push(`Setting ${k} isn't one Nexa reads. Did you mean ${meant}?`);
  }
  return out;
}

/** Mail, Claude AI and stock image settings, from the environment. See deploy/MAIL.md. */
function servicesFromEnv(env = process.env) {
  const inbound = env.NEXA_INBOUND_ADDRESS && env.NEXA_INBOUND_SECRET
    ? { address: env.NEXA_INBOUND_ADDRESS.trim(), secret: env.NEXA_INBOUND_SECRET.trim(), perDay: +env.NEXA_INBOUND_PER_DAY || 500,
      ...(env.NEXA_INBOUND_SPAM_SCORE ? { spamScore: +env.NEXA_INBOUND_SPAM_SCORE } : {}) }
    : null;
  const out = require('./mail-out').outsideMailFromEnv(env);
  return {
    smtpUrl: out.smtpUrl || null,
    smtpFrom: out.from,
    mailTransport: out.transport,
    mailVia: out.via,
    inbound,
    ai: env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY.trim(), model: env.NEXA_AI_MODEL || 'claude-opus-5-5' } : null,
    stock: { pexelsKey: env.NEXA_PEXELS_API_KEY || '' },
  };
}

function start({ open = false } = {}) {
  // The desktop app runs a newer downloaded copy of Nexa when there is one (see server/updater.js).
  const updater = require('./updater');
  const ownDir = path.resolve(__dirname, '..');
  if (updater.enabled() && !process.env.NEXA_RUNNING_UPDATE) {
    const dataDir = process.env.NEXA_DATA || path.join(os.homedir(), '.astute-nexa');
    const dir = updater.pickUpdate({ dataDir, baseDir: ownDir, version: PKG_VERSION });
    if (dir) {
      process.env.NEXA_RUNNING_UPDATE = dir;
      process.env.NEXA_APP_BASE = ownDir;
      try {
        console.log(`Starting the downloaded update in ${dir}`);
        const srv = require(path.join(dir, 'server', 'index.js')).start({ open });
        srv.on('listening', () => updater.markGood(dataDir));
        return srv;
      } catch (e) {
        console.log('The downloaded update could not start, so the installed version runs instead:', e && e.message);
        delete process.env.NEXA_RUNNING_UPDATE;
      }
    }
  }
  const port = +(process.env.PORT || 4580);
  const host = process.env.HOST || '0.0.0.0';
  const dataDir = process.env.NEXA_DATA || path.join(os.homedir(), '.astute-nexa');
  // an optional add-on (server/addon.js), and its own settings from the environment
  let addon = null;
  try { addon = require('./addon').loadAddon(process.env, { log: console.log }); } catch (e) { console.error('Astute Nexa could not start: ' + e.message); process.exit(1); }
  const addonOptions = addon && addon.fromEnv ? addon.fromEnv(process.env, { log: console.log }) || {} : {};
  const svc = servicesFromEnv();
  console.log(`Outside email: sending ${svc.mailVia ? `on (${svc.mailVia === 'brevo' ? 'Brevo' : 'SMTP'})` : 'off'}, receiving ${svc.inbound ? 'on' : 'off'}. Claude AI ${svc.ai ? 'on' : 'off'}.`);
  for (const w of settingWarnings()) console.log(w);
  if (svc.mailVia === 'brevo' && !svc.smtpFrom) console.log('Outside email: set NEXA_MAIL_FROM to the sender address you verified in Brevo, or Brevo will refuse the mail.');
  if (svc.mailVia === 'smtp' && process.env.RENDER && !process.env.NEXA_SMTP_OK) console.log("Outside email: Render's free plan blocks mail ports, so SMTP may time out there. Use NEXA_BREVO_API_KEY instead (see deploy/MAIL.md).");
  if (process.env.NEXA_CLOUD === '1') return startCloud({ port, host, dataDir, addon, addonOptions });
  const { server } = createServer({
    dbPath: path.join(dataDir, 'nexa.db'),
    secureCookies: process.env.NEXA_SECURE_COOKIES === '1',
    trustProxy: proxyHops(),
    ...servicesFromEnv(),
    maxUpload: (+process.env.NEXA_MAX_UPLOAD_MB || 100) * 1024 * 1024,
    quotaBytes: (+process.env.NEXA_QUOTA_GB || 0) * 1024 ** 3,
    onlineCalls: onlineCallsUrl(host),
    addon,
    ...addonOptions,
    publicUrl: process.env.NEXA_PUBLIC_URL || '',
    secretKey: secretKeyFor(dataDir),
  });
  if (updater.enabled()) updater.watch({ dataDir, baseDir: process.env.NEXA_APP_BASE || ownDir, version: PKG_VERSION });
  keepAlive(server);
  server.listen(port, host, () => {
    const url = `http://localhost:${port}`;
    console.log(`\n  Astute Nexa is running at ${url}\n  Your data is stored in ${dataDir}\n  Press Ctrl+C to stop.\n`);
    if (open) openBrowser(url);
  });
  return server;
}

// Nexa that only this computer can reach (the desktop app, or HOST=127.0.0.1) can't call anyone else,
// so its call buttons open the free online version instead. NEXA_ONLINE_URL=off turns that off.
const DEFAULT_ONLINE = 'https://astutenexa.pro';
/**
 * The key that locks single sign-on client secrets: NEXA_SECRET_KEY, or on a self-hosted server a random key kept
 * in the data folder (made the first time). Returns null when neither is possible.
 */
function secretKeyFor(dataDir, env = process.env) {
  if (String(env.NEXA_SECRET_KEY || '').trim()) return env.NEXA_SECRET_KEY.trim();
  const fs = require('node:fs');
  const file = path.join(dataDir, 'secret.key');
  try { return fs.readFileSync(file, 'utf8').trim() || null; } catch { /* not made yet */ }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const k = require('node:crypto').randomBytes(32).toString('base64url');
    fs.writeFileSync(file, k + '\n', { mode: 0o600, flag: 'wx' });
    return k;
  } catch { try { return fs.readFileSync(file, 'utf8').trim() || null; } catch { return null; } }
}

function onlineCallsUrl(host, env = process.env) {
  const v = env.NEXA_ONLINE_URL;
  if (v === 'off' || v === '0') return null;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return null;
  try { const u = new URL(v || DEFAULT_ONLINE); return u.protocol === 'https:' ? u.origin : null; } catch { return null; }
}

// Many workspaces on one server, for the online version. See deploy/README.md.
// With NEXA_GITHUB_REPO set, data is kept in a private GitHub repo (see deploy/RENDER.md).
function startCloud({ port, host, dataDir, addon, addonOptions }) {
  const { createCloud, providersFromEnv } = require('./cloud');
  let store;
  try { store = require('./github-store').githubStoreFromEnv(process.env, dataDir); } catch (e) {
    console.error('Astute Nexa could not start: ' + e.message);
    process.exit(1);
  }
  // Keep trying while GitHub can't be reached, instead of giving up. The host keeps the old copy
  // running until this one answers, and starting without the saved data would lose it.
  const restore = async () => {
    for (let wait = 5000; ; wait = Math.min(wait * 2, 60000)) {
      try { return await store.restore(); } catch (e) {
        if (e.permanent) throw e;
        console.error(`Could not load workspaces from GitHub (${e.message}). Trying again in ${wait / 1000} seconds.`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  };
  // Open the port at once and answer with a short "starting" page until the workspaces are in, so a visitor
  // who arrives during a start sees that instead of a host error. The health check (/cloud/config) answers 503
  // until then, so a deploy keeps sending people to the old copy until this one is ready.
  const http = require('node:http');
  let handle = null;
  let stopping = false;
  const early = http.createServer((req, res) => {
    // while stopping, ask the host's proxy not to send more requests down this connection
    if (stopping) res.setHeader('Connection', 'close');
    return handle ? handle(req, res) : starting(req, res);
  });
  keepAlive(early);
  early.on('upgrade', (req, socket) => { if (!handle) socket.destroy(); });
  early.listen(port, host, () => console.log(`Port ${port} is open. Loading workspaces...`));
  const startedAt = Date.now();
  watchExit();
  const ready = store ? restore() : Promise.resolve();
  if (!String(process.env.NEXA_SECRET_KEY || '').trim()) console.log('Set NEXA_SECRET_KEY so workspaces can save their sign-in settings.');
  if (store && !String(process.env.NEXA_DATA_KEY || '').trim()) console.log('Set NEXA_DATA_KEY to lock the copy of every workspace that is kept on GitHub (see deploy/RENDER.md).');
  return ready.then(() => {
    const cloud = createCloud({
      dataDir,
      publicUrl: process.env.NEXA_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '',
      secureCookies: process.env.NEXA_SECURE_COOKIES === '1',
      trustProxy: proxyHops(),
      maxWorkspaces: +process.env.NEXA_MAX_WORKSPACES || 100,
      workspaceQuotaBytes: (+process.env.NEXA_WORKSPACE_GB || 1) * 1024 ** 3,
      maxUpload: (+process.env.NEXA_MAX_UPLOAD_MB || 25) * 1024 * 1024,
      ...(process.env.NEXA_MIN_FREE_MB ? { minFreeBytes: +process.env.NEXA_MIN_FREE_MB * 1024 * 1024 } : {}),
      providers: providersFromEnv(),
      addon,
      addonOptions,
      // locks single sign-on client secrets; the cloud backs workspaces up to GitHub, so the key lives only in the environment
      secretKey: process.env.NEXA_SECRET_KEY || null,
      // a new owner confirms their email with a code, whenever outside mail is on; NEXA_VERIFY_EMAIL=0 turns it off
      verifyEmail: process.env.NEXA_VERIFY_EMAIL !== '0',
      ...servicesFromEnv(),
    });
    const server = early;
    for (const l of cloud.server.listeners('upgrade')) server.on('upgrade', l);
    handle = cloud.handle;
    console.log(`Astute Nexa online is running on port ${port}, ready in ${((Date.now() - startedAt) / 1000).toFixed(1)} seconds. Workspaces are stored in ${dataDir}/workspaces`);
    if (store) store.start({ release: cloud.release });
    // A clean stop when the host replaces this copy (a deploy) or stops it: no new connections, an answer right away
    // for requests that were waiting on news (a Shield computer's check-in), each workspace file closed so its last
    // changes are in it, then the last save to GitHub. Without this, a waiting check-in ends in a 502 on every deploy.
    const finish = async () => {
      if (stopping) return; stopping = true;
      console.log('Stopping: answering waiting requests and closing workspaces...');
      server.close();
      server.closeIdleConnections();
      try { cloud.close(); } catch (e) { console.error('Could not close every workspace: ' + e.message); }
      if (store) { console.log('Saving workspaces to GitHub before stopping...'); await store.stop(); }
      await new Promise((r) => setTimeout(r, 300)); // lets those last answers leave
      server.closeAllConnections();
      process.exit(0);
    };
    process.on('SIGTERM', finish);
    process.on('SIGINT', finish);
    return server;
  }).catch((e) => { console.error('Astute Nexa could not start: ' + e.message); process.exit(1); });
}

// Render's proxy (and most others) keeps connections to the server open and reuses them. Node closes an idle one
// after 5 seconds, so now and then the proxy sends a request down a connection that is closing, and the visitor or a
// Shield computer gets a 502. Keeping them longer than the proxy does stops that. headersTimeout must be longer still.
function keepAlive(server) {
  server.keepAliveTimeout = 120 * 1000;
  server.headersTimeout = 121 * 1000;
  return server;
}

// The page a visitor gets in the few seconds while the online version starts. It reloads itself.
function starting(req, res) {
  const json = req.url.startsWith('/cloud/config') || req.url.startsWith('/api/') || (req.headers.accept || '').includes('application/json');
  res.writeHead(503, { 'Content-Type': json ? 'application/json' : 'text/html; charset=utf-8', 'Retry-After': '5', 'Cache-Control': 'no-store' });
  res.end(json ? '{"starting":true,"error":"Astute Nexa is starting. Try again in a few seconds."}'
    : '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="4">'
      + '<title>Astute Nexa is starting</title><body style="font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;color:#1B1F3B;background:#F6F7FB">'
      + '<div style="text-align:center"><b style="font-size:20px">Astute Nexa is starting</b><p>This page opens by itself in a few seconds.</p></div>');
}

// Writes the exit code when the online version stops on its own, so the log tells a stop by Nexa (a code here)
// from the host ending it (no line here). Errors already print their own stack.
let exitWatched = false;
function watchExit() {
  if (exitWatched) return;
  exitWatched = true;
  process.on('exit', (code) => { if (code) console.error(`Astute Nexa stopped with exit code ${code}.`); });
}

function openBrowser(url) {
  const { spawn } = require('node:child_process');
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref(); } catch { /* no browser available */ }
}

if (require.main === module) start({ open: process.env.NEXA_OPEN === '1' });
module.exports = { onlineCallsUrl, start, servicesFromEnv, settingWarnings, secretKeyFor, keepAlive };
