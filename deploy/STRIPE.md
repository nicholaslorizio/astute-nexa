# Take card payments with Stripe (Pro plan)

Nexa can sell a **Pro** plan for each workspace. The workspace owner pays by card on Stripe's own
checkout page, and Stripe tells Nexa when a payment goes through, renews or is cancelled. Nexa never
sees card numbers.

Payments stay off until both Stripe keys are set. Without them, Nexa works exactly as before.

A Stripe account works for a sole proprietor, so no company or LLC is needed. Stripe asks for your
details and a bank account for payouts when you switch on live payments. Test mode works before that.

## 1. Make the Stripe account

Sign up at <https://dashboard.stripe.com/register>. Pick **Individual / sole proprietor** when Stripe
asks about the business. Leave the dashboard in **test mode** (sandbox) for now.

## 2. Copy the test secret key

In the dashboard, open **Developers > API keys** and copy the **Secret key**. In test mode it starts
with `sk_test_`. Keep it private: anyone with it can act on the Stripe account.

## 3. Add the webhook

Open **Developers > Webhooks** and add an endpoint:

- **URL:** your site's address followed by `/billing/stripe-webhook`, for example
  `https://astute-nexa.onrender.com/billing/stripe-webhook`
- **Events:** `checkout.session.completed`, `customer.subscription.created`,
  `customer.subscription.updated` and `customer.subscription.deleted`

Then copy the endpoint's **Signing secret**. It starts with `whsec_`.

## 4. Paste both into Render

On <https://dashboard.render.com>, open the **astute-nexa** service, then **Environment**, and add:

| Key | Value |
|---|---|
| `STRIPE_SECRET_KEY` | the `sk_test_...` key from step 2 |
| `STRIPE_WEBHOOK_SECRET` | the `whsec_...` secret from step 3 |

Save. Render restarts Nexa with payments on. The keys live only in Render's settings: they are not in
this repo, the database or the browser.

Running Nexa somewhere else? Set the same two environment variables there.

## 5. Turn on Stripe's billing page

Open **Settings > Billing > Customer portal** in the Stripe dashboard and save it once. This is the
page behind Nexa's **Manage billing** button, where an owner changes the card or cancels.

## 6. Try it in test mode

1. Open a workspace as its owner and go to **People**. A **Plan** card shows **Free** and a
   **Test mode** label.
2. Click **Upgrade to Pro**. Stripe's checkout page opens.
3. Pay with the test card `4242 4242 4242 4242`, any future date, any 3-digit code and any ZIP code.
   No money moves in test mode.
4. Stripe sends you back to Nexa. The Plan card now shows **Pro** and a **Manage billing** button.

On Render's free plan Nexa sleeps when nobody uses it. If Pro doesn't show at once, wait a minute and
reload: Stripe keeps retrying the webhook until Nexa answers.

## 7. Go live

When test mode works, finish Stripe's account activation (your details and payout bank account), switch
the dashboard to live mode, and repeat steps 2 to 5 with the live key (`sk_live_...`) and a new live
webhook secret. Replace both values in Render. The **Test mode** label goes away.

## Price and what Pro includes

These are optional. Add any of them in Render's **Environment** to change the defaults.

| Key | Default | What it does |
|---|---|---|
| `NEXA_PRO_PRICE_USD` | `10` | Price in US dollars for each seat, every `NEXA_PRO_INTERVAL`. |
| `NEXA_PRO_INTERVAL` | `month` | `month` or `year`. |
| `NEXA_PRO_NAME` | `Astute Nexa Pro` | The name shown in Nexa and on Stripe's checkout page and receipts. |
| `NEXA_PRO_PRICE_ID` | none | A price you made in Stripe (`price_...`). When set, it replaces the three settings above. It must be a per-unit price (Stripe's standard pricing), because Nexa bills by quantity. |
| `NEXA_SHIELD_PRICE_USD` | `5` | What the Astute Nexa Shield add-on costs for each seat, every `NEXA_PRO_INTERVAL`, on top of Pro. |
| `NEXA_SHIELD_NAME` | `Astute Nexa Shield` | The add-on's name in Nexa and on Stripe's invoices. |
| `NEXA_SHIELD_PRICE_ID` | none | A Shield price you made in Stripe (`price_...`), per unit, with the same interval as Pro. When set, it replaces the two settings above. Without it, Nexa makes the price on Stripe the first time an owner or admin turns Shield on. |
| `NEXA_PRO_WORKSPACE_GB` | none | Storage for a Pro workspace, in place of `NEXA_WORKSPACE_GB`. Leave it out to keep the same storage on both plans. On Render, files are kept in your GitHub data repo, so keep this modest. |

Changing the price affects new checkouts only. People already on Pro keep the price they signed up at,
as Stripe does for any subscription.

## Per-seat billing

Pro is billed per seat. Each person in the workspace (owner, admins and members) is one seat, and
each AI agent account is one more: every AI assistant someone connects (Claude, ChatGPT or any other) works as its own
agent account, listed on the People page. Guests and paused agents are free, and each person's mailbox comes with their seat.
So a workspace with 3 people and 1 AI agent pays 4 x $10 = $40 a month.

- **At checkout**, the quantity is the workspace's seat count at that moment.
- **After that**, Nexa keeps the subscription's quantity in step. Inviting a member, connecting
  Claude, disconnecting it, making someone a guest, or turning someone off changes the count, and
  Nexa updates the subscription right away. Stripe prorates the change: it charges or credits the
  difference for the rest of the billing period on the next invoice.
- **Before an admin adds someone**, the invite window shows the new seat count and the new monthly
  total. Making a guest a member, admin or owner, or turning an account back on, asks the admin to
  confirm the new count and total first, on the People page and in the admin console. The server
  holds the change until it is confirmed. The Claude page says what a connection adds.
  **People > Plan** shows the current count.
- **If Stripe can't be reached**, nothing in Nexa is blocked. The activity log notes it, and the next
  change, or the next note from Stripe, brings the count up to date.
- **Workspaces that paid before per-seat billing** keep their flat price. Nexa leaves those
  subscriptions alone. They move to per-seat only if they cancel and subscribe again.

Nothing extra is needed in Stripe for this: the same keys, price and webhook events work.
An agent stops counting when it is paused or removed, when its person is turned off or removed, or, for one
connected with **Allow**, once its sign-in can no longer be refreshed, which Nexa notices at the next change in the
workspace. Workspaces with connections from before agent accounts get one agent per app per person and one per key, so
the count stays the same.
