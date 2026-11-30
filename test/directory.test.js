'use strict';
// Directory sync (SCIM 2.0) and single sign-on (OpenID Connect), against a pretend identity provider.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { startServer, setupOwner, addUser, PW } = require('./helpers');
const { privateIp, parseDomains } = require('../server/directory');

const SCIM = 'application/scim+json';
const ISSUER = 'https://login.example-idp.test/tenant/v2.0';
const CLIENT_ID = 'nexa-client-id';
const SECRET = 'idp-client-secret';

async function proServer(opts = {}) {
  const srv = await startServer({ requirePlan: true, secretKey: 'test-secret-key', oidcInsecure: true, ...opts });
  const owner = await setupOwner(srv);
  srv.store.run("UPDATE meta SET v = 'pro' WHERE k = 'plan'");
  return { srv, owner };
}
const scim = (srv, token) => async (method, path, body) => {
  const r = await fetch(srv.base + '/scim/v2' + path, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': SCIM } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* empty */ }
  return { status: r.status, body: json, headers: r.headers };
};
async function withScim() {
  const { srv, owner } = await proServer();
  const t = await owner.post('/api/admin/scim/token', {});
  assert.strictEqual(t.status, 200, JSON.stringify(t.body));
  return { srv, owner, s: scim(srv, t.body.token), token: t.body.token };
}
const newUser = (email, extra = {}) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: email, name: { givenName: 'Sam', familyName: 'Sync' }, emails: [{ value: email, type: 'work', primary: true }], active: true, ...extra });

test('directory sync needs a token, and Pro', async () => {
  const { srv, owner } = await proServer();
  let r = await scim(srv)('GET', '/Users');
  assert.strictEqual(r.status, 401);
  assert.match(r.body.detail, /off/);
  const t = await owner.post('/api/admin/scim/token', {});
  r = await scim(srv, 'nxs_wrong')('GET', '/Users');
  assert.strictEqual(r.status, 401);
  r = await scim(srv, t.body.token)('GET', '/Users');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type').split(';')[0], SCIM);
  // leaving Pro stops sync
  srv.store.run("UPDATE meta SET v = 'free' WHERE k = 'plan'");
  r = await scim(srv, t.body.token)('GET', '/Users');
  assert.strictEqual(r.status, 403);
  assert.strictEqual((await owner.post('/api/admin/scim/token', {})).status, 402);
  // only owners make tokens
  srv.store.run("UPDATE meta SET v = 'pro' WHERE k = 'plan'");
  const admin = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  assert.strictEqual((await admin.post('/api/admin/scim/token', {})).status, 403);
  assert.strictEqual((await admin.get('/api/admin/directory')).status, 200);
  // turning it off kills the token
  await owner.delete('/api/admin/scim/token');
  assert.strictEqual((await scim(srv, t.body.token)('GET', '/Users')).status, 401);
  await srv.stop();
});

