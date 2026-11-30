# AI assistants in Nexa (MCP) and call notes

Nexa runs an MCP server inside every workspace. People connect their own AI assistant to it: Claude, ChatGPT, or any other app that takes a remote MCP server. Nexa needs no AI key and adds no AI charges for this. (The built-in Claude buttons on the Pro plan are separate: they use the workspace's `ANTHROPIC_API_KEY`, part of the paid add-on.)

## Addresses

| Where Nexa runs | MCP address |
|---|---|
| Online version (one server, many workspaces) | `https://<host>/w/<workspace>/mcp` |
| Your own server or the desktop app | `https://<host>/mcp` (or `http://localhost:4580/mcp` on your own computer) |

Each person finds their address on **Connect an AI assistant** in the account menu. claude.ai, the Claude desktop app and ChatGPT need an address they can reach over the internet, so a desktop install on a home computer works with Claude Code but not with claude.ai or ChatGPT.

## Signing in

- **claude.ai, the Claude desktop app and ChatGPT** use OAuth 2.1 with PKCE. The assistant finds the sign-in through `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`, registers itself (dynamic client registration), and sends the person to Nexa's **Allow** page. Access tokens last an hour and renew for up to 90 days.
- Nexa checks the `resource` the assistant asks for (RFC 8707) and refuses a token for any other server with `invalid_target`. It puts `iss` on every answer from the Allow page (RFC 9207), so ChatGPT can use its stable redirect address, `https://chatgpt.com/connector_platform_oauth_redirect`.
- In ChatGPT, turn on Developer mode under Settings, Apps & Connectors, Advanced settings, then choose Create, paste the address and pick OAuth. On Business, Enterprise or Edu, a workspace admin may need to allow custom connectors first.
- **Claude Code and other MCP apps** use a personal key made on the Connect an AI assistant page, sent as `Authorization: Bearer nxk_…`. A person can have up to 10 keys.
- Nexa stores only a hash of each key and token. People disconnect a connection or key from the Connect an AI assistant page; owners can disconnect everyone from the admin console.

## What an assistant can and can't do

Every tool call runs as the person who connected the assistant and goes through the same permission checks as the app, so it sees only what that person can open. Comments and suggestions say which assistant made them (Claude, ChatGPT, or AI assistant for others).

| Tool | What it does |
|---|---|
| `list_files`, `search`, `read_file` | Find and read documents, sheets (with calculated values) and decks |
| `fetch` | Read a search result by id, for ChatGPT deep research. `search` also returns its results as data (`structuredContent`) with a link to each |
| `create_file` | Make a new document, sheet or deck in the person's Vault |
| `suggest_edit`, `list_suggestions` | Propose changes to an existing file; nothing changes until someone who can edit it accepts |
| `add_comment` | Comment on a file |
| `list_mail`, `read_mail`, `draft_mail` | Read mail and save drafts. the assistant never sends mail |
| `list_events` | Read the calendar |
| `list_channels`, `read_channel` | Read the latest messages in chat channels the person is in |
| `list_call_notes`, `read_call_notes`, `save_call_notes` | Read call notes and save them as a notes document |
| `list_people` | List the people in the workspace, with their ids |
| `propose_invite`, `propose_person_change`, `list_my_proposals` | Propose inviting someone, or changing a person's role, turning an account off or on, or fixing a name or job title. Nothing changes until an owner or admin approves it in Nexa |

No assistant can send mail, post in chat, delete anything, change sharing or change settings, and it can only propose changes to people (see Approve-first admin). Each change an assistant makes is written to the activity log as `claude.<tool>`. Each person can make up to 240 requests a minute.

## Call notes

1. Someone in a call clicks **Notes** (they need the "Take call notes" permission).
2. Everyone in the call, guests included, sees a notice for as long as notes stay on.
3. Each person's own browser turns their speech into text with the Web Speech API and sends finished lines to Nexa. No sound is recorded or stored. Muted people and guests aren't written down.
4. When the call ends, or someone clicks Notes again, the notes close. Chat in the channel during that time is included.
5. Members of the call's channel can read the notes on **Call notes** in the account menu, save them as a plain document, or ask their AI assistant to write a summary, decisions and action items into a new document.

Limits to tell your team: Chrome, Edge and Safari have speech-to-text, Firefox doesn't. Chrome and Edge send the sound to Google's or Microsoft's speech service. Speech-to-text can mishear names and numbers.

Only the person who turned notes on, or an owner or admin, can delete them. Deleting notes keeps documents already saved from them.

## AI agent accounts

Each AI assistant a person connects works as its own agent account, named for the app and the person, like
"ChatGPT for Nick" (a key keeps the name it was given, like "Claude Code for Nick").

- **People page:** agents are listed under **AI agents**, marked as agents, with the person who connected them.
- **Its work is its own:** files, mail drafts and call notes it makes, and its comments and suggestions, are marked
  with the agent, and the activity log shows it as "ChatGPT for Nick (agent of Nick Lorizio)".
- **Access:** an agent sees and does only what its person can, minus what agents can't do at all (send mail, post in
  chat, delete, change sharing). When its person is turned off it stops, and when they are removed it is removed.
