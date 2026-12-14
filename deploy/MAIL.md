# Email to and from the outside world

Relay mail between people in a workspace works with no setup. To send to and receive from any
email address on the internet, Nexa needs two free services: one that **sends** (Brevo, or any SMTP
server off Render) and one that **receives** (CloudMailin or Postmark). Neither needs a domain of your own.

Sending works by itself. With only the two sending settings, Nexa emails outside addresses, and
replies go to each person's own sign-in email instead of their Relay inbox.

Both work on every plan. A workspace can email 25 outside addresses a day (`NEXA_MAIL_PER_DAY_FREE`).

## How it works

- **Sending.** Nexa sends through Brevo's web API or your SMTP account. The From name is the person's
  name, the From address is `NEXA_MAIL_FROM`, and **Reply-To** is that person's own Nexa address. Vault uploads up
  to 10 MB go along as attachments.
- **Sign-up codes (online version).** With sending on, a new workspace's owner who signs up with email and
  password gets a 6-digit code from `NEXA_MAIL_FROM` and types it before the workspace is made. The code works for
  10 minutes. Google and Apple sign-ups skip it, since those come with a confirmed address. `NEXA_VERIFY_EMAIL=0`
  turns it off. For the code to reach inboxes, the sending domain needs SPF, DKIM and DMARC records (Brevo lists them
  under Senders, Domains).
- **Who gets email.** Mail to someone who has an account in the workspace stays inside Nexa and lands
  in their Relay inbox, not their outside inbox, and Relay says so after sending. Mail to your own
  sign-in address goes out by email, so sending yourself a test reaches your real inbox.
- **Receiving.** Each person gets a private address like
  `abc123+acme.k7m2p9q4rt@cloudmailin.net`, shown in Relay under the folders. Mail to it,
  and replies to mail they sent, land in their Relay inbox. Replies join the right conversation.
  Attachments are saved to their **Mail attachments** folder in Vault.
- **Huddle call links.** The video button in Relay's compose window adds a link to a new private call
  room. Anyone with the link joins from their browser with no account. The room shows up in the
  sender's Huddle, where they join when it's time. The link works for 7 days and stops a little
  after a call it was used in ends.
- **Calendar invites.** When a Cadence event has guests outside the workspace, each guest gets an
  email with the event as `invite.ics` (`METHOD:REQUEST`), a **Join the video call** button for
  Huddle events, and **Yes**, **Maybe** and **No** buttons. The invite's organizer is the person's
  Relay address, so when a guest answers in Google Calendar, Outlook or Apple Calendar, the answer
  (`METHOD:REPLY`) comes back through the receiving service and Cadence marks it. Changes go out as
  updates with a higher `SEQUENCE`, a guest taken off the list gets a cancellation, and deleting the
  event cancels it for everyone. Each guest counts as one outside email toward the daily limit.
  Taking a guest off a video-call event ends its guest link and sends the others a new one.
- **Safety.** The receiving service must send the secret in the webhook address, or Nexa refuses the
  mail. Who the mail is for is read from the address it was delivered to, not from what the sender
  wrote. HTML mail is cleaned, pictures from outside stay hidden until the reader shows them, mail
  marked as spam (Postmark score 5 or more) is dropped, and each workspace takes at most 500 outside
  messages a day.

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
Google sends for gmail.com. A domain of your own fixes that; the paid add-on lets a workspace add one.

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

## 2. Receiving

Pick one. Both post each message to Nexa's webhook address, and Nexa reads either format.

### CloudMailin (sign up with any email, Gmail included)

CloudMailin's free plan takes up to 10,000 messages a month, each up to 512 KB including
attachments, so larger files don't come through on that plan. No card is needed.

1. Sign up at <https://www.cloudmailin.com>. It gives you an address like `a1b2c3d4e5@cloudmailin.net`.
2. Make up a long random secret of at least 16 letters and numbers (a password manager can make one).
3. In CloudMailin, set the **Target URL** to
   `https://astute-nexa.onrender.com/mail/inbound/YOUR-SECRET`
   (use your own Nexa address if it differs), and set the **POST format** to **JSON (Normalized)**. Save.
4. In Render, add:
   - `NEXA_INBOUND_ADDRESS` = the cloudmailin.net address from step 1
   - `NEXA_INBOUND_SECRET` = the secret from step 2
   Keep the secret only in CloudMailin and Render, never in chat or in this repo.
5. Deploy, open Relay, copy your outside address (it has a `+` in it), and send it a message from
   another email account. It should land in your Relay inbox within a minute. If it doesn't,
   CloudMailin's delivery log shows what Nexa answered: `403` means the secret in the Target URL
   doesn't match Render, `400` means the POST format isn't JSON (Normalized), and a `200` with
   `"dropped"` says why the message was set aside.

Each person's address is your CloudMailin address plus `+` and a private tag, so CloudMailin must
accept mail to `+` addresses. The test in step 5 shows whether it does.

### Postmark

Postmark's free plan covers 100 emails a month, counting both sent and received, and it gives you
an inbound address with no domain needed. Postmark may refuse sign-ups from free email addresses
like Gmail.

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

### How invites look with Brevo

Brevo's web API can only send an invite as a file, not as the calendar part of the email that
Gmail and Outlook show as an invite card. So on Render's free plan:

- **Apple Calendar and Outlook** open `invite.ics` as an invite you can accept.
- **Gmail** shows `invite.ics` as an attachment; opening it adds the event to Google Calendar.
- **The Yes, Maybe and No buttons** in the email work everywhere, and are the surest way for a
  guest to answer. They open a Nexa page, and the answer is saved only when the guest presses one.

Sending through SMTP (`NEXA_SMTP_URL`) instead adds the invite as a proper calendar part, so Gmail
and Outlook show their own invite card with Yes, Maybe and No. Brevo's SMTP relay also listens on
port 2525, which some hosts that block the usual mail ports leave open; that is untested on Render.

### What a paid plan would add

- **Direct receiving without forwarding.** Pointing the domain's MX record straight at the
  receiving service needs Postmark's Pro plan (about $16.50 a month for 10,000 emails) or a paid
  CloudMailin plan. Nexa doesn't use it yet; forwarding does the same job for free.
- **More sending.** Brevo's free plan is 300 messages a day across all workspaces on the account.
  Its paid plans start at about $9 a month for 5,000 a month.

## What needs money or a domain

- Nothing above needs money or a domain.
- Past 10,000 received messages a month on CloudMailin, or 100 received or sent messages a month on
  Postmark, their paid plans start at a monthly fee.
- A domain of your own (about $10 to $15 a year) is optional. With the paid add-on it makes addresses
  look like `name@yourcompany.com` and helps mail stay out of spam.

## The downloaded app

The Windows, Mac and Linux app keeps everything on your computer, so mail there stays between the
people in that copy. For mail to and from the outside world, use the online version, where the
settings above live. Relay in the app has an **Open my online mail** button for that.
