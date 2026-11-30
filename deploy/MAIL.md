# Email to and from the outside world

Relay mail between people in a workspace works with no setup. To send to and receive from any
email address on the internet, Nexa needs two free services: one that **sends** (Brevo, or any SMTP
server off Render) and one that **receives** (Postmark's inbound webhook). Neither needs a domain of your own.

Both work on Free and Pro. Free can email 25 outside addresses a day per workspace, Pro 300 (see
[PRO.md](PRO.md)).

## How it works

- **Sending.** Nexa sends through Brevo's web API or your SMTP account. The From name is the person's
  name, the From address is `NEXA_MAIL_FROM`, and **Reply-To** is that person's own Nexa address. Vault uploads up
  to 10 MB go along as attachments.
- **Receiving.** Each person gets a private address like
  `abc123+acme.k7m2p9q4rt@inbound.postmarkapp.com`, shown in Relay under the folders. Mail to it,
  and replies to mail they sent, land in their Relay inbox. Replies join the right conversation.
  Attachments are saved to their **Mail attachments** folder in Vault.
- **Safety.** Postmark must send the secret in the webhook address, or Nexa refuses the mail. HTML
  mail is cleaned, pictures from outside stay hidden until the reader shows them, mail Postmark
  marks as spam (score 5 or more) is dropped, and each workspace takes at most 500 outside messages
  a day.

## 1. Sending

### On Render's free plan: Brevo's web API

Render's free plan blocks the ports that mail servers use (25, 465 and 587), so Gmail or any other
SMTP login times out there. Brevo has a web API that goes over normal HTTPS, which Render allows.
Brevo's free plan sends 300 messages a day.

1. Make a free account at <https://www.brevo.com>.
2. Open **Senders, Domains & Dedicated IPs > Senders**, add the address mail should come from (your
   Gmail works) and confirm it with the code Brevo emails you.
3. Open **SMTP & API > API Keys**, make a key and copy it. Keep it only in Render, never in chat or in
   this repo.
4. In Render, open the service, then **Environment**, and add:
   - `NEXA_BREVO_API_KEY` = the key from step 3
   - `NEXA_MAIL_FROM` = the sender address you confirmed in step 2
5. Save and deploy. The log then says `Outside email: sending on (Brevo)`.

Mail sent from a Gmail address through Brevo can land in spam, because Gmail's own rules say only
Google sends for gmail.com. A domain of your own fixes that; Pro workspaces can add one (see
**Your own domain** below).

### On your own server or a paid host: any SMTP account

Leave `NEXA_BREVO_API_KEY` out and set these instead. (When both are set, Brevo wins.)

**Gmail (about 500 messages a day).** Turn on 2-Step Verification for the Google account, then make an
app password at <https://myaccount.google.com/apppasswords>. Then:

- `NEXA_SMTP_URL` = `smtps://you%40gmail.com:APP-PASSWORD@smtp.gmail.com:465` (write `@` in the
  address as `%40`, and leave out the spaces Google shows in the app password)
- `NEXA_MAIL_FROM` = `you@gmail.com`

**Brevo SMTP (300 messages a day).** Copy the SMTP login from **SMTP & API**:

- `NEXA_SMTP_URL` = `smtp://LOGIN:SMTP-KEY@smtp-relay.brevo.com:587`
- `NEXA_MAIL_FROM` = the sender address you confirmed

`NEXA_SMTP_FROM` still works as another name for `NEXA_MAIL_FROM`.

## 2. Receiving with Postmark

Postmark's free plan covers 100 emails a month, counting both sent and received, and it gives you
an inbound address with no domain needed.

1. Sign up at <https://postmarkapp.com>. Make a **Server** (any name, like "Nexa").
2. Open the server, then **Default Inbound Stream > Settings**. Copy the **inbound address**, which
   looks like `abc123@inbound.postmarkapp.com`.
3. Make up a long random secret of at least 16 letters and numbers (a password manager can make
   one). Put it in the **Webhook URL** box as:
   `https://astute-nexa.onrender.com/mail/inbound/YOUR-SECRET`
   (use your own Nexa address if it differs). Save.
4. In Render, add:
   - `NEXA_INBOUND_ADDRESS` = the inbound address from step 2
   - `NEXA_INBOUND_SECRET` = the secret from step 3

Optional: `NEXA_INBOUND_PER_DAY` (default `500`) caps outside messages per workspace per day, and
`NEXA_INBOUND_SPAM_SCORE` (default `5`) sets the spam score that gets dropped.

To test, open Relay, copy your outside address, and send it a message from another email account.

## Your own domain (Pro)

On Pro, a workspace can send and receive as `name@yourcompany.com`. Owners and admins set it up in
**Admin console > Email domains**. Free workspaces see the card marked Pro, pointing to the upgrade. It needs
the Brevo sending setup above (`NEXA_BREVO_API_KEY`); there is nothing new to add in Render.

1. **Add the domain.** Type `yourcompany.com` and click **Add**. Nexa registers it with Brevo and
   lists the DNS records to add. Up to 5 domains per workspace. Shared mail domains like gmail.com
   are refused.
2. **Add the records** where the domain's DNS lives (GoDaddy, Namecheap, Cloudflare, Google
   Domains and so on). Each value has a **Copy** button:
   - `_nexa-verify` TXT: proves this workspace owns the domain. Without it Nexa won't turn the
     domain on, even if Brevo is happy, so no other workspace can claim your domain.
   - Brevo's code TXT and the DKIM record: let Brevo send for the domain.
   - SPF (`include:spf.brevo.com`) and DMARC: recommended, keep mail out of spam. If the domain
     already has an SPF record, add `include:spf.brevo.com` to it; a domain may only have one.
