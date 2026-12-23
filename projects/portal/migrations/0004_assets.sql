CREATE TABLE folders(id TEXT PRIMARY KEY,parent TEXT REFERENCES folders(id),drive TEXT NOT NULL,name TEXT NOT NULL,owner_group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,visibility TEXT DEFAULT 'members');
CREATE TABLE assets(id TEXT PRIMARY KEY,uploader TEXT REFERENCES members(id),folder_id TEXT REFERENCES folders(id),name TEXT NOT NULL,size INTEGER,mime TEXT,drive TEXT,uri TEXT,offset INTEGER DEFAULT 0,status TEXT DEFAULT 'uploading',orphan INTEGER);
ALTER TABLE members ADD COLUMN avatar TEXT REFERENCES assets(id);
ALTER TABLE members ADD COLUMN sync_avatar INTEGER DEFAULT 0;
CREATE TABLE refs(node TEXT REFERENCES sidecars(node),asset TEXT REFERENCES assets(id),PRIMARY KEY(node,asset));
CREATE INDEX referenced ON refs(asset);
INSERT INTO folders(id,name,drive) VALUES('root','Files','root');
