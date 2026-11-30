# Claude in Nexa (MCP) and call notes

Nexa runs an MCP server inside every workspace. People connect their own Claude to it, so Nexa needs no AI key and adds no AI charges for this. (The built-in Claude buttons on the Pro plan are separate: they use the workspace's `ANTHROPIC_API_KEY`, see [PRO.md](PRO.md).)

## Addresses

| Where Nexa runs | MCP address |
|---|---|
| Online version (one server, many workspaces) | `https://<host>/w/<workspace>/mcp` |
| Your own server or the desktop app | `https://<host>/mcp` (or `http://localhost:4580/mcp` on your own computer) |

Each person finds their address on **Connect Claude** in the account menu. claude.ai and the Claude desktop app need an address they can reach over the internet, so a desktop install on a home computer works with Claude Code but not with claude.ai.

## Signing in

- **claude.ai and the Claude desktop app** use OAuth 2.1 with PKCE. Claude finds the sign-in through `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`, registers itself, and sends the person to Nexa's **Allow** page. Access tokens last an hour and renew for up to 90 days.
- **Claude Code and other MCP apps** use a personal key made on the Connect Claude page, sent as `Authorization: Bearer nxk_…`. A person can have up to 10 keys.
- Nexa stores only a hash of each key and token. People disconnect a connection or key from the Connect Claude page; owners can disconnect everyone from the admin console.

## What Claude can and can't do

Every tool call runs as the person who connected Claude and goes through the same permission checks as the app, so Claude sees only what that person can open.

| Tool | What it does |
|---|---|
| `list_files`, `search`, `read_file` | Find and read documents, sheets (with calculated values) and decks |
| `create_file` | Make a new document, sheet or deck in the person's Vault |
| `suggest_edit`, `list_suggestions` | Propose changes to an existing file; nothing changes until someone who can edit it accepts |
| `add_comment` | Comment on a file |
| `list_mail`, `read_mail`, `draft_mail` | Read mail and save drafts. Claude never sends mail |
| `list_events` | Read the calendar |
| `list_channels`, `read_channel` | Read the latest messages in chat channels the person is in |
| `list_call_notes`, `read_call_notes`, `save_call_notes` | Read call notes and save them as a notes document |

Claude can't send mail, post in chat, delete anything, change sharing or change settings. Each change it makes is written to the activity log as `claude.<tool>`. Each person can make up to 240 requests a minute.

## Call notes

1. Someone in a call clicks **Notes** (they need the "Take call notes" permission).
2. Everyone in the call, guests included, sees a notice for as long as notes stay on.
3. Each person's own browser turns their speech into text with the Web Speech API and sends finished lines to Nexa. No sound is recorded or stored. Muted people and guests aren't written down.
4. When the call ends, or someone clicks Notes again, the notes close. Chat in the channel during that time is included.
5. Members of the call's channel can read the notes on **Call notes** in the account menu, save them as a plain document, or ask their Claude to write a summary, decisions and action items into a new document.

Limits to tell your team: Chrome, Edge and Safari have speech-to-text, Firefox doesn't. Chrome and Edge send the sound to Google's or Microsoft's speech service. Speech-to-text can mishear names and numbers.

Only the person who turned notes on, or an owner or admin, can delete them. Deleting notes keeps documents already saved from them.

## Admin controls

In the admin console, under **Claude and call notes**, owners can:

- turn Claude connections off for the workspace (connections stop working at once and start again when turned back on),
- turn call notes off (notes in calls going on now stop), and
- disconnect everyone's Claude.

Under **Roles and permissions**, "Connect Claude" and "Take call notes" say which roles may use each. Guests can't use either.

## Nothing to set up on the server

MCP and call notes need no environment variables. They work on the free plan and on the free Render instance.