- **Pause and remove:** its person or an admin can pause, turn back on or remove it. An agent an admin paused stays
  paused until an admin turns it back on, and connecting the same app again doesn't get around that.
- **Photo:** its person or an admin can give it a photo; otherwise it shows the agent mark.
- **Billing:** on per-seat Pro, each agent that is on is a seat. Paused agents are free.

Connections made before agent accounts become agents the first time the new version starts: one per app per person,
and one per key.

## Approve-first admin

AI agents can help with admin work without being able to do it. An agent proposes a change to people, and an owner or
admin approves or rejects it under **Waiting for approval** on the People page.

- **What an agent can propose:** an invite, a role change, turning an account off or back on, or a new name or job
  title. Only what the person it works for could do themselves: a member's agent can't propose role changes, and only
  an owner's agent can propose making someone an admin. This is checked when it proposes and again on approval.
- **Approving:** the change is made as the person who approves, through the same checks as doing it by hand, and is
  written to the activity log with the agent that proposed it. Approving an invite shows the invite link to send. When
  it adds a Pro seat, Nexa asks to confirm the new seat count and total first.
- **No agent can approve:** the agent tools have no way to, and the approval routes refuse requests made by an agent,
  even an owner's.
- **Rejecting** can carry a note, which the agent sees with `list_my_proposals`. Proposals expire after 7 days. A
  paused or removed agent's proposals can't be approved.

### Red flags

Nexa also looks for red flags when an admin opens the People page (at most every 10 minutes) or clicks **Check now**,
and proposes a fix for each in the same queue. It never applies a fix on its own.

| Red flag | Proposed fix |
|---|---|
| A person with no sign-in, activity log entry or chat message in 30 days (owners are never flagged) | Turn the account off, which frees its seat |
| An agent not used in 30 days | Pause it, which frees its seat |
| An agent whose person is turned off | Remove it |
| More owners and admins than 3 | Make the admin who signed in least recently a member |
| An agent making 100 or more changes in an hour, over five times its usual rate | Pause it |
| An agent opening 25 or more files in a day that it never touched before, once it has a week of history | Pause it |
| An invite not accepted after 5 days (invite links expire after 7) | Cancel it |

Admins change every number, or turn the checks off, under **Red flags**. A rejected fix isn't proposed again for 30 days.

## Admin controls

In the admin console, under **AI assistants and call notes**, owners can:

- turn AI assistant connections off for the workspace (connections stop working at once and start again when turned back on),
- turn call notes off (notes in calls going on now stop), and
- disconnect everyone's AI assistants.

Under **Roles and permissions**, "Connect an AI assistant" and "Take call notes" say which roles may use each. Guests can't use either.

## Nothing to set up on the server

MCP and call notes need no environment variables. They work on the free plan and on the free Render instance.
