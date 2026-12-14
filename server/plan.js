'use strict';
// Plans and roles: what the Free plan gets, and what each role may do (set by an owner on the admin page).
//
// The free suite has one plan, Free. An add-on (server/addon.js) can add paid plans: a workspace is on Pro when
// its meta 'plan' is 'pro', which only an add-on sets, and the add-on supplies the Pro and larger limits.
// When plans are not enforced, every workspace gets everything the code here has.
// Free limits come from the environment so they can change without a code change.

const num = (v, dflt) => (v === undefined || v === '' || !Number.isFinite(+v) || +v < 0 ? dflt : +v);

/** Free plan limits from the environment, with these defaults. */
function limitsFromEnv(env = process.env) {
  return {
    free: {
      callPeople: num(env.NEXA_FREE_CALL_PEOPLE, 8),
      callMinutes: num(env.NEXA_FREE_CALL_MINUTES, 60), // 0 means no limit
      versionsKept: 100,
      mailPerDay: num(env.NEXA_MAIL_PER_DAY_FREE, 25),
      aiPerDay: 0,
    },
  };
}

// Who may do what. Owners can always do everything; for every other role an owner ticks what it may do
// on the admin page (Free and Pro alike). The defaults match how Nexa worked before roles could be set.
const PERM_ROLES = ['admin', 'member', 'guest'];
const PERMISSIONS = [
  { key: 'invite', label: 'Invite people', help: 'Make invite links. Only owners can invite admins.', defaults: { admin: true, member: false, guest: false } },
  { key: 'channels', label: 'Create channels', help: 'Start new crew chat channels in Huddle.', defaults: { admin: true, member: true, guest: true } },
  { key: 'outside_mail', label: 'Email outside addresses', help: 'Send Relay mail to people outside the workspace.', defaults: { admin: true, member: true, guest: true } },
  { key: 'public_links', label: 'Make public file links', help: 'Share a Vault file with anyone who has the link.', defaults: { admin: true, member: true, guest: true } },
  { key: 'call_links', label: 'Make guest call links', help: 'Invite people without an account into a call.', defaults: { admin: true, member: true, guest: true } },
  { key: 'call_notes', label: 'Take call notes', help: 'Turn on written notes in a call. Everyone in the call sees that notes are on.', defaults: { admin: true, member: true, guest: false } },
  { key: 'claude', label: 'Connect an AI assistant', help: 'Let their own AI assistant (Claude, ChatGPT or another MCP app) read and draft in Nexa as them. Edits to existing files wait for a person to accept.', defaults: { admin: true, member: true, guest: false } },
];
const PERM_KEYS = PERMISSIONS.map((p) => p.key);
const defaultMatrix = () => Object.fromEntries(PERMISSIONS.map((p) => [p.key, { ...p.defaults }]));

// The older per-workspace setting ('everyone' or 'admins' per action), still accepted by /api/settings/policies.
const POLICY_DEFAULTS = {
  invite: 'admins', // 'admins' | 'members': members may also invite members and guests
  public_links: 'everyone', // 'everyone' | 'admins': who can make a public link to a file they own
  call_links: 'everyone', // 'everyone' | 'admins': who can make a guest link to a call
  channels: 'everyone', // 'everyone' | 'admins': who can create channels
  outside_mail: 'everyone', // 'everyone' | 'admins': who can email addresses outside the workspace
};
const POLICY_CHOICES = {
  invite: ['admins', 'members'],
  public_links: ['everyone', 'admins'],
  call_links: ['everyone', 'admins'],
  channels: ['everyone', 'admins'],
  outside_mail: ['everyone', 'admins'],
};
function policyToRoles(key, v) {
  if (key === 'invite') return { admin: true, member: v === 'members', guest: false };
  return { admin: true, member: v === 'everyone', guest: v === 'everyone' };
}


/**
 * @param {object} o
 * @param {(k: string) => string|undefined} o.getMeta
 * @param {(k: string, v: string) => void} o.setMeta
 * @param {boolean} o.enforced  true when Free and Pro differ (cloud, or Stripe keys set)
 * @param {object} [o.limits]   from limitsFromEnv
 * @param {boolean|function} [o.aiReady]   an Anthropic key is set (the server's, or a function that also checks the workspace's own)
 * @param {boolean} [o.stockReady] stock image search is reachable
 */
