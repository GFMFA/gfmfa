CREATE TABLE issue_creations(
  actor TEXT NOT NULL REFERENCES members(id),
  request TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created INTEGER NOT NULL,
  node TEXT,
  number INTEGER,
  pending TEXT,
  applied INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(actor,request)
);
CREATE INDEX pending_issues ON issue_creations(created) WHERE pending IS NOT NULL;
CREATE INDEX issue_repair ON issue_creations(node) WHERE applied=0;
ALTER TABLE sidecars ADD COLUMN revised INTEGER NOT NULL DEFAULT 0;
