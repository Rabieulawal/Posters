-- Posters, users, sessions, tags and the administrative audit log.
-- All timestamps are ISO 8601 UTC strings with milliseconds, so text
-- comparison gives chronological order.

CREATE TABLE users (
  identity_id  TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Administrators are keyed by Hack Club identity id. There is deliberately no
-- foreign key to users: an administrator can be promoted before they have ever
-- signed in, and their profile is filled in on first sign-in.
CREATE TABLE admins (
  identity_id TEXT PRIMARY KEY,
  added_by    TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE sessions (
  id_hash         TEXT PRIMARY KEY,
  identity_id     TEXT NOT NULL REFERENCES users(identity_id) ON DELETE CASCADE,
  csrf_token_hash TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL
);

CREATE TABLE tags (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  created_by TEXT REFERENCES users(identity_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE posters (
  id                 TEXT PRIMARY KEY,
  title              TEXT NOT NULL,
  description        TEXT,
  alt_text           TEXT,
  original_filename  TEXT NOT NULL,
  mime_type          TEXT NOT NULL,
  file_size          INTEGER NOT NULL CHECK (file_size > 0),
  cdn_upload_id      TEXT NOT NULL,
  cdn_url            TEXT NOT NULL,
  width              INTEGER,
  height             INTEGER,
  created_by         TEXT NOT NULL REFERENCES users(identity_id),
  status             TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'approved', 'rejected')),
  rejection_reason   TEXT,
  reviewed_by        TEXT REFERENCES users(identity_id),
  reviewed_at        TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at         TEXT,
  cdn_cleanup_status TEXT NOT NULL DEFAULT 'not_requested'
                     CHECK (cdn_cleanup_status IN ('not_requested', 'deleted', 'failed'))
);

CREATE TABLE poster_tags (
  poster_id   TEXT NOT NULL REFERENCES posters(id) ON DELETE CASCADE,
  tag_id      TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  assigned_by TEXT REFERENCES users(identity_id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (poster_id, tag_id)
);

CREATE TABLE admin_audit_log (
  id            TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL,
  action        TEXT NOT NULL,
  target_type   TEXT NOT NULL,
  target_id     TEXT,
  details_json  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Public gallery: approved, not deleted, newest first.
CREATE INDEX idx_posters_public ON posters(status, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX idx_posters_creator ON posters(created_by, created_at DESC);
CREATE INDEX idx_posters_pending ON posters(status, created_at) WHERE deleted_at IS NULL;
CREATE INDEX idx_posters_cleanup ON posters(cdn_cleanup_status) WHERE cdn_cleanup_status = 'failed';
CREATE INDEX idx_poster_tags_tag ON poster_tags(tag_id);
CREATE INDEX idx_sessions_identity ON sessions(identity_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);
CREATE INDEX idx_audit_created ON admin_audit_log(created_at DESC);
CREATE UNIQUE INDEX idx_tags_name_nocase ON tags(name COLLATE NOCASE);
