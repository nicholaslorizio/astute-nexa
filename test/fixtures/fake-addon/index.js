'use strict';
// A tiny add-on for test/addon.test.js: one route, a plan limit, a settings field and a browser file.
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
    };
  },
  publicDir: require('node:path').join(__dirname, 'public'),
};
