'use strict';
// Per-seat Pro billing: each person (owner, admin or member) and each AI agent account (an AI assistant a person connected:
// Claude, ChatGPT or any other) is one seat.
// Guests are free, and a person's mailbox comes with them. Only subscriptions started with per-seat
// checkout are counted; a workspace that subscribed at the old flat price keeps it.
// The Stripe subscription's quantity follows the count, with Stripe prorating each change.
// When the Astute Nexa Shield add-on is on (meta 'shield'), a second line on the subscription bills the same seats.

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
  const shieldOn = () => getMeta('shield') === 'on';
  const shieldPrices = (cfg) => [cfg.shieldPriceId, getMeta('shield_price_id')];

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
        const shieldWant = shieldOn() ? want : 0;
        if (String(want) === getMeta('seats_billed') && String(shieldWant) === (getMeta('shield_billed') || '0')) continue;
        const sub = getMeta('stripe_subscription');
        try {
          const s = await B.stripeGet(cfg, '/v1/subscriptions/' + encodeURIComponent(sub));
          const { pro: item, shield } = B.splitItems(s, shieldPrices(cfg));
          if (!item) throw new Error('The subscription has no line item.');
          const from = item.quantity;
          const shieldFrom = shield ? shield.quantity : 0;
          const items = [];
          if (from !== want) items.push({ id: item.id, quantity: want });
          if (shieldWant && !shield) items.push({ price: await B.ensureShieldPrice(cfg, { getMeta, setMeta }), quantity: shieldWant });
          else if (shieldWant && shieldFrom !== shieldWant) items.push({ id: shield.id, quantity: shieldWant });
          else if (!shieldWant && shield) items.push({ id: shield.id, deleted: true });
          if (items.length) await B.setItems(cfg, { subscription: sub, items });
          if (getMeta('stripe_subscription') === sub) { setMeta('seats_billed', String(want)); setMeta('shield_billed', String(shieldWant)); }
          if (from !== want) audit({ user: null, ip: null }, 'billing.seats_changed', null, { from, to: want });
          if (shieldFrom !== shieldWant) audit({ user: null, ip: null }, shieldWant ? 'billing.shield_seats' : 'billing.shield_removed', null, { from: shieldFrom, to: shieldWant });
          out = { from, to: want, shield: shieldWant };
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
  // With Shield on, it also gives shield_cents, what Shield adds to each seat.
  function price() {
    const cfg = billing();
    if (!cfg || !perSeat()) return null;
    const p = { cents: cfg.priceId ? null : cfg.priceCents, interval: cfg.interval };
    if (shieldOn()) p.shield_cents = cfg.shieldPriceId ? null : cfg.shieldPriceCents;
    return p;
  }
  /** What one seat costs with everything the workspace pays for: Pro, plus Shield when it is on. null when a price id hides it. */
  function seatCents() {
    const p = price();
    if (!p || p.cents === null) return null;
    if (p.shield_cents === undefined) return p.cents;
    return p.shield_cents === null ? null : p.cents + p.shield_cents;
  }
  return { counts, perSeat, price, seatCents, sync, shieldOn };
}

module.exports = { createSeats };
