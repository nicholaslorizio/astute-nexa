# Enterprise

Enterprise is for large organizations that need more than Pro: more storage, dedicated hosting and
higher limits. The owner buys it on **People > Plan**, the same way as Pro, and you upgrade hosting
before the workspace grows.

## How it works

1. **The owner picks a seat count and pays.** **Get Enterprise** asks how many seats (at least
   `NEXA_ENTERPRISE_MIN_SEATS`, and never fewer than the workspace has now), then opens the same
   per-seat Stripe Checkout as Pro. The price per seat is the Pro price, unless
   `NEXA_ENTERPRISE_PRICE_ID` names another Stripe price.
2. **After payment the workspace is "Enterprise: setting up".** The owner sees "Your enterprise
   workspace is set up within 2 business days". Until then it works with Pro limits.
3. **You get an email.** Nexa sends an alert to `NEXA_SALES_EMAIL` with the workspace, its id,
   the seats paid for and the owner. Reply to it to write to the owner. Without outside email
   (deploy/MAIL.md), the alert goes to the server log instead.
4. **Upgrade hosting first.** Move to a paid server with more disk, and plan a database for a large
   team, before they move in.
5. **Mark it set up.** Add the workspace id from the alert to `NEXA_ENTERPRISE_READY` and restart
   Nexa. On the cloud host that is the workspace's name (several names separated by commas). On a
   server with one workspace, set it to `1`. Enterprise limits then turn on for that workspace.

The seats bought are a floor: the bill never drops below them, and people up to that count join with
no seat confirm. Past it, each person or AI agent adds a seat, like Pro. Canceling ends Enterprise
along with the subscription. A workspace already on Pro moves to Enterprise by writing to you, from
the **Questions? Contact us** link on the Plan card, which opens the owner's own mail app addressed to
`NEXA_SALES_EMAIL`.

Enterprise shows only when card payments are on (deploy/STRIPE.md) and `NEXA_SALES_EMAIL` is set.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `NEXA_SALES_EMAIL` | none | Where setup alerts go, and the Contact us address. Leave it unset to keep Enterprise off. |
| `NEXA_ENTERPRISE_READY` | none | Workspaces whose hosting is upgraded, so Enterprise limits are on. Names on the cloud host, or `1` for one workspace. |
| `NEXA_ENTERPRISE_MIN_SEATS` | `25` | The fewest seats Enterprise sells. |
| `NEXA_ENTERPRISE_PRICE_ID` | none | A Stripe price for Enterprise seats. Unset uses the Pro price. |
| `NEXA_ENTERPRISE_NAME` | `Astute Nexa Enterprise` | The name on the checkout page and the receipt. |
| `NEXA_ENTERPRISE_WORKSPACE_GB` | `1000` | Storage for an Enterprise workspace once it is set up. |
| `NEXA_ENTERPRISE_CALL_PEOPLE` | `50` | People in one call. |
| `NEXA_MAIL_PER_DAY_ENTERPRISE` | `2000` | Outside addresses the workspace can email each day. |
| `NEXA_ENTERPRISE_AI_DAILY_LIMIT` | `500` | AI requests each day. |

None of these is a secret, and none is needed in Stripe: the same keys, webhook and events work.
