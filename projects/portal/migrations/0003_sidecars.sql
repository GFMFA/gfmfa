CREATE TABLE sidecars(node TEXT PRIMARY KEY,root TEXT NOT NULL,kind TEXT,number INTEGER,author TEXT REFERENCES members(id),local TEXT DEFAULT '[]',targets TEXT DEFAULT '[]');
CREATE INDEX threads ON sidecars(root);
CREATE TABLE cache(key TEXT PRIMARY KEY,expires INTEGER,value TEXT);
