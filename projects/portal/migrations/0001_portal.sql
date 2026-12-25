-- Consolidated Day 1 Portal schema: identity, coordination, and three-layer file model.

-- Identity and governance
CREATE TABLE members (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL CHECK(length(trim(name, char(9, 10, 11, 12, 13, 32, 160, 12288))) > 0),
  real TEXT NOT NULL CHECK(length(trim(real, char(9, 10, 11, 12, 13, 32, 160, 12288))) > 0),
  role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),
  summary TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  notify INTEGER NOT NULL DEFAULT 1 CHECK(notify IN (0, 1)),
  invite TEXT,
  avatar TEXT REFERENCES assets(id),
  sync_avatar INTEGER NOT NULL DEFAULT 0 CHECK(sync_avatar IN (0, 1))
);
CREATE TRIGGER retain BEFORE DELETE ON members BEGIN
  SELECT RAISE(ABORT, 'Retain Tombstone');
END;

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  member TEXT NOT NULL REFERENCES members(id),
  expires INTEGER NOT NULL
);
CREATE INDEX session_member ON sessions(member);

CREATE TABLE challenges (
  email TEXT PRIMARY KEY,
  proof TEXT NOT NULL,
  link TEXT NOT NULL,
  invite TEXT NOT NULL,
  expires INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);

CREATE TABLE limits (
  key TEXT PRIMARY KEY,
  until INTEGER NOT NULL,
  challenge TEXT NOT NULL
);

CREATE TABLE groups (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE roster (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  member TEXT NOT NULL REFERENCES members(id),
  rank TEXT NOT NULL CHECK(rank IN ('lead', 'member')),
  PRIMARY KEY (group_id, member)
);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  digest TEXT UNIQUE NOT NULL,
  email TEXT,
  role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
  remaining INTEGER NOT NULL CHECK(remaining >= 0),
  expires INTEGER NOT NULL,
  revoked INTEGER
);

CREATE TABLE defaults (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  invite TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, invite)
);

-- Read-only External Identity (no stored user tokens)
CREATE TABLE identities (
  member TEXT PRIMARY KEY REFERENCES members(id),
  github TEXT UNIQUE NOT NULL,
  login TEXT NOT NULL,
  avatar TEXT NOT NULL DEFAULT ''
);

CREATE TABLE oauth (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  session TEXT,
  expires INTEGER NOT NULL
);

-- Collaboration coordination (Node Sidecars, Assignments, Confirmations, Outbox, Unread)
CREATE TABLE sidecars (
  node TEXT PRIMARY KEY,
  root TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('issues', 'discussions')),
  number INTEGER NOT NULL,
  author TEXT REFERENCES members(id),
  mentions TEXT NOT NULL DEFAULT '[]',
  mentions_seq INTEGER NOT NULL DEFAULT 0,
  assigned_seq INTEGER NOT NULL DEFAULT 0,
  last_actor TEXT REFERENCES members(id),
  last_action TEXT,
  last_action_at INTEGER
);
CREATE INDEX sidecars_root ON sidecars(root);

CREATE TABLE assignments (
  node TEXT NOT NULL REFERENCES sidecars(node) ON DELETE CASCADE,
  member TEXT NOT NULL REFERENCES members(id),
  PRIMARY KEY (node, member)
);
CREATE INDEX assignments_member ON assignments(member);

CREATE TABLE submissions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL REFERENCES members(id),
  request TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created INTEGER NOT NULL,
  attempted INTEGER NOT NULL DEFAULT 0,
  root TEXT,
  node TEXT,
  number INTEGER,
  pending TEXT,
  labeling INTEGER NOT NULL DEFAULT 0,
  applied INTEGER NOT NULL DEFAULT 0,
  UNIQUE (actor, request)
);
CREATE INDEX pending_submissions ON submissions(attempted, sequence) WHERE pending IS NOT NULL;
CREATE INDEX submission_repair ON submissions(root) WHERE applied = 0;

CREATE TABLE outbox (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  attempted INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL
);
CREATE INDEX pending_outbox ON outbox(attempted, sequence);

CREATE TABLE cache (
  key TEXT PRIMARY KEY,
  expires INTEGER NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  received INTEGER NOT NULL
);

CREATE TABLE unread (
  member TEXT NOT NULL REFERENCES members(id),
  root TEXT NOT NULL,
  PRIMARY KEY (member, root)
);

-- Three-layer file model: Assets (immutable logical files) + Library (Folders & Library Entries)
CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  uploader TEXT NOT NULL REFERENCES members(id),
  name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size > 0),
  mime TEXT NOT NULL,
  drive TEXT UNIQUE,
  uri TEXT,
  offset INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK(
    status IN ('uploading', 'finalizing', 'active', 'purging', 'purged')
  ),
  created INTEGER NOT NULL,
  claimed INTEGER,
  attempted INTEGER NOT NULL DEFAULT 0,
  ticket TEXT
);
CREATE INDEX assets_status ON assets(status, claimed);

CREATE TABLE folders (
  id TEXT PRIMARY KEY,
  parent TEXT REFERENCES folders(id),
  name TEXT NOT NULL,
  owner_group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  creator TEXT REFERENCES members(id),
  request TEXT,
  fingerprint TEXT,
  created INTEGER NOT NULL,
  UNIQUE (creator, request)
);
INSERT INTO folders(id, parent, name, created) VALUES('root', NULL, 'Library', 0);

CREATE TABLE library_entries (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES folders(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  name TEXT NOT NULL,
  creator TEXT NOT NULL REFERENCES members(id),
  created INTEGER NOT NULL,
  trashed_at INTEGER
);
CREATE INDEX library_entries_folder ON library_entries(folder_id, trashed_at);
CREATE INDEX library_entries_asset ON library_entries(asset_id);

-- Lifecycle triggers
CREATE TRIGGER consume_challenge AFTER INSERT ON members BEGIN
  DELETE FROM challenges WHERE email = NEW.email;
END;

CREATE TRIGGER activate AFTER INSERT ON members WHEN NEW.invite IS NOT NULL BEGIN
  UPDATE invites SET remaining = remaining - 1 WHERE id = NEW.invite;
  INSERT INTO roster SELECT group_id, NEW.id, 'member' FROM defaults WHERE invite = NEW.invite;
END;

CREATE TRIGGER disable AFTER UPDATE OF status ON members WHEN NEW.status = 'disabled' BEGIN
  DELETE FROM challenges WHERE email = NEW.email;
  DELETE FROM sessions WHERE member = NEW.id;
  DELETE FROM roster WHERE member = NEW.id;
  DELETE FROM unread WHERE member = NEW.id;
END;
