'use strict';
// Free and Pro: what each plan gets, and the workspace policies an owner can set on Pro.
//
// A workspace is on Pro when its meta 'plan' is 'pro' (set by the Stripe webhook, see server/billing.js).
// When plans are not enforced (a self-hosted server with no Stripe keys), every workspace gets everything.
// Limits come from the environment so they can change without a code change; see deploy/PRO.md.

const GB = 1024 ** 3;

const num = (v, dflt) => (v === undefined || v === '' || !Number.isFinite(+v) || +v < 0 ? dflt : +v);

/** Plan limits from the environment, with the defaults written in deploy/PRO.md. */
function limitsFromEnv(env = process.env) {
  return {
    free: {
      callPeople: num(env.NEXA_FREE_CALL_PEOPLE, 8),
      callMinutes: num(env.NEXA_FREE_CALL_MINUTES, 60), // 0 means no limit
      versionsKept: 100,
      mailPerDay: num(env.NEXA_MAIL_PER_DAY_FREE, 25),
      aiPerDay: 0,
    },
    pro: {
      callPeople: num(env.NEXA_PRO_CALL_PEOPLE, 16),
      callMinutes: 0,
      versionsKept: 500,
      mailPerDay: num(env.NEXA_MAIL_PER_DAY_PRO, 300),
      aiPerDay: num(env.NEXA_AI_DAILY_LIMIT, 100),
    },
  };
}

/** Pro storage per workspace: NEXA_PRO_WORKSPACE_GB, or 100 GB when it isn't set. */
function proStorageBytes(env = process.env) {
  return num(env.NEXA_PRO_WORKSPACE_GB, 100) * GB;
}

// Who may do what, on Pro. Free always uses the defaults, which match how Nexa worked before plans.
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

const PRO_FEATURES = ['storage', 'calls', 'recording', 'policies', 'audit_export', 'named_versions', 'branding', 'fonts', 'stock_images', 'ai'];

/**
 * @param {object} o
 * @param {(k: string) => string|undefined} o.getMeta
 * @param {(k: string, v: string) => void} o.setMeta
 * @param {boolean} o.enforced  true when Free and Pro differ (cloud, or Stripe keys set)
 * @param {object} [o.limits]   from limitsFromEnv
 * @param {boolean} [o.aiReady]   an Anthropic key is set
 * @param {boolean} [o.stockReady] stock image search is reachable
 */
function createPlan({ getMeta, setMeta, enforced, limits = limitsFromEnv(), aiReady = false, stockReady = true }) {
  const isPro = () => !enforced || getMeta('plan') === 'pro';
  const name = () => (isPro() ? 'pro' : 'free');
  const lim = () => (isPro() ? limits.pro : limits.free);
  function policies() {
    let saved = {};
    try { saved = JSON.parse(getMeta('policy') || '{}') || {}; } catch { saved = {}; }
    const out = { ...POLICY_DEFAULTS };
    if (isPro()) for (const k of Object.keys(POLICY_CHOICES)) if (POLICY_CHOICES[k].includes(saved[k])) out[k] = saved[k];
    return out;
  }
  function savedPolicies() {
    try { return { ...POLICY_DEFAULTS, ...(JSON.parse(getMeta('policy') || '{}') || {}) }; } catch { return { ...POLICY_DEFAULTS }; }
  }
  function setPolicies(changes) {
    const cur = savedPolicies();
    for (const [k, v] of Object.entries(changes || {})) {
      if (!POLICY_CHOICES[k]) continue;
      if (!POLICY_CHOICES[k].includes(v)) { const e = new Error(`"${v}" isn't a choice for ${k}.`); e.status = 400; throw e; }
      cur[k] = v;
    }
    setMeta('policy', JSON.stringify(cur));
    return policies();
  }
  // true when this person may do the thing the policy covers
  function allows(key, user) {
    const p = policies()[key];
    const admin = user && (user.role === 'owner' || user.role === 'admin');
    if (key === 'invite') return admin || (p === 'members' && user && user.role === 'member');
    return p === 'everyone' || admin;
  }
  function features() {
    const pro = isPro();
    return { plan: name(), enforced, pro, ai: pro && aiReady, aiReady, stock: pro && stockReady, list: pro ? PRO_FEATURES : [], limits: lim() };
  }
  return { isPro, name, limits: lim, policies, setPolicies, allows, features, enforced };
}

/** An error for a Pro-only action on a Free workspace. */
function needsPro(HttpError, what) {
  return new HttpError(402, `${what} is part of Nexa Pro. An owner can upgrade in People, under Plan.`);
}

module.exports = { createPlan, limitsFromEnv, proStorageBytes, needsPro, POLICY_DEFAULTS, POLICY_CHOICES, PRO_FEATURES };
