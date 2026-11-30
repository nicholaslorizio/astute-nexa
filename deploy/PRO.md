# Nexa Pro: what it adds and how to set it up

Every workspace starts on **Free**. A workspace moves to **Pro** when its owner pays through
Stripe (see [STRIPE.md](STRIPE.md)). Pro is $10 a month per seat: each person (owner, admins and
members) and each AI agent account (an AI assistant someone connected) is a seat, and guests and paused agents are free
([how seats are counted](STRIPE.md#per-seat-billing)). The server checks the plan on every Pro action, so the screens
can't be used to get around it.

When plans aren't enforced (a self-hosted Nexa with no Stripe keys and no `NEXA_CLOUD`), every
workspace gets everything below, as before.

## Free and Pro side by side

| | Free | Pro |
|---|---|---|
| Storage per workspace | `NEXA_WORKSPACE_GB` (1 GB by default) | `NEXA_PRO_WORKSPACE_GB` (100 GB by default) |
| Video calls | up to 8 people, 60 minutes each | up to 16 people, no time limit |
| Call recording | no | yes, saved to the recorder's Vault |
| Roles and who can do what | owner, admin, member, guest, and the admin console's permissions for each role | the same |
| Activity log | the latest 200 events | search by words, person and dates, and download as CSV |
| Version history | the last 100 versions of each file | the last 500, plus named versions that are kept for good |
| Branding | Nexa's look | your logo and accent color, in the workspace and on guest call links |
| Fonts | Serif and Sans | 11 more fonts, shipped with Nexa |
| Stock images | no | search free photos from Openverse, and Pexels with a key |
| Built-in AI writing help | no | write, rewrite, summarize, ask about a doc, draft slides |
| Outside email | 25 outside addresses a day | 300 outside addresses a day |
| Your own email domain | no | send and receive as name@yourcompany.com |
| Single sign-on | no | sign in with a work account through any OpenID Connect provider, and require it for your domains |
| Directory sync | no | your identity provider adds, changes and removes people and groups over SCIM 2.0 |

Mail between people in the same workspace is never capped.

## What each Pro perk does

- **Storage.** Uploads past the Free limit are refused with a clear message. On Pro the limit is
  `NEXA_PRO_WORKSPACE_GB`. On Render with the GitHub data store, keep in mind that GitHub rejects
  files over 100 MB and slows down large repos, so 100 GB needs a real disk (a Render disk or
  your own server) before you sell it widely.
- **Calls.** Free calls end after 60 minutes, with a warning 5 minutes before. A new call can start
  right after. Pro has no limit and holds 16 people. **Record** asks the browser which tab or
  window to capture, mixes everyone's sound in, shows a red "Recording" badge to everyone in the
  call (guests too), and saves a `.webm` file to the recorder's **Call recordings** folder in Vault.
- **The activity log.** Every change goes into the activity log. On Pro, admins can search it and
  download it as CSV. (Roles and what each role may do are in the **Admin console** on every plan.)
- **Version history.** In any Write, Grid or Deck file, **History > Name the current version**
  (or the pencil next to an older one). Named versions are never pruned. Restore works as before.
- **Branding.** In **People > Branding**, upload a PNG, JPEG or WebP logo under 300 KB and pick an
  accent color. Guest call links show the same logo and color.
- **Fonts.** Inter, Open Sans, Lato, Montserrat, Oswald, Lora, Merriweather, Playfair Display,
  Source Serif 4, JetBrains Mono and Caveat, all under the SIL Open Font License and served from
  Nexa itself (no font CDN). Pick one in Write's toolbar or in Deck's text panel.
- **Stock images.** The **Stock image** button in Write and **Stock** in Deck search free photos. Nexa
  fetches each image itself and adds the credit line the license asks for under it.
- **Your own email domain.** In **Admin console > Email domains**, an owner or admin adds the
  domain, copies the DNS records Nexa shows, and clicks **Check**. Once verified, people send from
  `name@yourcompany.com`, and mail forwarded to the domain's Nexa address lands in their inbox.
  Steps and the forwarding options: [MAIL.md](MAIL.md#your-own-domain-pro).
- **Single sign-on and directory sync.** In **Admin console > Single sign-on and directory sync**,
  an owner connects the company's identity provider. People sign in with their work account, and
  the provider adds, turns off and removes people here (each counts toward seats like anyone
  else). Needs `NEXA_SECRET_KEY` on the server. Steps: [DIRECTORY.md](DIRECTORY.md).
- **Built-in AI writing help.** The AI button in Write and Deck. Each Pro workspace gets `NEXA_AI_DAILY_LIMIT`
  requests a day (100 by default). The AI only sees the text the person sends it.

## Settings to add in Render

Open the service in Render, then **Environment > Add Environment Variable**. All are optional.

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | Turns on built-in AI writing help for Pro workspaces. Make a key at <https://console.anthropic.com>. **Using it costs money**, billed by the AI provider per use. |
| `NEXA_AI_MODEL` | `claude-opus-5-5` | Which AI model to use. |
| `NEXA_SECRET_KEY` | none | A long random value, so owners can save single sign-on settings. Keep it the same once set. See [DIRECTORY.md](DIRECTORY.md). |
| `NEXA_AI_DAILY_LIMIT` | `100` | AI requests per Pro workspace per day. Lower it to cap the AI bill. |
| `NEXA_PEXELS_API_KEY` | none | Adds Pexels to stock image search. Free key at <https://www.pexels.com/api/>. Openverse works without any key. |
| `NEXA_PRO_WORKSPACE_GB` | `100` | Storage for a Pro workspace. |
| `NEXA_FREE_CALL_PEOPLE` | `8` | Most people in a Free call. |
| `NEXA_FREE_CALL_MINUTES` | `60` | Longest Free call. `0` means no limit. |
| `NEXA_PRO_CALL_PEOPLE` | `16` | Most people in a Pro call. More than 16 on peer-to-peer calls gets slow on most laptops. |
| `NEXA_MAIL_PER_DAY_FREE` | `25` | Outside addresses a Free workspace can email each day. |
| `NEXA_MAIL_PER_DAY_PRO` | `300` | The same for Pro. |

Outside email has its own settings: see [MAIL.md](MAIL.md).

After saving, Render restarts the service. Nexa writes one line to the log saying which of these
are on.

Keep every key private. Paste it only into Render's Environment page, never into a chat, an email
or the code.
