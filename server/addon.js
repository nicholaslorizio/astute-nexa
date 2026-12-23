'use strict';
// Optional add-ons. Astute Nexa is the free suite; an add-on is a separate package that adds paid features
// to the same app. Nexa loads one when NEXA_ADDON names its folder, or when a folder named "addon" sits next
// to the app. Without one, every workspace is on Free and none of the add-on's routes exist.
//
// An add-on folder holds an index.js that exports:
//   name, version      what it is, for the startup log
//   api                the add-on interface it was written for (ADDON_API below)
//   init(link)         called first, with link.core(name) to load one of Nexa's server modules and
//                      link.pkg(name) to load a package Nexa installed, so both run on the same code
//   fromEnv(env)       its settings from the environment, passed to every workspace server as options
//   attach(ctx)        called once per workspace server; returns the hooks below
//   cloud(ctx)         optional: requests the cloud host passes it before any workspace is picked
//   publicDir          optional: a folder of browser files, served at /addon/ (addon.js is loaded on every page)
//
// Hooks (each optional; Nexa works the same without it):
//   attachApps(ctx)            more routes, once Huddle, Vault and accounts exist
//   afterChange()              after any request that may have changed people or AI agents
//   renamed({ userId, email, from, to })   after an owner or admin changes someone's name, to carry it to the
//                              person's other records
//   seatConfirm(change)        a 409 answer when a role or status change needs a confirm first, else null
//   settings()                 more fields for GET /api/settings
//   workspaceQuotaBytes()      storage for the whole workspace, or 0 for the server's own limit
//   ssoRequired(email, role), ssoLabel(), ssoPublicInfo()   a workspace that signs in through its own provider
//   mailDomains                sending and receiving as name@theirdomain (see server/relay-cadence.js)
//                              { fromFor(user), workspaceFrom(), routeForwarded(token, p) }; workspaceFrom() is the
//                              address the workspace's own notices (a password reset) come from, or null
//   seats                      { price(), sync(), perSeat(), counts(), committed() } for the seat confirms
//   guard                      { on(), before(user, tool, args), after(user, tool, args, result) } around AI tools
//   mcp                        { tools(user), call(user, name, args, ctx), instructions(user) }: more AI tools, listed only
//                              for the people tools(user) returns them for; their calls pass through guard and the log
//   home(user)                 more cards for the Home page: [{ id, title, icon, color, href, needs, needs_label, empty,
//                              items: [{ label, sub, href, tone }] }]; needs counts what waits on this person, for the
//                              "Needs you" row. Checked by shared/home.js: plain words, counts and links inside the app only
//   walled(user, fileId)       true when this person is walled off from that file or folder; Nexa asks it for a file and
//                              every folder above it, so a wall on a folder covers everything in it
//   mailAccounts               a person's own connected mail and calendar account: { sender(user) -> null or
//                              { label, address, send(msg, { messageId, threadId }) }, sendsInvites(userId) -> null or the
//                              calendar's name when it sends its own invitations, changed(user, change) } where change is
//                              { type: 'mail.state' | 'mail.deleted' | 'event.saved' | 'event.deleted' | 'event.rsvp', ... };
//                              attachApps gets relay (importMail, setMailState, removeMail, upsertEvent, deleteEvent, ...) to file
//                              what it brings in (see server/relay-cadence.js)
//   aiReady()                  true when the add-on can answer writing help for this workspace (for example with the
//                              workspace's own AI key), so the AI buttons in Write, Grid and Relay turn on
//   applyBilling(change)       a plan change for this workspace; true when something changed
//   gate(req)                  a reason to hold this request until the owner picks a paid plan (answered 402
//                              with plan_needed: true), or null; planNeeded() is true while the workspace waits
//   appAccess(req)             a reason this signed-in person may not use the add-on app this request is for (answered
//                              403 with app_off: true), or null; asked for every request after auth, so it must answer
//                              null quickly for anything that isn't one of its apps. If it throws, the request is refused.
//   appsOff(user)              the ids of apps (as in the browser's Nexa.APPS) this person may not use, so the menus leave
//                              them out; /api/state carries them as appsOff
//   enterpriseReady()          true once a larger plan's limits should apply
// and, on the add-on itself, limitsFromEnv() for its { pro, enterprise } limits and proFeatures, for server/plan.js
//   close()                    when the server stops
//
// In the browser, the add-on's addon.js can replace Nexa.pro (see public/js/pro.js). Relay calls
// Nexa.pro.mailTools({ messages, last, reload }) when it exists, and shows the node it returns above a conversation.
// Write, Grid and Deck call Nexa.pro.editorTools({ file, appId, canEdit, save, insert, showBanner, reload }) when it
// exists, and show the node it returns in the editor's header; insert(html) puts HTML at the cursor (Write only).
// Write, Grid and Relay call Nexa.pro.aiPanel({ tasks, getText(task), onInsert(text, replace), at }) for writing help: Write with
// write, rewrite, summarize and ask; Grid with sheet and ask, at being the cell the answer goes in; Relay with reply, write
// and rewrite, where getText('reply') is the conversation being answered.
// Vault calls Nexa.pro.vaultTabs() when it exists, and adds each { name, icon, href } it returns after its own tabs.
// Relay and Cadence call Nexa.pro.accountsPanel({ app: 'relay' | 'cadence', reload }) when it exists, and show the node it
// returns at the foot of their sidebar (connecting a mail or calendar account).
const fs = require('node:fs');
const path = require('node:path');