3. **Click Check.** DNS changes can take from a few minutes to a day. Each record shows **Found**,
   **Missing** or **In DNS** (seen in DNS, Brevo not caught up yet). Once everything required is
   found the domain shows **Verified**.
4. **Give people addresses.** Everyone whose sign-in email is already on the domain gets it
   automatically. For anyone else, click **Give an address**. Guests can't have one.

From then on, mail people send goes out from their domain address, with replies to it. If Brevo
ever refuses the domain as a sender, Nexa sends from `NEXA_MAIL_FROM` instead, keeps Reply-To on
the domain address, and notes it in the activity log.

### Receiving on your domain: forwarding

Postmark only takes mail straight on your own domain (an MX record pointing to Postmark) on its
paid plans, so Nexa receives domain mail by **forwarding**. The card shows a private forwarding
address for the domain, like `abc123+acme.d-k7m2p9q4rt@inbound.postmarkapp.com`. Forward all of the
domain's mail there with any of these:

- **Cloudflare Email Routing** (free, if your DNS is on Cloudflare): add a catch-all rule that sends
  to the forwarding address.
- **ImprovMX** (free plan): add the domain, then a catch-all alias `*` to the forwarding address.
- **Google Workspace or Microsoft 365**: a routing rule or mailbox forward to that address.
- Your domain seller's own email forwarding, if it has a catch-all.

Nexa reads who the mail was for (the To, Cc and forwarding headers) and puts it in that person's
Relay inbox. Mail for an address nobody has goes to the domain's **catch-all** person, which starts
as whoever added the domain; pick someone else or nobody on the card. Forwarded mail counts toward
Postmark's 100 a month.

### What a paid plan would add

- **Direct receiving without forwarding.** Postmark's inbound domain forwarding is listed on its
  Pro plan (about $16.50 a month for 10,000 emails) and up. Nexa doesn't use it yet.
- **More sending.** Brevo's free plan is 300 messages a day across all workspaces on the account.
  Its paid plans start at about $9 a month for 5,000 a month.

## What needs money or a domain

- Nothing above needs money or a domain.
- Past 100 received or sent messages a month on Postmark, its paid plans start at a monthly fee.
- A domain of your own (about $10 to $15 a year) is optional. On Pro it makes addresses look like
  `name@yourcompany.com` and helps mail stay out of spam (see **Your own domain** above).

## The downloaded app

The Windows, Mac and Linux app keeps everything on your computer, so mail there stays between the
people in that copy. For mail to and from the outside world, use the online version, where the
settings above live. Relay in the app has an **Open my online mail** button for that.
