CREATE TABLE deliveries(id TEXT PRIMARY KEY,received INTEGER);
CREATE TABLE unread(member TEXT REFERENCES members(id),root TEXT,PRIMARY KEY(member,root));
CREATE TABLE scans(run TEXT,node TEXT,root TEXT,kind TEXT,number INTEGER,links TEXT,created INTEGER,PRIMARY KEY(run,node));
CREATE TABLE revisions(id INTEGER PRIMARY KEY,version INTEGER);
INSERT INTO revisions VALUES(1,0);
CREATE TRIGGER protect_avatar AFTER UPDATE OF avatar ON members WHEN NEW.avatar IS NOT NULL BEGIN
 UPDATE assets SET orphan=NULL WHERE id=NEW.avatar;
END;
CREATE TRIGGER protect_link AFTER INSERT ON refs BEGIN UPDATE assets SET orphan=NULL WHERE id=NEW.asset; END;
ALTER TABLE assets ADD COLUMN claimed INTEGER;
