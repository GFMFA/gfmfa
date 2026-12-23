CREATE TABLE identities(member TEXT PRIMARY KEY REFERENCES members(id), github TEXT UNIQUE, login TEXT, avatar TEXT, access TEXT, secrets TEXT, expires INTEGER, locked INTEGER DEFAULT 0);
CREATE TABLE oauth(state TEXT PRIMARY KEY,nonce TEXT,session TEXT,expires INTEGER);
CREATE TRIGGER revoke_credentials AFTER UPDATE OF status ON members WHEN NEW.status='disabled' BEGIN
 UPDATE identities SET secrets=NULL,access='none' WHERE member=NEW.id;
END;
