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
  PRIMARY KEY (kind, id, since)
);

CREATE UNIQUE INDEX current_id ON records(kind, id) WHERE until IS NULL;
CREATE INDEX historical_versions ON records(until) WHERE until IS NOT NULL;
CREATE INDEX access_expiration ON records(kind,json_extract(data,'$.expires'))
WHERE until IS NULL AND kind IN ('session','proof','challenge','grant','media');
CREATE UNIQUE INDEX member_email ON records(json_extract(data,'$.email')) WHERE kind='member' AND until IS NULL;
CREATE VIEW current AS SELECT * FROM records WHERE until IS NULL;
CREATE UNIQUE INDEX entry_number ON records(json_extract(data,'$.post'),json_extract(data,'$.seq'))
WHERE kind='entry' AND until IS NULL;
CREATE INDEX current_scope ON records(kind, json_extract(data,'$.space'), since) WHERE until IS NULL;
CREATE INDEX attention_recipient ON records(kind, json_extract(data,'$.recipient'), since) WHERE until IS NULL;
CREATE INDEX read_member ON records(kind, json_extract(data,'$.member')) WHERE until IS NULL;
CREATE INDEX current_post ON records(kind,json_extract(data,'$.post')) WHERE until IS NULL;
CREATE INDEX author_posts ON records(json_extract(data,'$.author'),json_extract(data,'$.published'))
WHERE kind='entry' AND until IS NULL AND json_extract(data,'$.seq')=1;
CREATE UNIQUE INDEX child_name ON records(json_extract(data,'$.space'),coalesce(json_extract(data,'$.parent'),''),json_extract(data,'$.name'))
WHERE kind='item' AND until IS NULL AND json_extract(data,'$.removed') IS NULL;
CREATE INDEX current_parent ON records(json_extract(data,'$.parent')) WHERE kind='item' AND until IS NULL;
CREATE INDEX binary_owner ON records(json_extract(data,'$.owner')) WHERE kind='handle';
CREATE INDEX binary_bytes ON records(json_extract(data,'$.physical')) WHERE kind='handle' AND until IS NULL;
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
