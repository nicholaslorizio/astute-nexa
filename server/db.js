'use strict';
// SQLite storage using Node's built-in driver (no native build step).
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

// busy_timeout: wait up to 5 seconds for the backup to GitHub (which reads the same file) instead of failing the request.
// synchronous NORMAL is safe with WAL and saves a disk flush on every write; temp_store keeps sorts in memory.
const SCHEMA = `
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','member','guest')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  title TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  last_login INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT
);
CREATE TABLE IF NOT EXISTS invites (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('doc','sheet','deck','folder','upload')),
  title TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  parent_id TEXT REFERENCES files(id) ON DELETE CASCADE,
  content TEXT,
  blob BLOB,
  mime TEXT,
  size INTEGER DEFAULT 0,
  workspace_perm TEXT NOT NULL DEFAULT 'none' CHECK (workspace_perm IN ('none','view','edit')),
  version INTEGER NOT NULL DEFAULT 1,
  starred INTEGER NOT NULL DEFAULT 0,
  trashed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS files_owner ON files(owner_id);
CREATE INDEX IF NOT EXISTS files_parent ON files(parent_id);
CREATE TABLE IF NOT EXISTS file_shares (
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  perm TEXT NOT NULL CHECK (perm IN ('view','edit')),
  PRIMARY KEY (file_id, user_id)
);
CREATE TABLE IF NOT EXISTS file_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT,
  content TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS versions_file ON file_versions(file_id, version);
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  topic TEXT DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('public','private','dm')),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  last_read INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, user_id)
);
-- links that let someone without an account join one channel's call (only a hash of the link is kept)
CREATE TABLE IF NOT EXISTS call_links (
  token_hash TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
  parent_id TEXT,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel_id, created_at);
CREATE TABLE IF NOT EXISTS reactions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
-- one-time links an admin makes so someone can set a new password (only a hash of the link is kept)
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS mail_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  from_user TEXT REFERENCES users(id) ON DELETE SET NULL,
  from_addr TEXT NOT NULL,
  from_name TEXT,
  subject TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  to_list TEXT NOT NULL DEFAULT '[]',
  cc_list TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  external_status TEXT
);
CREATE INDEX IF NOT EXISTS mail_thread ON mail_messages(thread_id, created_at);
CREATE TABLE IF NOT EXISTS mail_boxes (
  message_id TEXT NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder TEXT NOT NULL CHECK (folder IN ('inbox','sent','drafts','archive','trash')),
  is_read INTEGER NOT NULL DEFAULT 0,
  starred INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS mail_box_user ON mail_boxes(user_id, folder);
CREATE TABLE IF NOT EXISTS mail_attachments (
  message_id TEXT NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, file_id)
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  location TEXT DEFAULT '',
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  recurrence TEXT NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none','daily','weekdays','weekly','monthly')),
  repeat_until INTEGER,
  tz TEXT,
  color TEXT,
  huddle INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_time ON events(start_at);
CREATE TABLE IF NOT EXISTS event_attendees (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  addr TEXT NOT NULL COLLATE NOCASE,
  response TEXT NOT NULL DEFAULT 'pending' CHECK (response IN ('pending','accepted','declined','tentative')),
  PRIMARY KEY (event_id, addr)
);
-- a person's profile photo, shrunk to 256px by the browser; v changes with each new photo so browsers fetch it again
CREATE TABLE IF NOT EXISTS user_photos (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data BLOB NOT NULL,
  v INTEGER NOT NULL
);
-- AI agent accounts: each AI assistant a person connects (ChatGPT, Claude, an app with a key) works as its own
-- account, linked to that person. It never sees more than the person can, and stops when they are turned off or removed.
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('key','oauth')),
  app TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  paused_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  photo BLOB,
  photo_v INTEGER,
  created_at INTEGER NOT NULL,
  last_used INTEGER
);
CREATE INDEX IF NOT EXISTS agents_user ON agents(user_id);
`;

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // Columns added after the first release. Older workspace files get them here.
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols('events').includes('tz')) db.exec('ALTER TABLE events ADD COLUMN tz TEXT');
  // 1 once Google or Apple has confirmed the person owns the account's email
  if (!cols('users').includes('email_checked')) db.exec('ALTER TABLE users ADD COLUMN email_checked INTEGER NOT NULL DEFAULT 0');
  // Pro: a named version is never pruned
  if (!cols('file_versions').includes('label')) db.exec('ALTER TABLE file_versions ADD COLUMN label TEXT');
  // mail through a relay: each person's outside address, and the Message-ID that replies point back to
  // each person's spirit animal (shared/stickers.js): their animal's mood faces come first in the emoji picker
  if (!cols('users').includes('animal')) db.exec("ALTER TABLE users ADD COLUMN animal TEXT NOT NULL DEFAULT ''");
  if (!cols('users').includes('mail_alias')) db.exec('ALTER TABLE users ADD COLUMN mail_alias TEXT');
  if (!cols('mail_messages').includes('msg_id')) db.exec('ALTER TABLE mail_messages ADD COLUMN msg_id TEXT; CREATE INDEX IF NOT EXISTS mail_messages_msgid ON mail_messages(msg_id)');
  // Cadence invites to outside guests: a number that goes up with each change (the iCalendar SEQUENCE),
  // and the Huddle room and guest link an event with a video call uses
  if (!cols('events').includes('seq')) db.exec('ALTER TABLE events ADD COLUMN seq INTEGER NOT NULL DEFAULT 0');
  if (!cols('events').includes('call_channel')) db.exec('ALTER TABLE events ADD COLUMN call_channel TEXT');
  if (!cols('events').includes('call_token')) db.exec('ALTER TABLE events ADD COLUMN call_token TEXT');
  // a call link for a calendar event keeps working for every meeting until the event is over
  if (!cols('call_links').includes('reusable')) db.exec('ALTER TABLE call_links ADD COLUMN reusable INTEGER NOT NULL DEFAULT 0');
  // why an AI agent was paused, when an add-on's guard paused it (see server/addon.js), so only an owner or admin turns it back on
  if (cols('agents').length && !cols('agents').includes('paused_reason')) db.exec('ALTER TABLE agents ADD COLUMN paused_reason TEXT');
  // Mail and calendars brought in from another service (a connected account, or an imported mailbox)
  if (!cols('mail_boxes').includes('label')) db.exec('ALTER TABLE mail_boxes ADD COLUMN label TEXT');
  if (!cols('mail_messages').includes('ext_thread')) db.exec('ALTER TABLE mail_messages ADD COLUMN ext_thread TEXT');
  // a draft's Cadence invite for a Huddle call (Share in a call), kept until the mail is sent
  if (!cols('mail_messages').includes('invite_json')) db.exec('ALTER TABLE mail_messages ADD COLUMN invite_json TEXT');
  if (!cols('events').includes('ext_source')) db.exec('ALTER TABLE events ADD COLUMN ext_source TEXT');
  if (!cols('events').includes('ext_readonly')) db.exec('ALTER TABLE events ADD COLUMN ext_readonly INTEGER NOT NULL DEFAULT 0');
  if (!cols('events').includes('ext_response')) db.exec('ALTER TABLE events ADD COLUMN ext_response TEXT');
  if (!cols('events').includes('ext_organizer')) db.exec('ALTER TABLE events ADD COLUMN ext_organizer TEXT');
  // Crews: groups of people in the workspace (server/crews.js); each one's Huddle room is a channel that names it
  if (!cols('channels').includes('crew_id')) db.exec('ALTER TABLE channels ADD COLUMN crew_id TEXT');
  // the status a person picked for themselves: '' (automatic), 'busy', 'away' or 'offline' (appear offline)
  db.exec(`CREATE TABLE IF NOT EXISTS crews (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT 'blue',
  channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  link_token TEXT,
  link_enabled INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS crew_members (
  crew_id TEXT NOT NULL REFERENCES crews(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (crew_id, user_id)
);
CREATE INDEX IF NOT EXISTS crew_members_user ON crew_members(user_id);`);
if (!cols('users').includes('presence')) db.exec("ALTER TABLE users ADD COLUMN presence TEXT NOT NULL DEFAULT ''");
  // News and offers from Astute Nexa (server/marketing.js): 1 when the person said no to them, when they last chose,
  // and the private token in the unsubscribe link of each such email. Account and service mail ignores this.
  if (!cols('users').includes('marketing_opt_out')) db.exec('ALTER TABLE users ADD COLUMN marketing_opt_out INTEGER NOT NULL DEFAULT 0');
  if (!cols('users').includes('marketing_changed_at')) db.exec('ALTER TABLE users ADD COLUMN marketing_changed_at INTEGER');
  if (!cols('users').includes('marketing_token')) db.exec('ALTER TABLE users ADD COLUMN marketing_token TEXT; CREATE UNIQUE INDEX IF NOT EXISTS users_marketing_token ON users(marketing_token)');
  const tx = (fn) => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  return { db, tx, one, all, run };
}

module.exports = { openDb };
