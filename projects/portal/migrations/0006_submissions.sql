CREATE TABLE submissions(
  sequence INTEGER PRIMARY KEY,
  actor TEXT NOT NULL REFERENCES members(id),
  request TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  busy TEXT UNIQUE,
  created INTEGER NOT NULL,
  attempted INTEGER NOT NULL DEFAULT 0,
  root TEXT,
  node TEXT,
  number INTEGER,
  pending TEXT,
  labeling INTEGER NOT NULL DEFAULT 0,
  applied INTEGER NOT NULL DEFAULT 0,
  UNIQUE(actor,request)
);
CREATE INDEX unresolved_changes ON submissions(created) WHERE busy IS NOT NULL AND node IS NULL;
CREATE INDEX pending_submissions ON submissions(attempted,sequence) WHERE pending IS NOT NULL;
CREATE INDEX submission_repair ON submissions(root) WHERE applied=0;
