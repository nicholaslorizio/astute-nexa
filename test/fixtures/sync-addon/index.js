'use strict';
// A tiny add-on for test/mail-accounts.test.js: a connected mail and calendar account that records what it is
// asked to send and which changes Nexa tells it about, and hands the test Nexa's relay helpers.
const state = { sent: [], changes: [], relay: null, connected: true, invites: 'Outlook' };
module.exports = {
  api: 1,
  name: 'Sync test add-on',
  version: '0.0.1',
  init() {},
  fromEnv: () => ({}),
  state,
  attach() {
    return {
      attachApps(ctx) { state.relay = ctx.relay; },
      mailAccounts: {
        sender: (u) => (state.connected ? { label: 'Outlook', address: 'owner@firm.example', send: async (msg, ref) => { state.sent.push({ msg, ref, user: u.id }); } } : null),
        sendsInvites: () => (state.connected ? state.invites : null),
        changed: (u, c) => state.changes.push({ user: u.id, ...c }),
      },
    };
  },
};
