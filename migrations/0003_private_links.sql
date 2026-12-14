-- Private images. A private image requires signed URLs in Cloudflare Images, so its delivery URL
-- only works with a fresh signature, and its public short link /i/<slug> stops working.
ALTER TABLE images ADD COLUMN private INTEGER NOT NULL DEFAULT 0;

-- Expiring links to private images: /i/<token> redirects to a freshly signed image URL until
-- expires_at. Deleting a row revokes the link; deleting the image removes its links.
CREATE TABLE share_links (
  token       TEXT PRIMARY KEY,           -- random, 128 bits; the link itself
  image_id    TEXT NOT NULL REFERENCES images(id) ON DELETE CASCADE,
  created_by  TEXT NOT NULL,              -- user ID of whoever made the link (owner or an admin)
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX share_links_image ON share_links(image_id, expires_at);
CREATE INDEX share_links_expires ON share_links(expires_at);
