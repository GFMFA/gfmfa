CREATE TABLE revisions (
  seq INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  operation TEXT UNIQUE
);

INSERT INTO revisions(seq, at) VALUES (0, 0);

CREATE TABLE records (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  since INTEGER NOT NULL REFERENCES revisions(seq),
  until INTEGER REFERENCES revisions(seq),
  data TEXT NOT NULL CHECK(json_valid(data)),
  space TEXT GENERATED ALWAYS AS (json_extract(data,'$.space')) VIRTUAL,
  post TEXT GENERATED ALWAYS AS (json_extract(data,'$.post')) VIRTUAL,
  seq_num INTEGER GENERATED ALWAYS AS (json_extract(data,'$.seq')) VIRTUAL,
  published INTEGER GENERATED ALWAYS AS (json_extract(data,'$.published')) VIRTUAL,
  trashed INTEGER GENERATED ALWAYS AS (coalesce(json_extract(data,'$.trashed'),0)) VIRTUAL,
  pinned INTEGER GENERATED ALWAYS AS (json_extract(data,'$.pinned')) VIRTUAL,
  author TEXT GENERATED ALWAYS AS (json_extract(data,'$.author')) VIRTUAL,
  entry_ref TEXT GENERATED ALWAYS AS (json_extract(data,'$.entry')) VIRTUAL,
  recipient TEXT GENERATED ALWAYS AS (json_extract(data,'$.recipient')) VIRTUAL,
  parent TEXT GENERATED ALWAYS AS (json_extract(data,'$.parent')) VIRTUAL,
  removed TEXT GENERATED ALWAYS AS (json_extract(data,'$.removed')) VIRTUAL,
  owner TEXT GENERATED ALWAYS AS (json_extract(data,'$.owner')) VIRTUAL,
  physical TEXT GENERATED ALWAYS AS (json_extract(data,'$.physical')) VIRTUAL,
  email TEXT GENERATED ALWAYS AS (json_extract(data,'$.email')) VIRTUAL,
  expires INTEGER GENERATED ALWAYS AS (json_extract(data,'$.expires')) VIRTUAL,
  active INTEGER GENERATED ALWAYS AS (json_extract(data,'$.active')) VIRTUAL,
  member_ref TEXT GENERATED ALWAYS AS (json_extract(data,'$.member')) VIRTUAL,
  source_ref TEXT GENERATED ALWAYS AS (json_extract(data,'$.source')) VIRTUAL,
  due INTEGER GENERATED ALWAYS AS (json_extract(data,'$.due')) VIRTUAL,
  sub_kind TEXT GENERATED ALWAYS AS (json_extract(data,'$.kind')) VIRTUAL,
  item_name TEXT GENERATED ALWAYS AS (json_extract(data,'$.name')) VIRTUAL,
  target_ref TEXT GENERATED ALWAYS AS (json_extract(data,'$.target')) VIRTUAL,
  activity INTEGER GENERATED ALWAYS AS (json_extract(data,'$.activity')) VIRTUAL,
  archived INTEGER GENERATED ALWAYS AS (json_extract(data,'$.archived')) VIRTUAL,
  is_private INTEGER GENERATED ALWAYS AS (json_extract(data,'$.private')) VIRTUAL,
  quiet_through INTEGER GENERATED ALWAYS AS (coalesce(json_extract(data,'$.quietThrough'),0)) VIRTUAL,
  through_rev INTEGER GENERATED ALWAYS AS (coalesce(json_extract(data,'$.through'),0)) VIRTUAL,
  created_at INTEGER GENERATED ALWAYS AS (json_extract(data,'$.created')) VIRTUAL,
  title TEXT GENERATED ALWAYS AS (json_extract(data,'$.title')) VIRTUAL,
  reply_to TEXT GENERATED ALWAYS AS (json_extract(data,'$.replyTo')) VIRTUAL,
  org_admin INTEGER GENERATED ALWAYS AS (json_extract(data,'$.orgAdmin')) VIRTUAL,
  steward_flag INTEGER GENERATED ALWAYS AS (json_extract(data,'$.steward')) VIRTUAL,
  activation_rev INTEGER GENERATED ALWAYS AS (CAST(json_extract(data,'$.activation') AS INTEGER)) VIRTUAL,
  handle_ref TEXT GENERATED ALWAYS AS (json_extract(data,'$.handle')) VIRTUAL,
  PRIMARY KEY (kind, id, since)
);