const ADDON_API = 1;
let cached;

/** The add-on folder to load: NEXA_ADDON, or ./addon next to the app. null when there is none. */
function addonDir(env = process.env) {
  const named = String(env.NEXA_ADDON || '').trim();
  if (named === 'off') return null;
  if (named) return path.resolve(named);
  const local = path.join(__dirname, '..', 'addon');
  return fs.existsSync(path.join(local, 'index.js')) ? local : null;
}

/** Loads the add-on once. Throws when NEXA_ADDON names a folder that isn't a usable add-on. */
function loadAddon(env = process.env, { dir = addonDir(env), log = null } = {}) {
  if (cached !== undefined && dir === (cached && cached.dir)) return cached;
  if (!dir) return (cached = null);
  if (!fs.existsSync(path.join(dir, 'index.js'))) throw new Error(`NEXA_ADDON is set to ${dir}, which has no index.js.`);
  const mod = require(dir);
  if (mod.api !== ADDON_API) throw new Error(`The add-on in ${dir} is for add-on interface ${mod.api}, and this Nexa runs ${ADDON_API}.`);
  if (typeof mod.attach !== 'function') throw new Error(`The add-on in ${dir} has no attach function.`);
  if (typeof mod.init === 'function') mod.init({ core: (name) => require(path.join(__dirname, name)), pkg: (name) => require(name), version: require('../package.json').version });
  cached = Object.assign(Object.create(mod), { dir });
  if (log) log(`Add-on: ${mod.name || path.basename(dir)}${mod.version ? ' ' + mod.version : ''} is on.`);
  return cached;
}

/** The browser half: /addon/<file> from the add-on's publicDir, and an empty /addon/addon.js without one. */
function serveAddon(app, express, addon, { cacheFor = () => 'no-cache' } = {}) {
  const dir = addon && addon.publicDir;
  // checked every time, or kept for a year when asked for with its fingerprint (server/assets.js)
  if (dir) app.use('/addon', express.static(dir, { index: false, setHeaders: (res) => res.setHeader('Cache-Control', cacheFor(res.req)) }));
  app.get('/addon/addon.js', (req, res) => res.type('application/javascript').set('Cache-Control', 'no-cache').send('/* no add-on */\n'));
}

module.exports = { loadAddon, addonDir, serveAddon, ADDON_API };
