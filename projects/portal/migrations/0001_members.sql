CREATE TABLE members(
 id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL,
 name TEXT NOT NULL CHECK(length(trim(name, char(9, 10, 11, 12, 13, 32, 160, 12288))) > 0),
 real TEXT NOT NULL CHECK(length(trim(real, char(9, 10, 11, 12, 13, 32, 160, 12288))) > 0),
 role TEXT NOT NULL CHECK(role IN ('admin','member')),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
 summary TEXT DEFAULT '', phone TEXT DEFAULT '', contact TEXT DEFAULT '', notify INTEGER, invite TEXT,
 avatar TEXT REFERENCES assets(id), sync_avatar INTEGER DEFAULT 0
);
CREATE TRIGGER retain BEFORE DELETE ON members BEGIN SELECT RAISE(ABORT,'Retain Tombstone'); END;
CREATE TABLE sessions(token TEXT PRIMARY KEY, member TEXT REFERENCES members(id), expires INTEGER NOT NULL);
CREATE INDEX session_member ON sessions(member);
CREATE TABLE challenges(email TEXT PRIMARY KEY, proof TEXT, link TEXT, invite TEXT, expires INTEGER, attempts INTEGER);
CREATE TABLE limits(key TEXT PRIMARY KEY, until INTEGER, challenge TEXT NOT NULL);
CREATE TABLE groups(id TEXT PRIMARY KEY,name TEXT UNIQUE,slug TEXT);
CREATE TABLE roster(group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,member TEXT REFERENCES members(id),rank TEXT CHECK(rank IN ('lead','member')), PRIMARY KEY(group_id,member));
CREATE TABLE invites(
 id TEXT PRIMARY KEY, digest TEXT UNIQUE, email TEXT, role TEXT,
 remaining INTEGER NOT NULL CHECK(remaining >= 0), expires INTEGER, revoked INTEGER
);
CREATE TABLE defaults(group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,invite TEXT REFERENCES invites(id) ON DELETE CASCADE,PRIMARY KEY(group_id,invite));
CREATE TRIGGER consume_challenge AFTER INSERT ON members BEGIN
 DELETE FROM challenges WHERE email=NEW.email;
END;
CREATE TRIGGER activate AFTER INSERT ON members WHEN NEW.invite IS NOT NULL BEGIN
 UPDATE invites SET remaining=remaining-1 WHERE id=NEW.invite;
 INSERT INTO roster SELECT group_id,NEW.id,'member' FROM defaults WHERE invite=NEW.invite;
END;
CREATE TRIGGER disable AFTER UPDATE OF status ON members WHEN NEW.status='disabled' BEGIN
 DELETE FROM challenges WHERE email=NEW.email;
 DELETE FROM sessions WHERE member=NEW.id;
 DELETE FROM roster WHERE member=NEW.id;
END;
