'use strict';
// Per-seat Pro billing: each person (owner, admin or member) and each AI agent account (an AI assistant a person connected:
// Claude, ChatGPT or any other) is one seat.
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
      // Each AI agent account is one seat while it can work: it is on, its person is active, and it has a key
      // or a sign-in that can still be refreshed. A paused agent gives its seat back, like a turned-off person.
      claude = one(`SELECT COUNT(*) AS n FROM agents g JOIN users u ON u.id = g.user_id
        WHERE g.status = 'active' AND u.status = 'active' AND EXISTS (SELECT 1 FROM ai_tokens t WHERE t.agent_id = g.id
          AND (t.kind = 'key' OR t.expires_at IS NULL OR t.refresh_expires_at > ?))`, Date.now()).n;
    } catch { /* no agent tables yet */ }
    return { people, claude, total: Math.max(1, people + claude) };
  }
  const perSeat = () => getMeta('plan') === 'pro' && getMeta('billing_mode') === 'seat' && !!getMeta('stripe_subscription');
  // Enterprise buys a seat count up front: the bill never drops below it, and seats up to it cost nothing more
  const committed = () => (getMeta('enterprise') === '1' ? +getMeta('enterprise_seats') || 0 : 0);
  /** Seats the subscription should pay for: the count, or the Enterprise seats bought when that is more. */
  const billedFor = (total = counts().total) => Math.max(total, committed());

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
        const want = billedFor();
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
    const priceId = getMeta('enterprise') === '1' ? cfg && (cfg.enterprisePriceId || cfg.priceId) : cfg && cfg.priceId;
    return cfg && perSeat() ? { cents: priceId ? null : cfg.priceCents, interval: cfg.interval } : null;
  }
  return { counts, perSeat, price, sync, committed, billedFor };
}

module.exports = { createSeats };
