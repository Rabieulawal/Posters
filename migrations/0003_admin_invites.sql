-- Pending administrator invitations by verified email. The invitation is
-- consumed when a user with that verified email signs in. Stored lowercase.
CREATE TABLE admin_invites (
  email      TEXT PRIMARY KEY,
  added_by   TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