test('the identity provider adds, finds, changes, turns off and removes people', async () => {
  const { srv, owner, s } = await withScim();
  const sp = await s('GET', '/ServiceProviderConfig');
  assert.strictEqual(sp.body.patch.supported, true);
  assert.strictEqual((await s('GET', '/ResourceTypes')).body.totalResults, 2);
  assert.strictEqual((await s('GET', '/Schemas')).body.totalResults, 2);

  let r = await s('POST', '/Users', newUser('sam@corp.example', { externalId: 'ext-1', title: 'Analyst' }));
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const id = r.body.id;
  assert.strictEqual(r.body.userName, 'sam@corp.example');
  assert.strictEqual(r.body.displayName, 'Sam Sync');
  assert.strictEqual(r.body.active, true);
  assert.strictEqual(r.body.externalId, 'ext-1');
  assert.ok(r.headers.get('location').endsWith('/scim/v2/Users/' + id));
  // an ordinary member with no password, in the main channels, counted like anyone else
  const row = srv.store.one('SELECT * FROM users WHERE id = ?', id);
  assert.strictEqual(row.role, 'member');
  assert.strictEqual(row.pass_hash, 'sso$none');
  const people = await owner.get('/api/admin/overview');
  assert.ok(people.body.counts.member >= 1);
  assert.ok(srv.store.one("SELECT COUNT(*) AS n FROM channel_members m JOIN channels c ON c.id = m.channel_id WHERE c.name = 'general' AND m.user_id = ?", id).n === 1);

  assert.strictEqual((await s('POST', '/Users', newUser('SAM@corp.example'))).status, 409);
  assert.strictEqual((await s('POST', '/Users', newUser('not-an-email', { emails: [] }))).status, 400);

  // the filters identity providers send
  for (const f of ['userName eq "sam@corp.example"', 'externalId eq "ext-1"', 'emails[type eq "work"].value eq "Sam@Corp.example"', 'emails.value eq "sam@corp.example"']) {
    r = await s('GET', '/Users?filter=' + encodeURIComponent(f));
    assert.strictEqual(r.body.totalResults, 1, f);
    assert.strictEqual(r.body.Resources[0].id, id);
  }
  assert.strictEqual((await s('GET', '/Users?filter=' + encodeURIComponent('userName eq "nobody@corp.example"'))).body.totalResults, 0);
  assert.strictEqual((await s('GET', '/Users?filter=' + encodeURIComponent('title co "x"'))).status, 400);
  r = await s('GET', '/Users?startIndex=1&count=1');
  assert.strictEqual(r.body.itemsPerPage, 1);
  assert.ok(r.body.totalResults >= 2);

  // one style: capitalised op names, string booleans, a path per change
  r = await s('PATCH', '/Users/' + id, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [
    { op: 'Replace', path: 'displayName', value: 'Samantha Sync' }, { op: 'Replace', path: 'title', value: 'Lead' }, { op: 'Add', path: 'emails[type eq "work"].value', value: 'samantha@corp.example' }] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.displayName, 'Samantha Sync');
  assert.strictEqual(r.body.userName, 'samantha@corp.example');
  assert.strictEqual(r.body.title, 'Lead');

  // signed in people are signed out when turned off
  const sid = srv.store.one('SELECT id FROM users WHERE id = ?', id).id;
  srv.store.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)', 'hash-x', sid, Date.now(), Date.now() + 1e6, 't');
  r = await s('PATCH', '/Users/' + id, { Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
  assert.strictEqual(r.body.active, false);
  assert.strictEqual(srv.store.one('SELECT status FROM users WHERE id = ?', id).status, 'disabled');
  assert.strictEqual(srv.store.one('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', id).n, 0);
  // another style: no path, a value object
  r = await s('PATCH', '/Users/' + id, { Operations: [{ op: 'replace', value: { active: true, 'name.familyName': 'Synced' } }] });
  assert.strictEqual(r.body.active, true);
  assert.strictEqual(r.body.displayName, 'Samantha Synced');

  // a full replace
  r = await s('PUT', '/Users/' + id, newUser('samantha@corp.example', { displayName: 'Sam S', active: true }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.displayName, 'Sam S');
  assert.strictEqual(r.body.title, undefined);

  // the last owner can't be turned off or removed by the directory
  const ownerId = srv.store.one("SELECT id FROM users WHERE role = 'owner'").id;
  assert.strictEqual((await s('PATCH', '/Users/' + ownerId, { Operations: [{ op: 'replace', path: 'active', value: false }] })).status, 400);
  assert.strictEqual((await s('DELETE', '/Users/' + ownerId)).status, 400);

  // removing wipes the person and hides them from the directory
  assert.strictEqual((await s('DELETE', '/Users/' + id)).status, 204);
  assert.strictEqual((await s('GET', '/Users/' + id)).status, 404);
  assert.strictEqual((await s('GET', '/Users?filter=' + encodeURIComponent('userName eq "samantha@corp.example"'))).body.totalResults, 0);
  // the email is free again
  assert.strictEqual((await s('POST', '/Users', newUser('samantha@corp.example'))).status, 201);
  const log = srv.store.all("SELECT action FROM audit WHERE action LIKE 'directory.%'").map((a) => a.action);
  assert.ok(log.includes('directory.user_added') && log.includes('directory.user_removed') && log.includes('directory.user_turned_off'));
  await srv.stop();
});

test('groups sync, and one group can make its members admins', async () => {
  const { srv, owner, s } = await withScim();
  const a = (await s('POST', '/Users', newUser('a@corp.example'))).body.id;
  const b = (await s('POST', '/Users', newUser('b@corp.example'))).body.id;
  let r = await s('POST', '/Groups', { displayName: 'Nexa Admins', externalId: 'g-ext', members: [{ value: a }] });
  assert.strictEqual(r.status, 201);
  const gid = r.body.id;
  assert.deepStrictEqual(r.body.members.map((m) => m.value), [a]);
  assert.strictEqual((await s('POST', '/Groups', { displayName: 'nexa admins' })).status, 409);
  assert.strictEqual((await s('GET', '/Groups?filter=' + encodeURIComponent('displayName eq "Nexa Admins"'))).body.totalResults, 1);
  r = await s('GET', '/Groups?excludedAttributes=members');
  assert.strictEqual(r.body.Resources[0].members, undefined);

  // the owner picks the admin group
  assert.strictEqual((await owner.patch('/api/admin/scim', { admin_group: gid })).status, 200);
  assert.strictEqual(srv.store.one('SELECT role FROM users WHERE id = ?', a).role, 'admin');
  assert.strictEqual(srv.store.one('SELECT role FROM users WHERE id = ?', b).role, 'member');
  // the provider adds a member
  await s('PATCH', '/Groups/' + gid, { Operations: [{ op: 'Add', path: 'members', value: [{ value: b }] }] });
  assert.strictEqual(srv.store.one('SELECT role FROM users WHERE id = ?', b).role, 'admin');
  // providers remove one this way
  await s('PATCH', '/Groups/' + gid, { Operations: [{ op: 'remove', path: `members[value eq "${a}"]` }] });
  assert.strictEqual(srv.store.one('SELECT role FROM users WHERE id = ?', a).role, 'member');
  // rename, replace members
  r = await s('PUT', '/Groups/' + gid, { displayName: 'IT Admins', members: [{ value: a }] });
  assert.strictEqual(r.body.displayName, 'IT Admins');
  assert.strictEqual(srv.store.one('SELECT role FROM users WHERE id = ?', a).role, 'admin');
  assert.strictEqual(srv.store.one('SELECT role FROM users WHERE id = ?', b).role, 'member');
  // the user shows its groups
  assert.deepStrictEqual((await s('GET', '/Users/' + a)).body.groups.map((g) => g.display), ['IT Admins']);
  // the owner is never demoted by a group
  const ownerId = srv.store.one("SELECT id FROM users WHERE role = 'owner'").id;
  await s('PATCH', '/Groups/' + gid, { Operations: [{ op: 'add', path: 'members', value: [{ value: ownerId }] }, { op: 'remove', path: `members[value eq "${ownerId}"]` }] });
  assert.strictEqual(srv.store.one('SELECT role FROM users WHERE id = ?', ownerId).role, 'owner');
  // deleting the group puts its admins back to members
  assert.strictEqual((await s('DELETE', '/Groups/' + gid)).status, 204);
  assert.strictEqual(srv.store.one('SELECT role FROM users WHERE id = ?', a).role, 'member');
  const d = await owner.get('/api/admin/directory');
  assert.strictEqual(d.body.scim.admin_group, null);
  assert.strictEqual(d.body.scim.people, 2);
  assert.strictEqual((await s('PATCH', '/Groups/nope', { Operations: [] })).status, 404);
  await srv.stop();
});

// ---------- a pretend identity provider ----------
function fakeIdp({ alg = 'RS256' } = {}) {
  const { privateKey, publicKey } = alg.startsWith('ES') ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }) : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg };
  const idp = { claims: {}, codes: new Map(), calls: [], tokenAuth: null, privateKey };
  idp.sign = (claims, key = privateKey, header = { alg, kid: 'k1', typ: 'JWT' }) => {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const data = enc(header) + '.' + enc(claims);
    const sig = alg.startsWith('ES') ? crypto.sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }) : crypto.sign('sha256', Buffer.from(data), key);
    return data + '.' + sig.toString('base64url');
  };
  idp.fetch = async (url, init = {}) => {
    idp.calls.push(String(url));
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (url === ISSUER + '/.well-known/openid-configuration') {
      return json({ issuer: ISSUER, authorization_endpoint: 'https://login.example-idp.test/authorize', token_endpoint: 'https://login.example-idp.test/token', jwks_uri: 'https://login.example-idp.test/keys', token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'] });
    }
    if (url === 'https://login.example-idp.test/keys') return json({ keys: [jwk] });
    if (url === 'https://login.example-idp.test/token') {
      idp.tokenAuth = init.headers.Authorization;
      const body = new URLSearchParams(String(init.body));
      const c = idp.codes.get(body.get('code'));
      if (!c) return json({ error: 'invalid_grant' }, 400);
      idp.verifier = body.get('code_verifier');
      return json({ id_token: c.token || idp.sign({ iss: ISSUER, aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 300, iat: Math.floor(Date.now() / 1000), nonce: c.nonce, ...c.claims }) });
    }
    return json({ error: 'not found' }, 404);
  };
  return idp;
}

async function ssoServer(cfg = {}, idpOpts) {
  const idp = fakeIdp(idpOpts);
  const { srv, owner } = await proServer({ oidcFetch: idp.fetch });
  const r = await owner.put('/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, client_secret: SECRET, domains: 'corp.example', ...cfg });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return { srv, owner, idp };
}
/** Goes through a sign-in in a pretend browser. Returns the final response and the session cookie. */
async function signIn(srv, idp, claims, { query = '', token, tamper } = {}) {
  let r = await fetch(srv.base + '/auth/sso/start' + query, { redirect: 'manual' });
  assert.strictEqual(r.status, 302);
  const to = new URL(r.headers.get('location'));
  const stateCookie = r.headers.getSetCookie()[0].split(';')[0];
  const code = 'code-' + Math.random();
  const nonce = to.searchParams.get('nonce');
  idp.codes.set(code, { claims, nonce, token: token && token(nonce) });
  const state = tamper === 'state' ? 'other' : to.searchParams.get('state');
  r = await fetch(srv.base + `/auth/sso/callback?code=${code}&state=${state}`, { redirect: 'manual', headers: { cookie: tamper === 'cookie' ? '' : stateCookie } });
  const sid = (r.headers.getSetCookie().find((c) => c.startsWith('nexa_sid=') && !c.startsWith('nexa_sid=;')) || '').split(';')[0];
  return { r, to, sid, text: r.status === 302 ? '' : await r.text() };
}

test('owners set up single sign-on; it checks the provider, and keeps the secret locked', async () => {
  const idp = fakeIdp();
  const { srv, owner } = await proServer({ oidcFetch: idp.fetch });
  let r = await owner.put('/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, client_secret: SECRET, domains: '' });
  assert.strictEqual(r.status, 400);
  r = await owner.put('/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, client_secret: SECRET, domains: 'not a domain!' });
  assert.strictEqual(r.status, 400);
  r = await owner.put('/api/admin/sso', { issuer: 'https://login.example-idp.test/wrong', client_id: CLIENT_ID, client_secret: SECRET, domains: 'corp.example' });
  assert.strictEqual(r.status, 400);
  r = await owner.put('/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, client_secret: SECRET, domains: '@Corp.example, corp.example' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const stored = srv.store.one("SELECT v FROM meta WHERE k = 'sso_oidc'").v;
  assert.ok(!stored.includes(SECRET), 'the secret is not stored as plain text');
  const d = (await owner.get('/api/admin/directory')).body.sso;
  assert.strictEqual(d.configured, true);
  assert.deepStrictEqual(d.domains, ['corp.example']);
  assert.strictEqual(d.secret_saved, true);
  assert.strictEqual(d.client_secret, undefined);
  assert.ok(d.redirect_uri.endsWith('/auth/sso/callback'));
  // saving again without the secret keeps it
  assert.strictEqual((await owner.put('/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, domains: 'corp.example', label: 'Contoso' })).status, 200);
  const st = (await srv.client().get('/api/state')).body.workspaceSso;
  assert.deepStrictEqual(st, { label: 'Contoso', start: '/auth/sso/start', required: false, domains: ['corp.example'] });
  // admins can see but not change it
  const admin = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  assert.strictEqual((await admin.put('/api/admin/sso', { issuer: ISSUER, client_id: 'x', client_secret: 'y', domains: 'evil.example' })).status, 403);
  assert.strictEqual((await admin.delete('/api/admin/sso')).status, 403);
  await srv.stop();

  // with no NEXA_SECRET_KEY, saving is refused rather than keeping the secret in the clear
  const srv2 = await startServer({ requirePlan: true, oidcInsecure: true, oidcFetch: idp.fetch });
  const o2 = await setupOwner(srv2);
  srv2.store.run("UPDATE meta SET v = 'pro' WHERE k = 'plan'");
  assert.strictEqual((await o2.put('/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, client_secret: SECRET, domains: 'corp.example' })).status, 503);
  srv2.store.run("UPDATE meta SET v = 'free' WHERE k = 'plan'");
  assert.strictEqual((await o2.put('/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, client_secret: SECRET, domains: 'corp.example' })).status, 402);
  await srv2.stop();
});

test('signing in through the provider: new and existing people, with PKCE and a checked ID token', async () => {
  const { srv, idp } = await ssoServer();
  const { r, to, sid } = await signIn(srv, idp, { email: 'newbie@corp.example', name: 'New Bie' });
  assert.strictEqual(to.origin + to.pathname, 'https://login.example-idp.test/authorize');
  assert.strictEqual(to.searchParams.get('code_challenge_method'), 'S256');
  assert.strictEqual(to.searchParams.get('client_id'), CLIENT_ID);
  assert.ok(to.searchParams.get('redirect_uri').endsWith('/auth/sso/callback'));
  // the verifier sent to the provider matches the challenge in the first redirect
  assert.strictEqual(crypto.createHash('sha256').update(idp.verifier).digest('base64url'), to.searchParams.get('code_challenge'));
  assert.strictEqual(idp.tokenAuth, 'Basic ' + Buffer.from(CLIENT_ID + ':' + SECRET).toString('base64'));
  assert.strictEqual(r.status, 302);
  assert.strictEqual(r.headers.get('location'), '/#/home');
  assert.ok(sid);
  const me = await fetch(srv.base + '/api/state', { headers: { cookie: sid } }).then((x) => x.json());
  assert.strictEqual(me.user.email, 'newbie@corp.example');
  assert.strictEqual(me.user.role, 'member');
  assert.strictEqual(me.user.name, 'New Bie');

  // some providers only send preferred_username; the same person signs in again into the same account
  const again = await signIn(srv, idp, { preferred_username: 'NEWBIE@corp.example' });
  assert.ok(again.sid);
  assert.strictEqual(srv.store.one("SELECT COUNT(*) AS n FROM users WHERE email = 'newbie@corp.example'").n, 1);
  // an existing person with a password can also use the provider
  const olive = await signIn(srv, idp, { email: 'olive@test.example' });
  assert.strictEqual(olive.r.status, 403, 'test.example is not one of the domains');
  await srv.stop();
});

test('single sign-on refuses bad answers', async () => {
  const { srv, idp } = await ssoServer();
  const now = () => Math.floor(Date.now() / 1000);
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const cases = [
    ['a token signed by someone else', { token: (nonce) => idp.sign({ iss: ISSUER, aud: CLIENT_ID, exp: now() + 300, nonce, email: 'x@corp.example' }, other) }, /signature/],
    ['an unsigned token', { token: (nonce) => idp.sign({ iss: ISSUER, aud: CLIENT_ID, exp: now() + 300, nonce, email: 'x@corp.example' }, undefined, { alg: 'none' }).replace(/\.[^.]*$/, '.') }, /signature/],
    ['a token for another app', { token: (nonce) => idp.sign({ iss: ISSUER, aud: 'someone-else', exp: now() + 300, nonce, email: 'x@corp.example' }) }, /different app/],
    ['a token from another issuer', { token: (nonce) => idp.sign({ iss: 'https://evil.test', aud: CLIENT_ID, exp: now() + 300, nonce, email: 'x@corp.example' }) }, /different issuer/],
    ['an expired token', { token: (nonce) => idp.sign({ iss: ISSUER, aud: CLIENT_ID, exp: now() - 600, nonce, email: 'x@corp.example' }) }, /expired/],
    ['a token for another sign-in', { token: () => idp.sign({ iss: ISSUER, aud: CLIENT_ID, exp: now() + 300, nonce: 'old', email: 'x@corp.example' }) }, /doesn.t answer/],
    ['a changed state', { tamper: 'state' }, /took too long/],
    ['a missing state cookie', { tamper: 'cookie' }, /took too long/],
  ];
  for (const [what, opt, why] of cases) {
    const { r, sid, text } = await signIn(srv, idp, { email: 'x@corp.example' }, opt);
    assert.ok(r.status >= 400, what);
    assert.strictEqual(sid, '', what);
    assert.match(text, why, what);
  }
  const unverified = await signIn(srv, idp, { email: 'x@corp.example', email_verified: false });
  assert.strictEqual(unverified.r.status, 400);
  const otherDomain = await signIn(srv, idp, { email: 'x@elsewhere.example' });
  assert.strictEqual(otherDomain.r.status, 403);
  assert.strictEqual(srv.store.one("SELECT COUNT(*) AS n FROM users WHERE email = 'x@corp.example'").n, 0);
  await srv.stop();
});

test('without automatic accounts, only people already here or invited get in', async () => {
  const { srv, owner, idp } = await ssoServer({ jit: false }, { alg: 'ES256' });
  const stranger = await signIn(srv, idp, { email: 'stranger@corp.example' });
  assert.strictEqual(stranger.r.status, 403);
  const inv = await owner.post('/api/invites', { email: 'guest1@corp.example', role: 'guest' });
  const token = inv.body.path.split('/').pop();
  const wrong = await signIn(srv, idp, { email: 'someone@corp.example' }, { query: '?invite=' + token });
  assert.strictEqual(wrong.r.status, 403);
  const ok = await signIn(srv, idp, { email: 'guest1@corp.example', name: 'Gus' }, { query: '?invite=' + token });
  assert.strictEqual(ok.r.status, 302, ok.text);
  assert.strictEqual(srv.store.one("SELECT role FROM users WHERE email = 'guest1@corp.example'").role, 'guest');
  // directory-provisioned people get in
  srv.store.run("INSERT INTO users (id, email, name, pass_hash, role, created_at) VALUES ('u_dir', 'dir@corp.example', 'Dir', 'sso$none', 'member', 1)");
  assert.strictEqual((await signIn(srv, idp, { email: 'dir@corp.example' })).r.status, 302);
  srv.store.run("UPDATE users SET status = 'disabled' WHERE id = 'u_dir'");
  assert.strictEqual((await signIn(srv, idp, { email: 'dir@corp.example' })).r.status, 403);
  await srv.stop();
});

test('requiring single sign-on stops passwords for those domains, but never locks out owners', async () => {
  const { srv, owner, idp } = await ssoServer({ domains: 'corp.example, test.example' });
  const mem = await addUser(srv, owner, 'mem@corp.example', 'member', 'Mem Ber');
  const inv = await owner.post('/api/invites', { email: 'later@corp.example', role: 'member' });
  assert.strictEqual((await owner.put('/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, domains: 'corp.example, test.example', enforce: true })).status, 200);
  assert.strictEqual((await srv.client().get('/api/state')).body.workspaceSso.required, true);

  // a member can't use a password
  let r = await srv.client().post('/api/login', { email: 'mem@corp.example', password: PW });
  assert.strictEqual(r.status, 403);
  assert.match(r.body.error, /signs in with/);
  // a wrong password still reads as wrong, so this doesn't tell anyone who has an account
  r = await srv.client().post('/api/login', { email: 'mem@corp.example', password: 'nope nope nope 1' });
  assert.strictEqual(r.status, 401);
  // the owner (also on a listed domain) can
  r = await srv.client().post('/api/login', { email: 'olive@test.example', password: PW });
  assert.strictEqual(r.status, 200);
  // new accounts with a password are refused for those domains
  const token = inv.body.path.split('/').pop();
  r = await srv.client().post(`/api/invites/${token}/accept`, { name: 'Later', password: PW });
  assert.strictEqual(r.status, 403);
  const join = srv.store.one("SELECT v FROM meta WHERE k = 'join_token'").v;
  r = await srv.client().post('/api/join/' + join, { name: 'J', email: 'j@corp.example', password: PW });
  assert.strictEqual(r.status, 403);
  r = await srv.client().post('/api/join/' + join, { name: 'J', email: 'j@other.example', password: PW });
  assert.strictEqual(r.status, 201);
  // Google or Apple can't be used to get round it
  assert.throws(() => srv.ssoSignIn({ email: 'mem@corp.example', ua: 't' }), /signs in with/);
  srv.store.run("UPDATE users SET email_checked = 1 WHERE email = 'olive@test.example'"); // so Google sign-in keeps her password
  assert.ok(srv.ssoSignIn({ email: 'olive@test.example', ua: 't' }));
  // the provider still works
  assert.strictEqual((await signIn(srv, idp, { email: 'mem@corp.example' })).r.status, 302);
  // a session made before keeps working until it ends; turning SSO off brings passwords back
  assert.strictEqual((await mem.get('/api/state')).body.user.email, 'mem@corp.example');
  await owner.delete('/api/admin/sso');
  assert.strictEqual((await srv.client().post('/api/login', { email: 'mem@corp.example', password: PW })).status, 200);
  assert.strictEqual((await srv.client().get('/api/state')).body.workspaceSso, null);
  await srv.stop();
});

test('sign-in keeps working after leaving Pro, so nobody is locked out', async () => {
  const { srv, idp } = await ssoServer();
  srv.store.run("UPDATE meta SET v = 'free' WHERE k = 'plan'");
  assert.strictEqual((await signIn(srv, idp, { email: 'still@corp.example' })).r.status, 302);
  await srv.stop();
});

test('address checks keep the provider on the public internet', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) assert.ok(privateIp(ip), ip);
  for (const ip of ['8.8.8.8', '20.190.128.1', '2606:4700::1111']) assert.ok(!privateIp(ip), ip);
  assert.deepStrictEqual(parseDomains('@A.com, b.com;a.com'), ['a.com', 'b.com']);
});

test('the server refuses provider addresses that are not public https', async () => {
  const srv = await startServer({ requirePlan: true, secretKey: 'k' });
  const owner = await setupOwner(srv);
  srv.store.run("UPDATE meta SET v = 'pro' WHERE k = 'plan'");
  for (const issuer of ['http://login.example.com', 'https://127.0.0.1/x', 'https://user:pw@login.example.com', 'not a url']) {
    const r = await owner.put('/api/admin/sso', { issuer, client_id: 'c', client_secret: 's', domains: 'corp.example' });
    assert.strictEqual(r.status, 400, issuer);
  }
  await srv.stop();
});
