CREATE TABLE folders(
  id TEXT PRIMARY KEY,
  parent TEXT REFERENCES folders(id),
  drive TEXT UNIQUE,
  name TEXT NOT NULL,
  owner_group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  visibility TEXT DEFAULT 'members',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('creating','active')),
  creator TEXT REFERENCES members(id),
  request TEXT,
  fingerprint TEXT,
  claimed INTEGER,
  attempted INTEGER NOT NULL DEFAULT 0,
  UNIQUE(creator,request)
);
CREATE TABLE folder_scan(id INTEGER PRIMARY KEY CHECK(id=1),cursor TEXT);
CREATE TABLE assets(
  id TEXT PRIMARY KEY,
  uploader TEXT REFERENCES members(id),
  folder_id TEXT REFERENCES folders(id),
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  drive TEXT UNIQUE,
  uri TEXT,
  offset INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK(status IN (
    'uploading','finalizing','active','moving','trashing','trashed','restoring','purging','purged'
  )),
  orphan INTEGER,
  claimed INTEGER,
  attempted INTEGER NOT NULL DEFAULT 0,
  ticket TEXT,
  target TEXT REFERENCES folders(id)
);
CREATE INDEX transitions ON assets(status,claimed);
CREATE TABLE refs(node TEXT REFERENCES sidecars(node),asset TEXT REFERENCES assets(id),PRIMARY KEY(node,asset));
CREATE INDEX referenced ON refs(asset);
INSERT INTO folders(id,name,drive) VALUES('root','Files','root');
