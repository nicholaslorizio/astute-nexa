<p align="center"><img src="public/icons/icon.svg" width="88" alt="Astute Nexa logo"></p>

<h1 align="center">Astute Nexa</h1>

<p align="center"><b>Docs, sheets, slides, chat and calls, mail, calendar and files. One workspace your team owns.</b></p>

<p align="center"><a href="https://astutenexa.pro/cloud"><img src="https://img.shields.io/badge/Use_it-in_your_browser-6D4BFF?style=for-the-badge" alt="Use it in your browser"></a> <a href="#download-for-your-computer"><img src="https://img.shields.io/badge/Download-Windows_%C2%B7_Mac_%C2%B7_Linux-22C7E8?style=for-the-badge" alt="Download for Windows, Mac or Linux"></a></p>

<p align="center">Write · Grid · Deck · Huddle · Relay · Cadence · Vault</p>

<h2 align="center"><a href="https://astutenexa.pro/cloud">Use it in your browser</a></h2>

<p align="center"><b><a href="https://astutenexa.pro/cloud">astutenexa.pro/cloud</a></b></p>

<p align="center">Nothing to install · make a workspace for your team and invite them with one link · chat and video calls between users<br>Basic is $15 a person a month and Pro, with every app, is $25 a person a month, with 14 days of Pro free to try.</p>

<a id="download-for-your-computer"></a>
<h3 align="center"><a href="https://github.com/nicholaslorizio/astute-nexa/raw/main/download/Astute-Nexa-Setup.exe">Download free for Windows</a></h3>

<p align="center">Windows 10 and 11 · 31 MB · nothing else to install<br>Also for <a href="#mac">Mac</a> and <a href="#linux">Linux</a></p>

1. Click **Download free for Windows** above.
2. Open the file. If your browser asks, choose **Keep**.
3. Windows may show "Windows protected your PC" because Nexa is new and not yet signed. Click **More info**, then **Run anyway**.
4. Click **Next**, **Install**, **Finish**. Nexa opens in its own window and adds itself to your Start menu and desktop.

Your files stay on your computer, in `%LOCALAPPDATA%\Astute Nexa`. Uninstalling Nexa keeps them.

## Mac

<p><b><a href="https://github.com/nicholaslorizio/astute-nexa/raw/main/download/Astute-Nexa-Mac-AppleSilicon.zip">Download for Mac with Apple silicon (M1 or newer)</a></b> · <b><a href="https://github.com/nicholaslorizio/astute-nexa/raw/main/download/Astute-Nexa-Mac-Intel.zip">Download for Mac with Intel</a></b><br>macOS 11 or newer · about 66 MB · not sure which? Apple menu &gt; About This Mac shows "Chip: Apple" or "Processor: Intel".</p>

1. Open the zip, then drag **Astute Nexa** into your **Applications** folder.
2. Double-click **Astute Nexa**. macOS warns that it can't verify the app, because Nexa is new and not yet signed. Click **Done**.
3. Open **System Settings > Privacy & Security**, scroll down and click **Open Anyway** next to Astute Nexa, then enter your Mac password and click **Open**. You only do this once.

On macOS 14 or older, Control-click the app, choose **Open**, then **Open** again. Nexa opens in its own window when Chrome, Edge or Brave is installed, and in Safari otherwise. Your files stay in `~/Library/Application Support/Astute Nexa`.

## Linux

- **Ubuntu, Debian, Mint, Pop!_OS:** <b><a href="https://github.com/nicholaslorizio/astute-nexa/raw/main/download/astute-nexa_0.2.0_amd64.deb">download the .deb</a></b> (39 MB), double-click it and click **Install**, then open Astute Nexa from your app menu.
- **Any other 64-bit Linux:** <b><a href="https://github.com/nicholaslorizio/astute-nexa/raw/main/download/Astute-Nexa-Linux-x64.tar.gz">download the .tar.gz</a></b> (66 MB), unpack it and run `./install.sh` in the folder. It installs for your user with no password and adds Astute Nexa to your app menu.

