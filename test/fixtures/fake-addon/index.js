'use strict';
// A tiny add-on for test/addon.test.js: one route, a plan limit, a settings field, an AI tool, a Home card and a browser file.
let link = null;
module.exports = {
  api: 1,
  name: 'Fake add-on',
  version: '0.0.1',
  init(l) { link = l; },
  linked: () => link,
  fromEnv: (env) => ({ fakeSetting: env.FAKE_SETTING || 'unset' }),
  limitsFromEnv: () => ({ pro: { callPeople: 99, callMinutes: 0, versionsKept: 5, mailPerDay: 7, aiPerDay: 0 } }),
  proFeatures: ['fake_feature'],
  attach(ctx) {
    ctx.app.get('/api/fake', ctx.auth.requireUser, (req, res) => res.json({ ok: true, setting: ctx.opts.fakeSetting || null }));
    return {
      settings: () => ({ fake: { on: true } }),
      // a Home card: one thing waiting, plus a link to another site that Home must drop; 'broken-home' makes it fail
      home: (u) => {
        if (ctx.opts.fakeSetting === 'broken-home') throw new Error('fake failure');
        return [{ id: 'fake', title: 'Fake app', icon: 'sparkle', href: '#/fake', needs: 2, needs_label: '2 fake things for ' + u.name,
          items: [{ label: 'First thing', sub: 'due today', href: '#/fake/1', tone: 'warn' }, { label: 'Elsewhere', href: 'https://example.com/x' }, { label: 'Script', href: 'javascript:alert(1)' }] },
        { id: 'Bad id!', title: 'Dropped' }];
      },
      // a paid-plan hold: with meta fake_gate = 1, every API call but the state and its own route waits for a plan
      gate: (req) => (ctx.getMeta('fake_gate') === '1' && req.path.startsWith('/api/') && !['/api/state', '/api/fake'].includes(req.path) ? 'Pick a plan first.' : null),
      planNeeded: () => ctx.getMeta('fake_gate') === '1',
      // per-person app access: meta fake_off names one person kept out of the fake app; 'broken-access' makes the check fail
      appAccess: (req) => {
        if (!req.path.startsWith('/api/fake')) return null;
        if (ctx.opts.fakeSetting === 'broken-access') throw new Error('fake failure');
        return ctx.getMeta('fake_off') === req.user.id ? 'You do not have the fake app.' : null;
      },
      appsOff: (u) => (ctx.getMeta('fake_off') === u.id ? ['fake', 42] : []),
      seatConfirm: ({ confirmed }) => (confirmed ? null : { error: 'Confirm first.', seat_confirm: { seats: 2 } }),
      // one AI tool, for owners and admins only
      mcp: {
        tools: (u) => (['owner', 'admin'].includes(u.role) ? [{ name: 'fake_hello', title: 'Say hello', description: 'Says hello.', inputSchema: { type: 'object', properties: { who: { type: 'string' } } } },
          { name: 'list_files', description: 'An add-on may not replace a Nexa tool.', inputSchema: { type: 'object', properties: {} } }] : []),
        call: (u, name, a) => ({ text: `Hello ${a.who || 'there'} from ${u.name}`, structured: { who: a.who || null } }),
        instructions: (u) => (['owner', 'admin'].includes(u.role) ? 'Say hello with fake_hello.' : ''),
      },
    };
  },
  publicDir: require('node:path').join(__dirname, 'public'),
};
