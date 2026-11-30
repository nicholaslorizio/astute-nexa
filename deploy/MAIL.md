# Email to and from the outside world

Relay mail between people in a workspace works with no setup. To send to and receive from any
email address on the internet, Nexa needs two free services: one that **sends** (SMTP) and one
that **receives** (Postmark's inbound webhook). Neither needs a domain of your own.

Both work on Free and Pro. Free can email 25 outside addresses a day per workspace, Pro 300 (see
[PRO.md](PRO.md)).

## How it works

- **Sending.** Nexa sends through your SMTP account. The From name is the person's name, the From
  address is `NEXA_SMTP_FROM`, and **Reply-To** is that person's own Nexa address. Vault uploads up
  to 10 MB go along as attachments.
- **Receiving.** Each person gets a private address like
  `abc123+acme.k7m2p9q4rt@inbound.postmarkapp.com`, shown in Relay under the folders. Mail to it,
  and replies to mail they sent, land in their Relay inbox. Replies join the right conversation.
  Attachments are saved to their **Mail attachments** folder in Vault.
- **Safety.** Postmark must send the secret in the webhook address, or Nexa refuses the mail. HTML
  mail is cleaned, pictures from outside stay hidden until the reader shows them, mail Postmark
  marks as spam (score 5 or more) is dropped, and each workspace takes at most 500 outside messages
  a day.

## 1. Sending (pick one)

**Gmail (simplest, about 500 messages a day).** Turn on 2-Step Verification for the Google
account, then make an app password at <https://myaccount.google.com/apppasswords>. Then:

- `NEXA_SMTP_URL` = `smtps://you%40gmail.com:APP-PASSWORD@smtp.gmail.com:465` (write `@` in the
  address as `%40`, and leave out the spaces Google shows in the app password)
- `NEXA_SMTP_FROM` = `you@gmail.com`

**Brevo (free plan, 300 messages a day).** Make a free account at <https://www.brevo.com>, verify
the sender address it asks for, then copy the SMTP login from **SMTP & API**:

- `NEXA_SMTP_URL` = `smtp://LOGIN:SMTP-KEY@smtp-relay.brevo.com:587`
- `NEXA_SMTP_FROM` = the sender address you verified

Mail sent from a Gmail address through Brevo can land in spam, because Gmail's own rules say only
Google sends for gmail.com. A domain of your own fixes that later; it is optional.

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

## What needs money or a domain

- Nothing above needs money or a domain.
- Past 100 received or sent messages a month on Postmark, its paid plans start at a monthly fee.
- A domain of your own (about $10 to $15 a year) is optional. It makes addresses look like
  `name@yourcompany.com` and helps mail stay out of spam.
