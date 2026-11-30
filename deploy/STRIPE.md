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
| `NEXA_PRO_PRICE_USD` | `10` | Price in US dollars for each workspace, every `NEXA_PRO_INTERVAL`. |
| `NEXA_PRO_INTERVAL` | `month` | `month` or `year`. |
| `NEXA_PRO_NAME` | `Astute Nexa Pro` | The name shown in Nexa and on Stripe's checkout page and receipts. |
| `NEXA_PRO_PRICE_ID` | none | A price you made in Stripe (`price_...`). When set, it replaces the three settings above. |
| `NEXA_PRO_WORKSPACE_GB` | none | Storage for a Pro workspace, in place of `NEXA_WORKSPACE_GB`. Leave it out to keep the same storage on both plans. On Render, files are kept in your GitHub data repo, so keep this modest. |

Changing the price affects new checkouts only. People already on Pro keep the price they signed up at,
as Stripe does for any subscription.
