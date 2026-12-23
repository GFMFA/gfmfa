CREATE TABLE sidecars(node TEXT PRIMARY KEY,root TEXT NOT NULL,kind TEXT,number INTEGER,author TEXT REFERENCES members(id),local TEXT DEFAULT '[]',targets TEXT DEFAULT '[]',revised INTEGER NOT NULL DEFAULT 0,assigned INTEGER NOT NULL DEFAULT 0);
CREATE INDEX threads ON sidecars(root);
CREATE TABLE cache(key TEXT PRIMARY KEY,expires INTEGER,value TEXT);