Nexa opens in its own window when Chrome, Chromium, Edge or Brave is installed. Your files stay in `~/.astute-nexa`.

### Updates

From version 0.2.0 the downloaded app updates itself. It checks GitHub when it opens and every few hours, downloads the new version in the background (about 1 MB), and shows **"Astute Nexa 0.2.1 is ready. Close this window and open Astute Nexa again to use it."** Your files are never touched. If an update ever fails to start three times, the app goes back to the version you installed.

- **Installed 0.1.0 before November 30, 2026?** Download and install once more from the links above. Your files stay. After that, updates come by themselves.
- A release that changes Nexa's building blocks (its dependencies) can't come as a small update, so the app says **needs a fresh download** with a link here instead.
- To turn updates off, set `NEXA_UPDATES=off` before starting the app.
- Publishing an update: change `version` in `package.json`, run `node desktop/make-update.js`, and commit `download/nexa-app.tar.gz` and `download/latest.json` to `main`. Apps pick it up within a few hours.

### Email from the downloaded app

Mail between people on the same computer works right away. To email anyone else, use your online workspace: in **Relay**, click **Open my online mail**. The online version sends and receives outside mail once it's set up ([deploy/MAIL.md](deploy/MAIL.md)).

### Video calls from the downloaded app

The downloaded app keeps everything on your computer, so nobody else can reach it. Its call buttons go through the online version instead:

