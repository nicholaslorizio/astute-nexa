'use strict';
// A tiny add-on for test/addon.test.js: one route, a plan limit, a settings field, an AI tool and a browser file.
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
