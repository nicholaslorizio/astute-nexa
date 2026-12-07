# Put the online version on Render's free plan

This runs the online version of Astute Nexa, where anyone can make their own workspace from a link,
for free on [Render](https://render.com). No card is needed. Render's free plan wipes its disk whenever
the server restarts or sleeps, so Nexa keeps every workspace in a private GitHub repo of yours and
brings them back on start.

## What you get

- An address like `https://astute-nexa.onrender.com` with HTTPS.
- Live chat and calls in Huddle, and Write, Grid, Deck, Relay, Cadence and Vault.
- Up to 30 workspaces, 50 MB each, with uploads up to 10 MB. Change these in Render under
  **Environment** (`NEXA_MAX_WORKSPACES`, `NEXA_WORKSPACE_GB`, `NEXA_MAX_UPLOAD_MB`).

Limits of the free plan:

- After 15 minutes with no visitors the server sleeps. The next visitor waits about a minute while it wakes.
- Render gives 750 free hours a month, enough to stay on all month.
- Nexa saves changed workspaces to GitHub once a minute and again when Render stops the server.
  If the server crashes outright, the last minute of changes can be lost.
- Render may restart a free server at any time. Data comes back from GitHub when it does.

## 1. Make the private data repo on GitHub

1. Open <https://github.com/new>.
2. Name it `nexa-data`, choose **Private**, and tick **Add a README file**. The README matters: Nexa
   can't save to a repo with no commits.
3. Click **Create repository**.

## 2. Make a token that can only reach that repo

1. Open <https://github.com/settings/personal-access-tokens/new>.
2. Give it a name like `Astute Nexa data` and pick an expiry.
3. Under **Repository access**, choose **Only select repositories** and pick `nexa-data`.
4. Under **Permissions**, set **Contents** to **Read and write**. Leave everything else as it is.
5. Click **Generate token** and copy it. Paste it only into Render in the next step.

## 3. Create the service on Render

1. Sign up at <https://render.com> with your GitHub account. The free plan needs no card.
2. Click **New**, then **Blueprint**, and pick the `astute-nexa` repo. Render reads `render.yaml`.
3. Render asks for two values:
   - `NEXA_GITHUB_REPO`: your user name and the data repo, like `nicholaslorizio/nexa-data`
   - `NEXA_GITHUB_TOKEN`: the token from step 2
4. Click **Apply**. The first build takes a few minutes.
5. Open the service's address and add `/cloud/` to make the first workspace.

## 4. Lock the saved data and keep the key safe

Workspaces, including Vault documents and uploaded files, are saved to the `nexa-data` repo. Set a data
key so they are locked (AES-256-GCM) before they leave the server, and anyone who opens the repo sees
nothing readable.

1. Make a key. On a Mac or Linux terminal run `openssl rand -base64 32`, or use a password manager to
   make a random password of 40 characters or more.
2. **Save the key in your password manager first.** Without it the saved workspaces can't be opened,
   by you or anyone else. Nobody can recover it.
3. In Render, open the service, then **Environment**, and add `NEXA_DATA_KEY` with the key.
4. Save. Render redeploys. The data already on GitHub still loads, and every workspace is saved again
   locked within a minute. The log line asking you to set `NEXA_DATA_KEY` goes away.

Also set `NEXA_SECRET_KEY` to a different random value of the same kind: it locks saved sign-in
secrets such as two-step sign-in keys.

What the key does and doesn't cover:

- The copies on GitHub, the daily backups and the server's own secret file are locked. Earlier plain
  copies stay in the repo until their backups age out after 14 days, and in GitHub's own storage until
  GitHub clears unused data.
- On Render's server itself the workspaces are not encrypted on disk while it runs. That disk is wiped
  every time the server restarts.

**If the key is wrong or missing,** the service won't start and the log says a file is locked with a
data key this server doesn't have. Nothing is changed or overwritten. Put the right key back in
**Environment**.

**To change the key,** set `NEXA_DATA_KEY` to the new key and add the old one to `NEXA_DATA_OLD_KEYS`
(several old keys can be listed, comma separated). Everything is saved again with the new key within a
minute. Keep the old key there for at least 14 days, because older backups stay locked with it.

## Daily backups

On the first save of each day, Nexa keeps that morning's copy of every workspace under `backups/` in
the data repo, for 14 days. They point at copies already in the repo, so they cost almost no space.
A deleted workspace keeps its backups for the same 14 days.

To see them or put one back, run these from a copy of this repo on any computer, with the same
`NEXA_GITHUB_REPO` and `NEXA_GITHUB_TOKEN` as Render (the data key isn't needed):

```
npm run backups -- list
npm run backups -- restore acme 2026-12-07
```

The running server brings the restored copy in within a minute, even if someone changed the workspace
in the meantime. The copy it replaced is kept as a backup too, so a restore can be undone. Avoid
restoring while Render is deploying.

## Make calls work on every network (free TURN relay)

Huddle calls connect people's browsers directly. That works on most home Wi-Fi, but many mobile
networks, offices and hotels block direct connections, and then a call needs a TURN relay in the
middle. Render can't run one, so Nexa uses Cloudflare's. Cloudflare's docs say the first 1,000 GB
each month is free, which is many hours of video calls.

1. Sign up or sign in at <https://dash.cloudflare.com>.
2. Open **Realtime** (<https://dash.cloudflare.com/?to=/:account/calls>) and create a **TURN key**.
3. Copy the two values it shows: the **TURN Token ID** and the **API token**.
4. In Render, open the service, then **Environment**, and add:
   - `NEXA_TURN_CF_KEY_ID`: the TURN Token ID
   - `NEXA_TURN_CF_API_TOKEN`: the API token
5. Save the changes. Render redeploys the service.

Nexa keeps the API token on the server and hands each signed-in person a login that expires after a day.
To check it works, add `NEXA_ICE_POLICY` = `relay` for a few minutes: every call then goes through
Cloudflare, so a call that connects proves the relay works. Remove it afterwards.

Any other TURN service works too: set `NEXA_TURN_URLS`, `NEXA_TURN_USERNAME` and
`NEXA_TURN_CREDENTIAL` instead.

## Google and Apple sign-in

Both stay off until their keys are set. Follow the Google and Apple parts of
[README.md](README.md), with these two changes:

- The sign-in return address is `https://<your-service>.onrender.com/sso/google/callback`
  (or `/sso/apple/callback`).
- Add the keys in Render under **Environment** instead of `/etc/astute-nexa.env`.

Render tells Nexa its own address, so `NEXA_PUBLIC_URL` isn't needed unless you add your own domain.

## Updating

Render rebuilds and restarts on every push to `main`. Workspaces are saved to GitHub before it stops
and come back when it starts.

## Check the sign-up limit sees real visitors

Nexa limits how many workspaces one visitor can make in a day. Behind Render, it reads the visitor's
address two proxies back (Cloudflare, then Render's own), so nobody can dodge the limit by faking an
address. After a deploy, open `https://<your-service>.onrender.com/cloud/ip` on your phone with Wi-Fi
off. It should show your phone's own public address, not a Cloudflare or Render one. If it doesn't,
set `NEXA_PROXY_HOPS` under **Environment** to the number of proxies, and check again.

## If something goes wrong

- **The service won't start and the log says GitHub 401 or 403:** the token is wrong, expired, or
  can't write to `nexa-data`. Make a new one as in step 2 and replace it under **Environment**.
- **The service won't start and the log says a file is locked with a data key this server doesn't have:**
  `NEXA_DATA_KEY` is missing or not the key the data was saved with. Put the saved key back. See step 4.
- **The log says the GitHub repo is empty:** the data repo has no README. Add any file to it on GitHub.
- **The log says it can't find the branch:** check `NEXA_GITHUB_REPO` and that the token was given that repo.
- **A call says "Can't connect":** one of the two networks blocks direct calls. Set up the TURN relay
  above. If it's set up already, look in the log for a line saying Nexa could not get TURN logins
  from Cloudflare, which means the TURN values in **Environment** are wrong.
- **"This server is full for now":** 30 workspaces exist. Raise `NEXA_MAX_WORKSPACES`, keeping in
  mind that every workspace is saved to the data repo.