1. Make an online workspace at [astutenexa.pro/cloud](https://astutenexa.pro/cloud) if you don't have one.
2. In the app, open **Huddle**, pick a conversation and click **Video call**.
3. Type your online workspace's name once and click **Open for calls**. It opens in a new window and the app remembers it.
4. Call anyone in that workspace, or click **Call link** there to text a link that someone can join from their phone with no account. Got a call link from someone else? Paste it in the same box and click **Join**.

To chat with other people too, use the online version, or run Nexa on your own server as shown below.

---

## Other ways to run it

Pick one. Each way gives you the same app, and these work on Mac and Linux too.

### 1. Run it with one command (Windows, Mac or Linux)

Install [Node.js 22.5 or newer](https://nodejs.org), then open a terminal and run:

```
npx github:nicholaslorizio/astute-nexa
```

Nexa starts and opens in your browser at http://localhost:4580.

### 2. Double-click to start

1. On this page, click **Code**, then **Download ZIP**, and unzip it.
2. Double-click the starter for your computer:
   - **Windows:** `start-windows.bat`
   - **Mac:** `start-mac.command` (the first time, right-click it and choose **Open**)
   - **Linux:** `start-linux.sh`

The first start takes about a minute while it gets ready. If Node.js is missing, the starter opens its download page for you.

### 3. Run it on a server with Docker

```
docker build -t astute-nexa .
docker run -d -p 4580:4580 -v nexa-data:/data --name nexa astute-nexa
```

### 4. Host it in the cloud

The online version, where anyone can make their own workspace from a link, runs with `NEXA_CLOUD=1`. Two ways to host it:

- **Render, free, no card:** [deploy/RENDER.md](deploy/RENDER.md). The `render.yaml` blueprint sets it up, and workspaces are kept in a private GitHub repo of yours because Render's free plan has no lasting disk.
- **Your own server:** [deploy/README.md](deploy/README.md) sets it up on a Linux server with HTTPS and nightly backups.

Both have Google and Apple sign-in ready to switch on.

### Paid plans

The hosted version has two plans, both priced per person a month. **Basic** ($15) has the core apps: docs, sheets, slides, chat and calls, mail, calendar and files, with your own AI agent. **Pro** ($25) has every app, including Shield, Helm, RMM and Vault Compliance, with nothing extra to buy, and starts with a 14-day free trial. You pick a plan when you make a workspace and go straight to card checkout, where the price, the monthly renewal and the trial end date are shown before you pay. You can cancel in Nexa under **Settings > Plan** at any time. Workspaces made before this pricing keep the plan they have. Running your own copy of this repository stays free.

This repository is the free suite, and it stays free and open source under the AGPL. Paid plans (Pro and Enterprise, card payments, email on your own domain, and single sign-on with directory sync) come from a separate add-on that is not part of this repository. The hosted version at [astutenexa.pro](https://astutenexa.pro/cloud) runs with it.

Nexa loads an add-on from the folder named in `NEXA_ADDON`, or from a folder named `addon` next to the app. Without one, every workspace is on Free. How an add-on plugs in is written at the top of [server/addon.js](server/addon.js).

### Email to outside addresses

Relay can send to and receive from any email address, on every plan, with free services and no domain of your own: Brevo to send (its web API works on Render's free plan, which blocks mail ports), and CloudMailin or Postmark to receive. With the paid add-on, a workspace can also send and receive as `name@yourcompany.com`. Steps: [deploy/MAIL.md](deploy/MAIL.md).

## Sign up

1. Open Nexa. The first person to arrive sets up the workspace: your name, email and a password. That makes you the owner.
2. Leave **Add a sample doc, budget and deck** ticked if you want something to look around in.
3. Go to **People**, copy the **team link** and send it to your team. Anyone with the link makes an account in seconds. You can limit it to your email domain or turn it off.
4. Or invite someone by email from **People**. Invites can make them a member, an admin or a guest.

**Admin console (for IT teams):** owners and admins open it from the account menu, the app grid, or **People > Admin console**. It has everyone in one list with search and filters, role changes, password reset links, turning accounts off and removing people, the invites nobody has used yet (with **Cancel invite**), a **Download people list** CSV, and **Roles and permissions**: a table where an owner ticks what admins, members and guests may do (invite people, create channels, email outside addresses, make public file links, make guest call links). Owners can always do everything. It's in every plan, and every change goes into the activity log.

**Two-step sign-in:** anyone who signs in with a password can turn it on in **Profile and password**. After the password, Nexa asks for the 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password or any app that takes a setup key). Turning it on gives 10 backup codes, each good for one sign-in without the phone. Turning it on signs out your other sessions. If someone loses their phone and their backup codes, an admin can turn it off for them from **People > More > Turn off two-step sign-in** (only an owner can for an admin or owner), which signs them out everywhere. People who sign in with Google, Apple or single sign-on use that provider's second step instead. App passwords for mail, calendar and file sync don't ask for a code.

**Forgot a password?** When the server can send email (`NEXA_BREVO_API_KEY` or `NEXA_SMTP_URL`, plus `NEXA_PUBLIC_URL`), the sign-in page has **Forgot your password?**: it emails a link that works once, for one hour, at most three an hour per address, and answers the same whether or not the address has an account. Without email, an admin opens **People**, clicks **More** next to the person, then **Make a password reset link**, and sends it with **Open in my mail app** or any chat. That link works once, for 24 hours. Either way, someone with two-step sign-in still needs their code after setting a new password.

**Leaving or tidying up:** an admin can remove a person from **People > More > Remove from workspace**. Anyone can delete their own account from **Profile and password**. On the online version, an owner can also delete the whole workspace there. A removed person's files, mail and events are deleted; their past chat messages stay, shown as from a former member.

**Install it like an app:** on Home, click **Install** (Chrome, Edge) or use **Share > Add to Home Screen** (iPhone, iPad). Nexa then opens in its own window with its own icon.

## What's inside

| App | What it does |
|---|---|
| **Write** | Documents with headings, lists, tables, images, links and version history. Opens and saves `.docx`, and brings over a whole folder (or a `.zip`) of Word files with their subfolders and dates. On Pro: more fonts, stock images, named versions and, coming soon, built-in AI writing help. |
| **Grid** | Spreadsheets with 73 built-in functions, several sheets, cross-sheet references, formatting, charts and summary tables (group rows, then total, count or average them on a tab that updates by itself). Opens and saves `.xlsx` and `.csv`. |
| **Deck** | Slide decks with five themes, text, shapes and images, and a full-screen presenter. Opens and saves `.pptx`. On Pro: more fonts and stock images, with built-in AI writing help coming soon. |
| **Huddle** | Team channels, direct messages, threads, reactions, file sharing, and voice and video calls with screen sharing. Call notes write down what people say, for everyone in the call to see. On Pro: 16-person calls with no time limit, and recording. |
| **Relay** | Mail for your team, with threads, drafts, attachments, emoji and search. **Add a Huddle call link** puts a video call link in an email that anyone can join from their browser. Sends to and receives from outside addresses once mail is set up ([deploy/MAIL.md](deploy/MAIL.md)). **Import mail** brings a mailbox over from Outlook (`.pst`), Gmail or Thunderbird (`.mbox`), Apple Mail or single `.eml` files, with folders, dates, read state and attachments. |
| **Cadence** | Calendars with invites, RSVPs, free/busy, repeating events, and `.ics` import and export. Guests outside the workspace get standard calendar invites that Google Calendar, Outlook and Apple Calendar accept, with the Huddle call link, and their answers come back to Cadence. |
| **Vault** | All your files in one place: uploads of any kind, folders, version history, share links, Trash, and sync to Windows, Mac, Linux and phones. |

Sharing works the same everywhere: a file is private until you share it, people get **view** or **edit**, and folders pass access on to what's inside.

## Use your own AI assistant in Nexa

Nexa has a built-in MCP server, so anyone in a workspace can connect their own AI assistant (any app that takes a remote MCP server) and ask it to work with their files, mail, calendar, chat and call notes. Nexa adds no AI charges: each person uses their own assistant's plan. It works on every plan.

In Nexa, open your account menu and choose **Connect an AI assistant**. Copy the address it shows. On the online version it looks like `https://astutenexa.pro/w/<your-workspace>/mcp`. Every assistant uses this same address.

**Claude (claude.ai or the Claude desktop app)**

1. In Claude, open **Settings**, then **Connectors**, and choose **Add custom connector**. Name it Astute Nexa and paste the address.
2. Click **Connect**, sign in to Nexa if asked, and click **Allow**.
3. In a chat, turn on Astute Nexa from the tools menu and ask, for example, "Make a doc with notes from my last call."

**ChatGPT**

1. In ChatGPT on the web, open **Settings**, then **Apps & Connectors**. Under **Advanced settings**, turn on **Developer mode**.
2. Choose **Create**. Name it Astute Nexa, paste the address, and set **Authentication** to **OAuth**.
3. Click **Create**, sign in to Nexa if asked, and click **Allow**.
4. In a chat, choose **Developer mode** from the **+** menu, turn on Astute Nexa, and ask, for example, "Summarize my unread mail." ChatGPT asks before it uses a tool that makes something, like a new file or a mail draft.

On ChatGPT Business, Enterprise or Edu, a workspace admin may need to allow custom connectors first. Nexa also has the read-only `search` and `fetch` tools that ChatGPT deep research looks for.

**Claude Code and other MCP apps:** apps that sign in with OAuth use the address above. For apps that take a key, click **Make a key** on the same page. For Claude Code it shows a command like `claude mcp add --transport http astute-nexa <address> --header "Authorization: Bearer <key>"`.

**What an assistant can do:** find and read documents, sheets, decks, mail, calendar events, chat channels and call notes; make new documents, sheets and decks; save mail drafts; add comments; and write call notes as a document. It can use emoji, typed as they are or as `:shortcodes:` like `:tada:`. It only sees what the person who connected it can open, and its comments and suggestions say which assistant made them.

**What stays with people:** an assistant's changes to existing files are suggestions. Someone who can edit the file accepts or rejects each one from the **Review** button in Write, Grid and Deck. No assistant can send mail, post in chat, delete anything or change sharing.

**AI agent accounts:** each assistant someone connects works as its own agent account, named for the app and the person, like "ChatGPT for Nick". It is listed on the People page with an AI agent label and its person's name. Files, mail drafts, call notes, comments and suggestions it makes are marked as its own, and the activity log shows it as the agent of its person. It never sees more than its person can, and it stops when its person is turned off or removed. Its person or an admin can pause it (an agent an admin paused stays paused until an admin turns it back on), remove it, or give it a photo.

**Approve-first admin:** an AI agent can propose inviting someone or changing a person's role, account status, name or job title, never make the change. Nexa also flags inactive people and agents, agents whose person is turned off, too many admins, unusual agent activity and invites left unaccepted, and proposes a fix for each. Every proposal waits on the People page until an owner or admin approves it, with the usual seat confirmation on Pro. Details: [deploy/AI-ASSISTANTS.md](deploy/AI-ASSISTANTS.md#approve-first-admin).

**Profile photos:** people can add a photo from **Your profile** in the account menu. Without one, they show their initials, and agents show the agent mark. The browser shrinks a photo to 256 pixels before it is sent; Nexa takes PNG, JPEG or WebP pictures up to 512 KB.

**For admins:** in the admin console, owners can turn AI assistant connections and call notes off for the whole workspace, and disconnect everyone. Roles and permissions say which roles may connect an assistant and take call notes. Every change an assistant makes is written to the activity log. Details are in [deploy/AI-ASSISTANTS.md](deploy/AI-ASSISTANTS.md).

### Call notes

In a call, click **Notes**. Everyone in the call, guests included, sees that notes are on for as long as they stay on. Each person's own browser turns what they say into text with its built-in speech-to-text, so no recording is kept and no paid service is used. Afterwards, the people in the call's channel can read the notes, save them as a document, or ask their Claude to write them up with a summary, decisions and action items.

Good to know: speech-to-text works in Chrome, Edge and Safari but not Firefox; Chrome and Edge send the sound to Google's or Microsoft's speech service to turn it into text; people who are muted and guests aren't written down; and speech-to-text can mishear names and numbers.

## Sync your files to your computer and phone

Vault works as a network drive, so files show up in your computer's own file browser.

1. In Vault, click **Sync**.
2. Click **Make a sync password**. Use it only for syncing; your main password won't work there.
3. Follow the steps shown for your device:
   - **Windows:** File Explorer > This PC > **Map network drive**. Windows needs HTTPS, so use this on a hosted Nexa.
   - **Mac:** Finder > Go > **Connect to Server**.
   - **Linux:** your file manager's **Connect to Server**, or `rclone bisync` for two-way sync with offline copies.
   - **iPhone and Android:** a free WebDAV app, such as Documents by Readdle on iPhone, or FolderSync, Solid Explorer or Material Files on Android.

Write, Grid and Deck files appear on the drive as `.docx`, `.xlsx` and `.pptx`. Saving over one from another app on your computer keeps the old version in history.

## Settings

Set these as environment variables before you start Nexa. All are optional.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `4580` | Port to listen on. |
| `HOST` | `0.0.0.0` | Address to listen on. Use `127.0.0.1` to keep it on your computer only. |
| `NEXA_DATA` | `~/.astute-nexa` | Folder for the database and files. Back this folder up. |
| `NEXA_SECURE_COOKIES` | off | Set to `1` when Nexa is served over HTTPS. |
| `NEXA_TRUST_PROXY` | off | Set to `1` behind a reverse proxy or load balancer. On Render it counts two proxies (Cloudflare, then Render's own) by itself. |
| `NEXA_PROXY_HOPS` | none | How many proxies sit in front of Nexa, if `NEXA_TRUST_PROXY` guesses wrong. Visit `/cloud/ip` to check the address Nexa sees for you. |
| `NEXA_BREVO_API_KEY` | none | A Brevo API key, so Relay can send mail outside your team over HTTPS. Use this on Render's free plan, which blocks mail ports. See [deploy/MAIL.md](deploy/MAIL.md). |
| `NEXA_SMTP_URL` | none | An SMTP server, such as `smtps://user:pass@smtp.example.com`, instead of Brevo, on hosts that allow mail ports. |
| `NEXA_MAIL_FROM` | none | The From address for outside mail (the sender you confirmed in Brevo). `NEXA_SMTP_FROM` works too. |
| `NEXA_INBOUND_ADDRESS`, `NEXA_INBOUND_SECRET` | none | Your CloudMailin or Postmark inbound address and a secret of your own, so Relay receives outside mail. See [deploy/MAIL.md](deploy/MAIL.md). |
| `NEXA_INBOUND_PER_DAY`, `NEXA_INBOUND_SPAM_SCORE` | `500`, `5` | Outside messages each workspace takes a day, and the Postmark spam score that gets dropped. |
| `NEXA_MAIL_PER_DAY_FREE` | `25` | Outside addresses a workspace can email each day. |
| `NEXA_MAX_UPLOAD_MB` | `100` | Largest file one person can upload. |
| `NEXA_QUOTA_GB` | none | Storage limit for each person. |
| `NEXA_SOURCE_URL` | this repo | The source code link shown in the app, which the AGPL asks you to offer. Point it at your copy if you change the code. |
| `NEXA_CLOUD` | off | Set to `1` to host many workspaces on one server, each opened at `/w/<name>`. |
| `NEXA_PUBLIC_URL` | none | The site's `https://` address, needed for Google and Apple sign-in, and used for a workspace's own single sign-on. |
| `NEXA_SECRET_KEY` | made in `NEXA_DATA` on a self-hosted server | A long random value that locks saved sign-in secrets, including two-step sign-in keys. Needed on the cloud host and hosted servers. Keep it the same once set: changing it turns off everyone's two-step sign-in codes until they set it up again. |
| `NEXA_MAX_WORKSPACES` | `100` | With `NEXA_CLOUD`, the most workspaces the server will hold. |
| `NEXA_WORKSPACE_GB` | `1` | With `NEXA_CLOUD`, storage for each workspace. |
| `NEXA_GOOGLE_CLIENT_ID`, `NEXA_GOOGLE_CLIENT_SECRET` | none | Turn on Continue with Google. |
| `NEXA_APPLE_CLIENT_ID`, `NEXA_APPLE_TEAM_ID`, `NEXA_APPLE_KEY_ID`, `NEXA_APPLE_PRIVATE_KEY_FILE` | none | Turn on Continue with Apple. |
| `NEXA_GITHUB_REPO`, `NEXA_GITHUB_TOKEN` | none | With `NEXA_CLOUD`, keep workspaces in a private GitHub repo, for hosts whose disk is wiped on restart. See [deploy/RENDER.md](deploy/RENDER.md). |
| `NEXA_DATA_KEY` | none | A long random value (32 characters or more) that locks every workspace copy before it goes to the GitHub repo, so the repo holds nothing readable. Keep a copy somewhere safe: without it the saved workspaces can't be opened. See [deploy/RENDER.md](deploy/RENDER.md). |
| `NEXA_DATA_OLD_KEYS` | none | Earlier values of `NEXA_DATA_KEY`, comma separated, so data saved with them still opens after a key change. |
| `NEXA_MIN_FREE_MB` | `2048` | With `NEXA_CLOUD`, stop making new workspaces when free disk drops below this. |
| `NEXA_TURN_CF_KEY_ID`, `NEXA_TURN_CF_API_TOKEN` | none | A Cloudflare TURN key, so calls connect on networks that block direct connections. See [deploy/RENDER.md](deploy/RENDER.md). |
| `NEXA_TURN_URLS`, `NEXA_TURN_USERNAME`, `NEXA_TURN_CREDENTIAL` | none | Any other TURN server, with a fixed login. Use `NEXA_TURN_SECRET` instead of the user name and password for coturn's `use-auth-secret`. |
| `NEXA_FREE_CALL_PEOPLE`, `NEXA_FREE_CALL_MINUTES` | `8`, `60` | Call size and length. `0` minutes means no limit. |
| `NEXA_ADDON` | `addon` next to the app, when it exists | The folder of a paid add-on to load, or `off` to run without one. See [server/addon.js](server/addon.js). |
| `NEXA_ICE_POLICY` | `all` | Set to `relay` to send every call through TURN, to check the relay works. |
| `NEXA_ONLINE_URL` | `https://astutenexa.pro` | Where a Nexa that only its own computer can reach (the downloaded app, or `HOST=127.0.0.1`) sends people to make calls. Set to `off` to keep its own call buttons. |

## Security

- Passwords are hashed with scrypt. Sessions use HTTP-only cookies.
- Every change needs a same-site request, which blocks cross-site forgery.
- A strict Content Security Policy blocks outside scripts, and documents are cleaned of scripts on save.
- Public share links can expire, can be view-only, and the owner can turn them off for the whole workspace.
- Disabling an account ends its sessions and live connections at once. So does using a password reset link.
- With `NEXA_DATA_KEY` set, the online version's copy of each workspace on GitHub, Vault documents and files included, is locked with AES-256-GCM before upload. A wrong or missing key stops the server from starting instead of overwriting anything. A daily backup of each workspace is kept for 14 days and can be put back with `npm run backups`.
- Two-step sign-in codes follow RFC 6238. Each code works once, five wrong codes end the sign-in, backup codes are stored hashed, and the app keys are locked with `NEXA_SECRET_KEY`.
- With the paid add-on, card payments happen on the payment processor's own page, so Nexa never sees card numbers. Its keys are read from the environment only, and every payment webhook is checked against its signature.
- Mail hides pictures from outside sites until you click **Show pictures**, so senders can't track when you open their mail.
- The first time someone signs in with Google or Apple to an account that has a password, that password is cleared and its sessions end. This stops anyone who made the account first with someone else's email.
- The online version has a plain-words [privacy page](cloud-web/privacy.html) and [terms](cloud-web/terms.html), linked from its start page and Home.

Found a security problem? Please open a private security advisory on this repo instead of a public issue.

## For developers

```
git clone https://github.com/nicholaslorizio/astute-nexa
cd astute-nexa
npm install
npm start      # http://localhost:4580
npm test       # 53 tests
```

No build step. The server is Node.js with Express, SQLite (built into Node) and WebSockets. The front end is plain JavaScript.

- `server/` the API, realtime, mail, calendar, Vault, WebDAV and the add-on loader
- `public/` the web app, one file per app in `public/js/`
- `shared/` the formula engine and deck themes, used by both sides
- `test/` the test suite

## Coming next

- **Coming to Pro:** HR, Recruiting, Books for accounting, and a Marketing engine for ads, each included in Pro when it ships.
- **Cross-company chat.** Huddle works inside one workspace today. Chat and calls between different companies' workspaces are coming with paid plans, under proper licensing.

## Contact

Questions, partnerships and reseller enquiries: [nick@astutenexa.pro](mailto:nick@astutenexa.pro)

## More

- [What Nexa does today](ABOUT-NEXA.md), including what v1 does not do yet
- [Brand guide](BRANDING.md)
- [Open source licenses of the parts Nexa uses](LICENSES.md)

## License

Astute Nexa is free software under the [GNU Affero General Public License v3.0](LICENSE). You can use, change and share it. If you run a changed version for other people over a network, you must offer them your source code too.

Other product names mentioned here are trademarks of their owners. Astute Nexa is not affiliated with or endorsed by them.
