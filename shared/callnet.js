/* Keeping a call's connection between two people healthy, used by the in-app call (public/js/huddle.js)
   and the guest call page (public/js/guest-call.js). Shared by the browser and the tests.

   Each side's connection to the other gets a random id (sid). Every call.signal carries the sender's sid
   and, once known, the sid it is meant for (to_sid). That lets a browser
   - drop answers and candidates meant for a connection it already replaced (a stale answer applied to a
     new connection leaves it pointing at the other side's dead connection, so it never connects), and
   - notice when the other side has replaced its connection (an offer from a new sid after the two were
     connected), and replace its own to match, because a connection can't switch to a new partner.

   When a connection fails it also reads the browser's connection stats and says why, in words a person
   can act on, and builds a short line for the server log with counts only (no addresses). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NexaCallNet = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** A random id for one connection to one person. */
  function newSid() {
    const c = typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto : null;
    if (c) { const a = new Uint32Array(2); c.getRandomValues(a); return a[0].toString(36) + a[1].toString(36); }
    return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }

  /** The signal to send: the payload plus which connection it is from and which it is for. */
  function wrap(p, data) {
    const out = { ...data, sid: p.sid };
    if (p.remoteSid) out.to_sid = p.remoteSid;
    return out;
  }

  /**
   * What to do with an incoming signal for connection p:
   *   'ok'       handle it on p
   *   'stale'    drop it: it is meant for a connection of ours that was replaced, or comes from one of theirs that was
   *   'rebuild'  the other side replaced its connection: replace p, then handle the offer on the new one
   * Signals without a sid (an older browser tab) are always 'ok', as before.
   */
  function classify(p, data) {
    if (!data || !data.sid) return 'ok';
    if (data.to_sid && data.to_sid !== p.sid) return 'stale';
    if (p.remoteSid && data.sid !== p.remoteSid) {
      if (data.description && data.description.type === 'offer') return 'rebuild';
      return 'stale';
    }
    return 'ok';
  }

  const TYPES = ['host', 'srflx', 'prflx', 'relay'];
  const zero = () => ({ host: 0, srflx: 0, prflx: 0, relay: 0 });

  /**
   * Counts from RTCPeerConnection.getStats(): which kinds of candidates this side gathered (local) and
   * got from the other side (remote), and how the candidate pairs went. Accepts the report (a Map-like)
   * or a plain array of stats.
   */
  function summarize(report) {
    const s = { local: zero(), remote: zero(), pairs: 0, succeeded: 0, failed: 0, relayTcp: 0 };
    const items = !report ? [] : Array.isArray(report) ? report : typeof report.values === 'function' ? [...report.values()] : Object.values(report);
    for (const r of items) {
      if (!r || typeof r !== 'object') continue;
      const t = TYPES.includes(r.candidateType) ? r.candidateType : null;
      if (r.type === 'local-candidate' && t) {
        s.local[t]++;
        if (t === 'relay' && /tcp|tls/i.test(String(r.relayProtocol || ''))) s.relayTcp++;
      } else if (r.type === 'remote-candidate' && t) s.remote[t]++;
      else if (r.type === 'candidate-pair') {
        s.pairs++;
        if (r.state === 'succeeded') s.succeeded++;
        else if (r.state === 'failed') s.failed++;
      }
    }
    return s;
  }

  const total = (o) => TYPES.reduce((n, t) => n + o[t], 0);

  /**
   * Why the connection to `name` didn't work, from a summary and what this side knows:
   *   relay       this side was given a TURN relay
   *   signaling   this side's link to Nexa is up
   * Returns { code, text }: code is a short word for the server log, text is for the person.
   */
  function explain(s, { name = 'them', relay = false, signaling = true } = {}) {
    if (!signaling) return { code: 'offline', text: 'Your connection to Nexa dropped. Check your internet.' };
    if (!s) return { code: 'unknown', text: 'Check your internet connection, or try leaving and joining again.' };
    if (!total(s.remote)) return { code: 'no-remote', text: `Nothing came back from ${name}'s browser. Ask them to reload the call page and join again.` };
    if (!total(s.local)) return { code: 'no-local', text: 'Your browser didn\'t find a way to connect. Reload Nexa and join again.' };
    if (relay && !s.local.relay) return { code: 'relay-blocked', text: 'Your network blocked the call relay. Try a different Wi-Fi or mobile data.' };
    if (!relay && !s.local.relay && !s.remote.relay) return { code: 'no-relay', text: 'Your network or theirs is blocking the call. Try a different Wi-Fi or mobile data.' };
    return { code: 'blocked', text: `Your network or ${name}'s is blocking the call. Try a different Wi-Fi or mobile data on either side.` };
  }

  /** One line of counts for the server log, never addresses or names. */
  function diag(s, code, side) {
    const c = (o) => TYPES.map((t) => `${t}=${o[t]}`).join(',');
    if (!s) return { side, code };
    return { side, code, local: c(s.local), remote: c(s.remote), relay_tcp: s.relayTcp, pairs: s.pairs, succeeded: s.succeeded, failed: s.failed };
  }

  /** Reads the stats of a connection that didn't connect; null when the browser can't. */
  async function inspect(pc) {
    try { return summarize(await pc.getStats()); } catch { return null; }
  }

  return { newSid, wrap, classify, summarize, explain, diag, inspect };
});
