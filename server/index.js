'use strict';
// Start Astute Nexa. Settings come from environment variables (see README).
const path = require('node:path');
const os = require('node:os');
const { createServer } = require('./app');
const { proxyHops } = require('./proxy');
const PKG_VERSION = require('../package.json').version;

/** Mail, Claude AI and stock image settings, from the environment. See deploy/MAIL.md and deploy/PRO.md. */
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
    // Pro: your own email domain, added to Brevo with the same key that sends mail (deploy/MAIL.md)
    mailDomainApi: String(env.NEXA_BREVO_API_KEY || '').trim() ? require('./mail-domains').createBrevoDomains(String(env.NEXA_BREVO_API_KEY).trim()) : null,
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
  const billing = require('./billing').billingFromEnv(process.env);
  if (billing) console.log(`Card payments through Stripe are on${billing.testMode ? ' in test mode' : ''}.`);
  const svc = servicesFromEnv();
  console.log(`Outside email: sending ${svc.mailVia ? `on (${svc.mailVia === 'brevo' ? 'Brevo' : 'SMTP'})` : 'off'}, receiving ${svc.inbound ? 'on' : 'off'}. Claude AI ${svc.ai ? 'on' : 'off'}.`);
  if (svc.mailVia === 'brevo' && !svc.smtpFrom) console.log('Outside email: set NEXA_MAIL_FROM to the sender address you verified in Brevo, or Brevo will refuse the mail.');
  if (svc.mailVia === 'smtp' && process.env.RENDER && !process.env.NEXA_SMTP_OK) console.log("Outside email: Render's free plan blocks mail ports, so SMTP may time out there. Use NEXA_BREVO_API_KEY instead (see deploy/MAIL.md).");
  if (process.env.NEXA_CLOUD === '1') return startCloud({ port, host, dataDir, billing });
  const { server } = createServer({
    dbPath: path.join(dataDir, 'nexa.db'),
    secureCookies: process.env.NEXA_SECURE_COOKIES === '1',
    trustProxy: proxyHops(),
    ...servicesFromEnv(),
    maxUpload: (+process.env.NEXA_MAX_UPLOAD_MB || 100) * 1024 * 1024,
    quotaBytes: (+process.env.NEXA_QUOTA_GB || 0) * 1024 ** 3,
    onlineCalls: onlineCallsUrl(host),
    billing,
  });
  if (updater.enabled()) updater.watch({ dataDir, baseDir: process.env.NEXA_APP_BASE || ownDir, version: PKG_VERSION });
  server.listen(port, host, () => {
    const url = `http://localhost:${port}`;
    console.log(`\n  Astute Nexa is running at ${url}\n  Your data is stored in ${dataDir}\n  Press Ctrl+C to stop.\n`);
    if (open) openBrowser(url);
  });
  return server;
}

// Nexa that only this computer can reach (the desktop app, or HOST=127.0.0.1) can't call anyone else,
// so its call buttons open the free online version instead. NEXA_ONLINE_URL=off turns that off.
const DEFAULT_ONLINE = 'https://astute-nexa.onrender.com';
function onlineCallsUrl(host, env = process.env) {
  const v = env.NEXA_ONLINE_URL;
  if (v === 'off' || v === '0') return null;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return null;
  try { const u = new URL(v || DEFAULT_ONLINE); return u.protocol === 'https:' ? u.origin : null; } catch { return null; }
}

// Many workspaces on one server, for the online version. See deploy/README.md.
// With NEXA_GITHUB_REPO set, data is kept in a private GitHub repo (see deploy/RENDER.md).
function startCloud({ port, host, dataDir, billing }) {
  const { createCloud, providersFromEnv } = require('./cloud');
  const store = require('./github-store').githubStoreFromEnv(process.env, dataDir);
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
  const ready = store ? restore() : Promise.resolve();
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
      billing,
      ...servicesFromEnv(),
    });
    const { server } = cloud;
    server.listen(port, host, () => console.log(`Astute Nexa online is running on port ${port}. Workspaces are stored in ${dataDir}/workspaces`));
    if (store) {
      store.start({ release: cloud.release });
      let stopping = false;
      const finish = async () => {
        if (stopping) return; stopping = true;
        console.log('Saving workspaces to GitHub before stopping...');
        await store.stop();
        process.exit(0);
      };
      process.on('SIGTERM', finish);
      process.on('SIGINT', finish);
    }
    return server;
  }).catch((e) => { console.error('Astute Nexa could not start: ' + e.message); process.exit(1); });
}

function openBrowser(url) {
  const { spawn } = require('node:child_process');
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref(); } catch { /* no browser available */ }
}

if (require.main === module) start({ open: process.env.NEXA_OPEN === '1' });
module.exports = { onlineCallsUrl, start, servicesFromEnv };