function createPlan({ getMeta, setMeta, enforced, limits = limitsFromEnv(), proFeatures = [], aiReady = false, stockReady = true, enterprise = () => false }) {
  const isPro = () => !enforced || getMeta('plan') === 'pro';
  const name = () => (isPro() ? 'pro' : 'free');
  // enterprise() is true once a paid Enterprise workspace is marked set up; until then it has Pro limits
  const lim = () => (isPro() ? (enforced && enterprise() && limits.enterprise ? limits.enterprise : limits.pro || limits.free) : limits.free);
  // role -> permission -> allowed, for admin, member and guest
  function roleMatrix() {
    const out = defaultMatrix();
    let saved = null;
    try { saved = JSON.parse(getMeta('role_perms') || 'null'); } catch { saved = null; }
    if (saved && typeof saved === 'object') {
      for (const k of PERM_KEYS) for (const r of PERM_ROLES) if (saved[k] && typeof saved[k][r] === 'boolean') out[k][r] = saved[k][r];
    } else {
      // a workspace that set the older policies keeps what it chose
      let old = {};
      try { old = JSON.parse(getMeta('policy') || '{}') || {}; } catch { old = {}; }
      for (const k of Object.keys(POLICY_CHOICES)) if (POLICY_CHOICES[k].includes(old[k])) out[k] = policyToRoles(k, old[k]);
    }
    return out;
  }
  function setRoleMatrix(changes) {
    const cur = roleMatrix();
    for (const [k, roles] of Object.entries(changes || {})) {
      if (!PERM_KEYS.includes(k)) { const e = new Error(`"${k}" isn't a permission.`); e.status = 400; throw e; }
      if (!roles || typeof roles !== 'object') { const e = new Error(`Say which roles may ${k}.`); e.status = 400; throw e; }
      for (const [r, v] of Object.entries(roles)) {
        if (!PERM_ROLES.includes(r)) { const e = new Error(`"${r}" isn't a role you can set. Owners can always do everything.`); e.status = 400; throw e; }
        if (typeof v !== 'boolean') { const e = new Error('Use true or false.'); e.status = 400; throw e; }
        cur[k][r] = v;
      }
    }
    setMeta('role_perms', JSON.stringify(cur));
    return cur;
  }
  // the same settings in the older 'everyone' or 'admins' form
  function policies() {
    const m = roleMatrix();
    const out = { ...POLICY_DEFAULTS };
    for (const k of Object.keys(POLICY_CHOICES)) out[k] = k === 'invite' ? (m.invite.member ? 'members' : 'admins') : (m[k].member ? 'everyone' : 'admins');
    return out;
  }
  function setPolicies(changes) {
    const next = {};
    for (const [k, v] of Object.entries(changes || {})) {
      if (!POLICY_CHOICES[k]) continue;
      if (!POLICY_CHOICES[k].includes(v)) { const e = new Error(`"${v}" isn't a choice for ${k}.`); e.status = 400; throw e; }
      next[k] = policyToRoles(k, v);
    }
    setRoleMatrix(next);
    return policies();
  }
  // true when this person may do the thing the permission covers
  function allows(key, user) {
    if (!user) return false;
    if (user.role === 'owner') return true;
    const m = roleMatrix()[key];
    return !!(m && m[user.role]);
  }
  function features() {
    const pro = isPro();
    const ready = typeof aiReady === 'function' ? !!aiReady() : !!aiReady;
    return { plan: name(), enforced, pro, ai: pro && ready, aiReady: ready, stock: pro && stockReady, list: pro ? proFeatures : [], limits: lim() };
  }
  return { isPro, name, limits: lim, policies, setPolicies, roleMatrix, setRoleMatrix, allows, features, enforced };
}

/** An error for a Pro-only action on a Free workspace. */
function needsPro(HttpError, what) {
  return new HttpError(402, `${what} is part of Nexa Pro. An owner can upgrade in People, under Plan.`);
}

module.exports = { createPlan, limitsFromEnv, num, needsPro, POLICY_DEFAULTS, POLICY_CHOICES, PERMISSIONS, PERM_ROLES };
