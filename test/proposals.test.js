'use strict';
// Approve-first admin: AI agents and Nexa's red-flag checks propose changes to people, and only a person who is an
// owner or admin can approve them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { addon, startServer, setupOwner, addUser } = require('./helpers');
const { makeInject } = require('../server/mcp');

const DAY = 86400000;
const mcp = (srv, key) => async (name, args = {}) => {
  const r = await fetch(srv.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const b = await r.json();
  return { text: b.result.content[0].text, isError: b.result.isError };
};
const idOf = (text) => (text.match(/Proposal id (ap_[\w-]+)/) || [])[1];

test('approve-first admin', async (t) => {
  const srv = await startServer({ requirePlan: true });
  t.after(() => srv.stop());
  const { one, run } = srv.store;
  const owner = await setupOwner(srv);
  const admin = await addUser(srv, owner, 'ada@test.example', 'admin', 'Ada Admin');
  const member = await addUser(srv, owner, 'max@test.example', 'member', 'Max Member');
  const ids = Object.fromEntries((await owner.get('/api/users')).body.users.map((u) => [u.name.split(' ')[0], u.id]));
  const adaKey = (await admin.post('/api/claude/keys', { name: 'ChatGPT' })).body.key;
  const maxKey = (await member.post('/api/claude/keys', { name: 'Claude' })).body.key;
  const ada = mcp(srv, adaKey), max = mcp(srv, maxKey);
  const queue = async () => (await owner.get('/api/admin/proposals')).body;
  // no red flags in the way of these tests until the red-flag part turns them on
  await owner.patch('/api/admin/red-flags', { enabled: false });

  await t.test('an agent proposes an invite; nothing happens until an admin approves, who gets the link', async () => {
    const r = await ada('propose_invite', { email: 'new@test.example', role: 'member', reason: 'New hire starting Monday' });
    assert.equal(r.isError, false, r.text);
    const id = idOf(r.text);
    assert.ok(id);
    assert.equal(one("SELECT COUNT(*) AS n FROM invites WHERE email = 'new@test.example'").n, 0, 'no invite yet');
    const q = await queue();
    const p = q.open.find((x) => x.id === id);
    assert.equal(p.summary, 'Invite new@test.example as a member');
    assert.equal(p.agent.name, 'ChatGPT for Ada');
    assert.equal(p.for_user.name, 'Ada Admin');
    assert.equal(p.reason, 'New hire starting Monday');
    const ok = await owner.post(`/api/admin/proposals/${id}/approve`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.match(ok.body.invite.path, /#\/invite\//);
    assert.equal(one("SELECT COUNT(*) AS n FROM invites WHERE email = 'new@test.example'").n, 1);
    assert.equal((await owner.post(`/api/admin/proposals/${id}/approve`, {})).status, 409, 'only once');
    const ev = (await owner.get('/api/audit')).body.events;
    assert.ok(ev.find((e) => e.action === 'admin_proposal.created' && e.agent_name === 'ChatGPT for Ada'));
    assert.ok(ev.find((e) => e.action === 'admin_proposal.approved'));
    assert.ok(ev.find((e) => e.action === 'user.invited' && e.user_name === 'Olive Owner'), 'the change is made as the approver');
    assert.match((await ada('list_my_proposals')).text, /approved by Olive Owner/);
  });

  await t.test('an agent can never propose beyond its person\'s access', async () => {
    const m = await max('propose_person_change', { user_id: ids.Ada, role: 'member', reason: 'x' });
    assert.equal(m.isError, true);
    assert.match(m.text, /Only owners and admins can change people/);
    assert.equal((await max('propose_invite', { email: 'z@test.example', reason: 'x' })).isError, true, 'members can not invite in this workspace');
    const g = await ada('propose_person_change', { user_id: ids.Max, role: 'admin', reason: 'x' });
    assert.match(g.text, /Only an owner can grant admin/);
    assert.match((await ada('propose_person_change', { user_id: ids.Olive, status: 'disabled', reason: 'x' })).text, /Only an owner can change an owner/);
    assert.match((await ada('propose_person_change', { user_id: ids.Ada, status: 'disabled', reason: 'x' })).text, /own person/);
    assert.match((await ada('propose_person_change', { user_id: ids.Max, role: 'member', reason: 'x' })).text, /Nothing would change/);
    assert.match((await ada('propose_person_change', { user_id: ids.Max, title: 'Lead' })).text, /reason/);
  });

  await t.test('no agent can approve, and the tools have no way to', async () => {
    const id = idOf((await ada('propose_person_change', { user_id: ids.Max, title: 'Sales lead', reason: 'Promoted' })).text);
    const tools = await (await fetch(srv.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + adaKey },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json();
    assert.ok(!tools.result.tools.some((x) => /approve|reject/.test(x.name)));
    // a request an agent makes runs as its person; the approval routes refuse it even for an admin's or owner's agent
    const asAgent = await makeInject(srv.app)(ids.Olive, 'POST', `/api/admin/proposals/${id}/approve`, {});
    assert.equal(asAgent.status, 403);
    assert.equal((await member.post(`/api/admin/proposals/${id}/approve`, {})).status, 403, 'members can not approve');
    const ok = await admin.post(`/api/admin/proposals/${id}/approve`, {});
    assert.equal(ok.status, 200);
    assert.equal(one('SELECT title FROM users WHERE id = ?', ids.Max).title, 'Sales lead');
  });

  await t.test('rejecting tells the agent why; approval re-checks the person still may', async () => {
    const id = idOf((await ada('propose_person_change', { user_id: ids.Max, name: 'Maxine Member', reason: 'Name change' })).text);
    assert.equal((await admin.post(`/api/admin/proposals/${id}/reject`, { note: 'Ask Max first' })).status, 200);
    assert.match((await ada('list_my_proposals')).text, /rejected by Ada Admin \(note: Ask Max first\)/);
    assert.equal(one('SELECT name FROM users WHERE id = ?', ids.Max).name, 'Max Member');

    const id2 = idOf((await ada('propose_person_change', { user_id: ids.Max, status: 'disabled', reason: 'Left the company' })).text);
    run("UPDATE users SET role = 'member' WHERE id = ?", ids.Ada); // Ada is no longer an admin
    const r = await owner.post(`/api/admin/proposals/${id2}/approve`, {});
    assert.equal(r.status, 409);
    assert.match(r.body.error, /can't be approved any more/);
    run("UPDATE users SET role = 'admin' WHERE id = ?", ids.Ada);
    // a paused agent's proposals wait
    const ag = one("SELECT id FROM agents WHERE name = 'ChatGPT for Ada'").id;
    await owner.patch('/api/agents/' + ag, { status: 'paused' });
    assert.match((await owner.post(`/api/admin/proposals/${id2}/approve`, {})).body.error, /paused/);
    await owner.patch('/api/agents/' + ag, { status: 'active' });
    assert.equal((await owner.post(`/api/admin/proposals/${id2}/approve`, {})).status, 200);
    assert.equal(one('SELECT status FROM users WHERE id = ?', ids.Max).status, 'disabled');
  });

  await t.test('proposals expire after 7 days', async () => {
    const id = idOf((await ada('propose_invite', { email: 'late@test.example', reason: 'x' })).text);
    run('UPDATE admin_proposals SET expires_at = ? WHERE id = ?', Date.now() - 1, id);
    const r = await owner.post(`/api/admin/proposals/${id}/approve`, {});
    assert.equal(r.status, 409);
    assert.match(r.body.error, /expired/);
    assert.match((await ada('list_my_proposals')).text, /late@test.example as a member: expired/);
  });

  await t.test('an approval that adds a Pro seat asks to confirm the new total first', { skip: !addon && 'needs the paid add-on' }, async () => {
    run("INSERT OR REPLACE INTO meta (k, v) VALUES ('plan', 'pro'), ('billing_mode', 'seat'), ('stripe_subscription', 'sub_test')");
    const id = idOf((await ada('propose_person_change', { user_id: ids.Max, status: 'active', reason: 'Back from leave' })).text);
    const ask = await owner.post(`/api/admin/proposals/${id}/approve`, {});
    assert.equal(ask.status, 409);
    assert.ok(ask.body.seat_confirm.seats >= 3);
    assert.equal(one('SELECT status FROM users WHERE id = ?', ids.Max).status, 'disabled', 'nothing changed yet');
    assert.equal((await owner.post(`/api/admin/proposals/${id}/approve`, { confirm_seat: true })).status, 200);
    assert.equal(one('SELECT status FROM users WHERE id = ?', ids.Max).status, 'active');
    const inv = idOf((await ada('propose_invite', { email: 'guesty@test.example', role: 'guest', reason: 'Contractor' })).text);
    assert.equal((await owner.post(`/api/admin/proposals/${inv}/approve`, {})).status, 200, 'guests are free, so no question');
    run("DELETE FROM meta WHERE k IN ('billing_mode', 'stripe_subscription')");
  });

  await t.test('red flags become proposals, never changes', async () => {
    // Max is turned back on in the seat test, which runs only with the add-on
    run("UPDATE users SET status = 'active' WHERE id = ?", ids.Max);
    const bea = await addUser(srv, owner, 'bea@test.example', 'member', 'Bea Member');
    assert.equal((await bea.patch('/api/admin/red-flags', { inactive_days: 10 })).status, 403, 'members can not change them');
    assert.equal((await owner.patch('/api/admin/red-flags', { inactive_days: 2 })).status, 400, 'checked against its limits');
    assert.equal((await owner.patch('/api/admin/red-flags', { enabled: true, max_admins: 1, inactive_days: 30 })).status, 200);
    const old = Date.now() - 60 * DAY;
    // Max has not been seen in 60 days
    run('UPDATE users SET created_at = ?, last_login = ? WHERE id = ?', old, old, ids.Max);
    run("DELETE FROM audit WHERE user_id = ?", ids.Max);
    try { run('DELETE FROM messages WHERE user_id = ?', ids.Max); } catch { /* none */ }
    // Max's agent has not been used in 60 days
    const maxAgent = one("SELECT id FROM agents WHERE name = 'Claude for Max'").id;
    run('UPDATE agents SET created_at = ?, last_used = ? WHERE id = ?', old, old, maxAgent);
    // an invite sent 6 days ago
    const inv = await owner.post('/api/invites', { email: 'slow@test.example', role: 'member' });
    run("UPDATE invites SET created_at = ? WHERE email = 'slow@test.example'", Date.now() - 6 * DAY);
    // an agent of a person who is turned off
    const ann = await addUser(srv, owner, 'ann@test.example', 'member', 'Ann Other');
    await ann.post('/api/claude/keys', { name: 'Claude' });
    const annId = one("SELECT id FROM users WHERE email = 'ann@test.example'").id;
    run("UPDATE users SET status = 'disabled' WHERE id = ?", annId);
    // Ada's agent made 150 changes in the last hour, after a quiet week
    const adaAgent = one("SELECT id FROM agents WHERE name = 'ChatGPT for Ada'").id;
    for (let i = 0; i < 150; i++) run('INSERT INTO audit (at, user_id, action, target, detail, ip) VALUES (?,?,?,?,?,?)', Date.now() - i * 1000, ids.Ada, 'claude.add_comment', null, JSON.stringify({ agent: adaAgent }), null);

    const before = { max: one('SELECT status FROM users WHERE id = ?', ids.Max).status, agents: one("SELECT COUNT(*) AS n FROM agents WHERE status = 'active'").n };
    const added = (await owner.post('/api/admin/proposals/scan', {})).body.added;
    assert.ok(added >= 5, 'found ' + added);
    assert.equal(one('SELECT status FROM users WHERE id = ?', ids.Max).status, before.max, 'nothing was changed by the scan');
    assert.equal(one("SELECT COUNT(*) AS n FROM agents WHERE status = 'active'").n, before.agents);
    const open = (await queue()).open.filter((p) => p.source === 'nexa');
    const by = (flag) => open.find((p) => p.flag && p.flag.key === flag);
    assert.equal(by('inactive_person').summary, "Turn off Max Member's account");
    assert.equal(by('inactive_agent').summary, 'Pause Claude for Max');
    assert.equal(by('orphaned_agent').summary, 'Remove Claude for Ann');
    assert.equal(by('agent_spike').summary, 'Pause ChatGPT for Ada');
    assert.equal(by('too_many_admins').summary, 'Make Ada Admin a member');
    assert.equal(by('stale_invite').summary, 'Cancel the invite for slow@test.example');
    assert.ok(!open.some((p) => p.person && p.person.id === ids.Olive), 'owners are never flagged');
    assert.equal((await owner.post('/api/admin/proposals/scan', {})).body.added, 0, 'one proposal per flag');

    // approving applies each fix through the usual routes
    assert.equal((await owner.post(`/api/admin/proposals/${by('stale_invite').id}/approve`, {})).status, 200);
    assert.equal(one("SELECT COUNT(*) AS n FROM invites WHERE email = 'slow@test.example'").n, 0);
    assert.equal(inv.status, 200);
    assert.equal((await owner.post(`/api/admin/proposals/${by('inactive_agent').id}/approve`, {})).status, 200);
    assert.equal(one('SELECT status FROM agents WHERE id = ?', maxAgent).status, 'paused');
    assert.equal((await owner.post(`/api/admin/proposals/${by('orphaned_agent').id}/approve`, {})).status, 200);
    assert.equal(one("SELECT COUNT(*) AS n FROM agents WHERE user_id = ?", annId).n, 0);
    assert.equal((await owner.post(`/api/admin/proposals/${by('inactive_person').id}/approve`, {})).status, 200);
    assert.equal(one('SELECT status FROM users WHERE id = ?', ids.Max).status, 'disabled');
    // a rejected flag is not proposed again for 30 days
    assert.equal((await owner.post(`/api/admin/proposals/${by('too_many_admins').id}/reject`, {})).status, 200);
    await owner.post('/api/admin/proposals/scan', {});
    assert.ok(!(await queue()).open.some((p) => p.flag && p.flag.key === 'too_many_admins'));
  });

  await t.test('an agent touching many files it never opened before is flagged', async () => {
    const adaAgent = one("SELECT id FROM agents WHERE name = 'ChatGPT for Ada'").id;
    await owner.patch('/api/agents/' + adaAgent, { status: 'active' });
    run("UPDATE admin_proposals SET status = 'rejected', decided_at = ? WHERE flag = 'agent_spike'", Date.now());
    run('UPDATE agents SET created_at = ? WHERE id = ?', Date.now() - 20 * DAY, adaAgent);
    const doc = (await admin.post('/api/files', { kind: 'doc', title: 'Ada doc', content: { html: '<p>x</p>' } })).body.file.id;
    await ada('read_file', { file_id: doc });
    assert.equal(one('SELECT COUNT(*) AS n FROM agent_file_touches WHERE agent_id = ? AND file_id = ?', adaAgent, doc).n, 1, 'reads are noted');
    for (let i = 0; i < 30; i++) run('INSERT INTO agent_file_touches (agent_id, file_id, first_at, last_at) VALUES (?,?,?,?)', adaAgent, 'f_fake' + i, Date.now(), Date.now());
    await owner.post('/api/admin/proposals/scan', {});
    const p = (await queue()).open.find((x) => x.flag && x.flag.key === 'agent_new_area');
    assert.ok(p);
    assert.match(p.reason, /never touched before/);
  });
});
