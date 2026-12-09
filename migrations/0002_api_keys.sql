-- Personal API keys, for uploads from tools such as PicGo, ShareX and Typora.
-- Only the SHA-256 hash of a key is stored; the key itself is shown once, when it is created.
-- Revoking a key deletes its row.
CREATE TABLE api_keys (
  id            TEXT PRIMARY KEY,         -- random public ID, used to revoke the key
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,            -- label chosen by the user, e.g. "ShareX on my laptop"
  prefix        TEXT NOT NULL,            -- first characters of the key, so people can tell keys apart
  key_hash      TEXT NOT NULL UNIQUE,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER
);
CREATE INDEX api_keys_user ON api_keys(user_id, created_at DESC);
