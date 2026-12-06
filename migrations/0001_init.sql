-- Users who have signed in through Authentik.
CREATE TABLE users (
  id          TEXT PRIMARY KEY,           -- Authentik "sub" claim
  email       TEXT,
  name        TEXT,
  groups      TEXT NOT NULL DEFAULT '[]', -- JSON array of Authentik group names, refreshed on every login
  created_at  INTEGER NOT NULL,
  last_login  INTEGER NOT NULL
);

-- Login sessions. Only the SHA-256 hash of the cookie token is stored.
CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expires ON sessions(expires_at);

-- One row per image in Cloudflare Images that this app owns.
-- Rows are inserted as 'pending' when an upload link is handed out, so pending
-- uploads count toward the user's quota and cannot be used to dodge it.
CREATE TABLE images (
  id          TEXT PRIMARY KEY,           -- Cloudflare Images ID
  slug        TEXT NOT NULL UNIQUE,       -- short share link: /i/<slug>
  user_id     TEXT NOT NULL REFERENCES users(id),
  filename    TEXT,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'ready')),
  created_at  INTEGER NOT NULL,
  uploaded_at INTEGER
);
CREATE INDEX images_user_created ON images(user_id, created_at DESC);
CREATE INDEX images_status_created ON images(status, created_at);