CREATE UNIQUE INDEX current_id ON records(kind, id) WHERE until IS NULL;
CREATE INDEX historical_versions ON records(until) WHERE until IS NOT NULL;
CREATE INDEX access_expiration ON records(kind, expires)
WHERE until IS NULL AND kind IN ('session','proof','challenge','grant','media','trash','recycled');
CREATE UNIQUE INDEX member_email ON records(email) WHERE kind='member' AND until IS NULL;
CREATE INDEX member_active ON records(kind, active) WHERE until IS NULL;
CREATE VIEW current AS SELECT * FROM records WHERE until IS NULL;
CREATE UNIQUE INDEX entry_number ON records(post, seq_num)
WHERE kind='entry' AND until IS NULL;
CREATE INDEX posts_by_space ON records(kind, space, trashed, pinned, published) WHERE until IS NULL;
CREATE INDEX posts_by_space_activity ON records(kind, space, trashed, activity) WHERE until IS NULL;
CREATE INDEX entries_by_post ON records(kind, post, seq_num) WHERE until IS NULL;
CREATE INDEX entries_by_post_pub ON records(kind, post, trashed, published) WHERE until IS NULL;
CREATE INDEX entries_by_space_seq ON records(kind, space, trashed, seq_num) WHERE until IS NULL;
CREATE INDEX attention_recipient ON records(kind, recipient, since) WHERE until IS NULL;
CREATE INDEX reactions_by_post ON records(kind, post) WHERE until IS NULL;
CREATE INDEX reactions_by_entry ON records(kind, entry_ref) WHERE until IS NULL;
CREATE INDEX read_member ON records(kind, member_ref) WHERE until IS NULL;
CREATE INDEX author_posts ON records(author, published)
WHERE kind='entry' AND until IS NULL AND seq_num=1;
CREATE UNIQUE INDEX child_name ON records(space, coalesce(parent,''), item_name)
WHERE kind='item' AND until IS NULL AND removed IS NULL;
CREATE INDEX items_by_space_parent ON records(kind, space, coalesce(parent,''), sub_kind, item_name)
WHERE until IS NULL AND removed IS NULL;
CREATE INDEX current_parent ON records(kind, parent) WHERE until IS NULL;
CREATE INDEX binary_owner ON records(kind, owner);
CREATE INDEX binary_bytes ON records(kind, physical) WHERE until IS NULL;
CREATE INDEX binary_space ON records(kind, space, sub_kind) WHERE until IS NULL;
CREATE INDEX editions_source ON records(kind, source_ref, since) WHERE until IS NULL;
CREATE INDEX due_outbox ON records(kind, due) WHERE until IS NULL AND due IS NOT NULL;
CREATE INDEX transfers_space_member ON records(kind, space, member_ref) WHERE until IS NULL;
CREATE INDEX sessions_member ON records(kind, member_ref) WHERE until IS NULL;

CREATE TABLE gate (
 id INTEGER PRIMARY KEY CHECK(id=1),
 closed INTEGER NOT NULL CHECK(closed IN (0,1)),
 epoch INTEGER NOT NULL,
 incident TEXT,
 restoreUntil INTEGER,
 witness TEXT,
 reconciled TEXT,
 installation TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
 proof TEXT
);
INSERT INTO gate(id,closed,epoch) VALUES(1,0,1);
CREATE TABLE snapshots (
 id TEXT PRIMARY KEY,
 at INTEGER NOT NULL,
 cutoff INTEGER NOT NULL,
 expiry INTEGER,
 hash TEXT,
 state TEXT NOT NULL CHECK(state IN ('building','ready','prior','retired'))
);
CREATE TABLE pins (
 physical TEXT NOT NULL,
 snapshot TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
 PRIMARY KEY (physical,snapshot)
);
CREATE INDEX pins_snapshot ON pins(snapshot);
CREATE TABLE operations (
 id TEXT PRIMARY KEY,
 epoch INTEGER NOT NULL,
 mode TEXT NOT NULL,
 issued INTEGER NOT NULL,
 input TEXT,
 state TEXT NOT NULL DEFAULT 'queued',
 output TEXT
);
CREATE INDEX operation_state ON operations(state,issued);
