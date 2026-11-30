'use strict';
// Per-seat Pro billing: each person (owner, admin or member) and each AI assistant connection (Claude, ChatGPT or any other) is one seat.
// Guests are free, and a person's mailbox comes with them. Only subscriptions started with per-seat
// checkout are counted; a workspace that subscribed at the old flat price keeps it.
// The Stripe subscription's quantity follows the count, with Stripe prorating each change.

/**
 * @param {object} o
 * @param {Function} o.one  one row from the database
 * @param {Function} o.getMeta, o.setMeta
 * @param {Function} o.billing  returns the billing settings, or null when card payments are off
 * @param {object} o.B  server/billing.js
 * @param {Function} o.audit
 */
function createSeats({ one, getMeta, setMeta, billing, B, audit, quiet }) {
  /** What the workspace would be billed for now. */
  function counts() {
    const people = one("SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND role != 'guest'").n;
    let claude = 0;
    try {
      // A key is one connection. An "Allow" connection is many token rows over time, so it counts once per person and name,
      // and only while it can still be refreshed.
      claude = one(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT t.user_id, t.kind, CASE WHEN t.kind = 'key' THEN t.id ELSE t.name END AS k
        FROM ai_tokens t JOIN users u ON u.id = t.user_id
        WHERE u.status = 'active' AND (t.kind = 'key' OR t.expires_at IS NULL OR t.refresh_expires_at > ?))`, Date.now()).n;
    } catch { /* no Claude table yet */ }
    return { people, claude, total: Math.max(1, people + claude) };
  }
  const perSeat = () => getMeta('plan') === 'pro' && getMeta('billing_mode') === 'seat' && !!getMeta('stripe_subscription');

  let running = null, again = false;
  /** Brings the subscription's quantity in line with the count. Safe to call often: it only calls Stripe when the count moved. */
  function sync() {
    const cfg = billing();
    if (!cfg || !perSeat()) return Promise.resolve(null);
    if (running) { again = true; return running; }
    running = (async () => {
      let out = null;
      do {
        again = false;
        const want = counts().total;
        if (String(want) === getMeta('seats_billed')) continue;
        const sub = getMeta('stripe_subscription');
        try {
          const s = await B.stripeGet(cfg, '/v1/subscriptions/' + encodeURIComponent(sub));
          const item = s && s.items && s.items.data && s.items.data[0];
          if (!item) throw new Error('The subscription has no line item.');
          const from = item.quantity;
          if (from !== want) await B.setSeatQuantity(cfg, { subscription: sub, item: item.id, quantity: want });
          if (getMeta('stripe_subscription') === sub) setMeta('seats_billed', String(want));
          if (from !== want) audit({ user: null, ip: null }, 'billing.seats_changed', null, { from, to: want });
          out = { from, to: want };
        } catch (e) {
          // left as it is; the next change, or the next note from Stripe, tries again
          audit({ user: null, ip: null }, 'billing.seats_failed', null, { to: want, error: String(e.message || e).slice(0, 200) });
          if (!quiet) console.error('Could not update the seat count on Stripe:', e.message);
          again = false;
        }
      } while (again);
      return out;
    })().finally(() => { running = null; });
    return running;
  }
  /** What one seat costs, or null when the workspace isn't billed per seat. cents is null when a Stripe price id sets it. */
  function price() {
    const cfg = billing();
    return cfg && perSeat() ? { cents: cfg.priceId ? null : cfg.priceCents, interval: cfg.interval } : null;
  }
  return { counts, perSeat, price, sync };
}

module.exports = { createSeats };
