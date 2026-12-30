CREATE TABLE installation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL,
  installation TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1)),
  epoch INTEGER NOT NULL DEFAULT 1,
  incident TEXT
);

CREATE TABLE members (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  real_name TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  contacts TEXT NOT NULL DEFAULT '',
  avatar_handle_id TEXT,
  org_admin INTEGER NOT NULL DEFAULT 0 CHECK (org_admin IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  activation_at INTEGER NOT NULL,
  profile_version INTEGER NOT NULL DEFAULT 1,
  auth_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  read_updated_at INTEGER NOT NULL DEFAULT 0,
  name_keys TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(name_keys))
);

CREATE INDEX members_active ON members(active, org_admin);
CREATE INDEX members_updated ON members(updated_at);

CREATE TABLE spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_commons INTEGER NOT NULL DEFAULT 0 CHECK (is_commons IN (0, 1)),
  is_private INTEGER NOT NULL DEFAULT 0 CHECK (is_private IN (0, 1)),
  archived_at INTEGER,
  orphaned_at INTEGER,
  quiet_through INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  state_version INTEGER NOT NULL DEFAULT 1,
  content_version INTEGER NOT NULL DEFAULT 1,
  drive_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX spaces_open_name ON spaces(name)
WHERE archived_at IS NULL AND is_private = 0;
CREATE INDEX spaces_orphaned ON spaces(orphaned_at)
WHERE orphaned_at IS NOT NULL;

CREATE TABLE space_members (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, member_id)
);

CREATE INDEX space_members_member ON space_members(member_id, space_id);

CREATE TABLE space_managers (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  PRIMARY KEY (space_id, member_id)
);

CREATE INDEX space_managers_member ON space_managers(member_id, space_id);

CREATE TABLE space_follows (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  followed_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, member_id)
);

CREATE INDEX space_follows_member ON space_follows(member_id, space_id);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  activity_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  pinned_at INTEGER,
  trashed INTEGER NOT NULL DEFAULT 0 CHECK (trashed IN (0, 1)),
  quiet_through INTEGER NOT NULL DEFAULT 0,
  reactions_through INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX posts_by_space_activity ON posts(space_id, trashed, activity_at);
CREATE INDEX posts_by_space_pinned ON posts(space_id, trashed, pinned_at, published_at);

CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  author_id TEXT NOT NULL REFERENCES members(id),
  reply_to_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  blocks TEXT NOT NULL CHECK (json_valid(blocks)),
  summary TEXT NOT NULL DEFAULT '',
  lead TEXT CHECK (lead IS NULL OR json_valid(lead)),
  meta TEXT CHECK (meta IS NULL OR json_valid(meta)),
  created_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  edited_at INTEGER,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  trashed INTEGER NOT NULL DEFAULT 0 CHECK (trashed IN (0, 1)),
  quiet_through INTEGER NOT NULL DEFAULT 0,
  UNIQUE (post_id, seq)
);

CREATE INDEX entries_by_post_pub ON entries(post_id, trashed, published_at);
CREATE INDEX entries_by_space_seq ON entries(space_id, trashed, seq);
CREATE INDEX entries_by_author_open ON entries(author_id, published_at)
WHERE seq = 1 AND trashed = 0;
CREATE INDEX entries_by_post_updated ON entries(post_id, updated_at, seq);

CREATE TABLE entry_anchors (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  reply_to_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (post_id, seq)
);

CREATE INDEX entry_anchors_post_updated ON entry_anchors(post_id, created_at, seq);

CREATE TABLE entry_editions (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  author_id TEXT NOT NULL REFERENCES members(id),
  reply_to_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  blocks TEXT NOT NULL CHECK (json_valid(blocks)),
  summary TEXT NOT NULL DEFAULT '',
  lead TEXT CHECK (lead IS NULL OR json_valid(lead)),
  meta TEXT CHECK (meta IS NULL OR json_valid(meta)),
  created_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  edited_at INTEGER,
  version INTEGER NOT NULL,
  archived_at INTEGER NOT NULL
);

CREATE INDEX entry_editions_entry ON entry_editions(entry_id, version);

CREATE TABLE reactions (
  entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  PRIMARY KEY (entry_id, member_id, symbol)
);

CREATE INDEX reactions_by_post ON reactions(post_id);

CREATE TABLE read_states (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  through_at INTEGER NOT NULL,
  PRIMARY KEY (member_id, post_id)
);

CREATE INDEX read_states_post ON read_states(post_id);

CREATE TABLE alerts (
  recipient_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  mark INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (recipient_id, entry_id)
);

CREATE INDEX alerts_recipient ON alerts(recipient_id, mark);
CREATE INDEX alerts_entry ON alerts(entry_id);

CREATE TABLE notices (
  id TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
  target_id TEXT,
  reason TEXT,
  mark INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX notices_recipient ON notices(recipient_id, mark);
CREATE INDEX notices_target ON notices(target_id) WHERE target_id IS NOT NULL;

CREATE TABLE physical_objects (
  id TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('uploading', 'live', 'deleting')),
  claim INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX physical_gc ON physical_objects(state, expires_at);

CREATE TABLE handles (
  id TEXT PRIMARY KEY,
  physical_id TEXT NOT NULL REFERENCES physical_objects(id),
  bytes INTEGER NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('avatar', 'file', 'attachment', 'draft')),
  owner_id TEXT NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  post_id TEXT,
  expires_at INTEGER
);

CREATE INDEX handles_physical ON handles(physical_id);
CREATE INDEX handles_owner ON handles(owner_id);
CREATE INDEX handles_post ON handles(post_id, kind) WHERE post_id IS NOT NULL;
CREATE INDEX handles_space_kind ON handles(space_id, kind);
CREATE INDEX handles_draft_expires ON handles(expires_at) WHERE kind = 'draft';

CREATE TABLE drive_items (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES drive_items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('folder', 'file')),
  name TEXT NOT NULL,
  handle_id TEXT REFERENCES handles(id) ON DELETE SET NULL,
  bytes INTEGER,
  mime TEXT,
  creator_id TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL,
  removed_root_id TEXT,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX drive_items_unique_name
ON drive_items(space_id, coalesce(parent_id, ''), name)
WHERE removed_root_id IS NULL;
CREATE INDEX drive_items_list
ON drive_items(space_id, coalesce(parent_id, ''), kind, name, id)
WHERE removed_root_id IS NULL;
CREATE INDEX drive_items_parent ON drive_items(parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX drive_items_removed ON drive_items(removed_root_id) WHERE removed_root_id IS NOT NULL;

CREATE TABLE trash_posts (
  id TEXT PRIMARY KEY,
  removal_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('post', 'entry')),
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES members(id),
  steward INTEGER NOT NULL DEFAULT 0 CHECK (steward IN (0, 1)),
  trashed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX trash_posts_space ON trash_posts(space_id, expires_at, trashed_at);
CREATE INDEX trash_posts_expires ON trash_posts(expires_at);
CREATE INDEX trash_posts_post ON trash_posts(post_id, steward, expires_at);

CREATE TABLE trash_items (
  id TEXT PRIMARY KEY REFERENCES drive_items(id) ON DELETE CASCADE,
  removal_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'folder')),
  parent_id TEXT,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES members(id),
  steward INTEGER NOT NULL DEFAULT 0 CHECK (steward IN (0, 1)),
  trashed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX trash_items_space ON trash_items(space_id, expires_at, trashed_at);
CREATE INDEX trash_items_expires ON trash_items(expires_at);

CREATE TABLE audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
  at INTEGER NOT NULL
);

CREATE INDEX audit_log_space ON audit_log(space_id) WHERE space_id IS NOT NULL;

CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
  post_id TEXT,
  entry_id TEXT,
  seq INTEGER,
  fingerprint TEXT,
  redacted INTEGER NOT NULL DEFAULT 0 CHECK (redacted IN (0, 1))
);

CREATE INDEX submissions_entry ON submissions(entry_id) WHERE entry_id IS NOT NULL;

CREATE TABLE copies (
  id TEXT PRIMARY KEY,
  space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
  file_id TEXT,
  redacted INTEGER NOT NULL DEFAULT 0 CHECK (redacted IN (0, 1))
);

CREATE INDEX copies_file ON copies(file_id) WHERE file_id IS NOT NULL;

CREATE TABLE redacted_uploads (
  upload_id TEXT PRIMARY KEY
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE INDEX sessions_member ON sessions(member_id);
CREATE INDEX sessions_expires ON sessions(expires_at);

CREATE TABLE media_grants (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE INDEX media_grants_expires ON media_grants(expires_at);

CREATE TABLE media_sessions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE INDEX media_sessions_expires ON media_sessions(expires_at);

CREATE TABLE invitations (
  id TEXT PRIMARY KEY,
  audit_id TEXT NOT NULL,
  issuer_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  email TEXT,
  uses INTEGER NOT NULL,
  hours INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  redeemed TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(redeemed)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  due_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (issuer_id, operation_id)
);

CREATE INDEX invitations_due ON invitations(due_at) WHERE due_at IS NOT NULL;
CREATE INDEX invitations_created ON invitations(created_at);
CREATE INDEX invitations_issuer ON invitations(issuer_id);

CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  email TEXT,
  for_member_id TEXT,
  operator_id TEXT,
  purpose TEXT,
  issuer_id TEXT,
  invitation_id TEXT,
  nonce TEXT NOT NULL,
  code_hash TEXT,
  sent_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  due_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX challenges_due ON challenges(due_at) WHERE due_at IS NOT NULL;
CREATE INDEX challenges_expires ON challenges(expires_at);
CREATE INDEX challenges_issuer ON challenges(issuer_id) WHERE issuer_id IS NOT NULL;
CREATE INDEX challenges_member ON challenges(for_member_id) WHERE for_member_id IS NOT NULL;

CREATE TABLE identity_proofs (
  id TEXT PRIMARY KEY,
  invitation_id TEXT,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX identity_proofs_email ON identity_proofs(email);
CREATE INDEX identity_proofs_expires ON identity_proofs(expires_at);

CREATE TABLE upload_transfers (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  parent_id TEXT,
  post_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('avatar', 'file', 'attachment')),
  name TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  physical_id TEXT NOT NULL REFERENCES physical_objects(id),
  uri TEXT,
  offset INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  file_id TEXT,
  handle_id TEXT
);

CREATE INDEX upload_transfers_pending
ON upload_transfers(space_id, member_id, kind)
WHERE handle_id IS NULL;
CREATE INDEX upload_transfers_physical ON upload_transfers(physical_id);
CREATE INDEX upload_transfers_handle ON upload_transfers(handle_id) WHERE handle_id IS NOT NULL;

INSERT INTO installation(id, schema_version, closed, epoch) VALUES (1, 2, 0, 1);
