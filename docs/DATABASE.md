# Database

Hack Club Posters stores metadata in **Cloudflare D1**, which is SQLite at the
edge. Poster files are not stored in D1; they live in the Hack Club CDN.

- Schema source: the SQL files in [migrations/](../migrations) (`0001_init.sql` plus later migrations)
- Access layer: [worker/posters.ts](../worker/posters.ts) and the route handlers
- Local database: `.wrangler/` via `npm run dev` or `npm run db:migrate:local`
- Test database: an in-memory SQLite database built with `sql.js`

All timestamps are **ISO-8601 UTC strings with milliseconds**, for example
`2026-12-14T09:00:00.000Z`. SQLite compares them as text, which gives
chronological order. The app always supplies timestamps from JavaScript; the
schema defaults exist as a safety net.

---

## 1. Entity relationship overview

```text
users 1 ──── * sessions
  │ 1
  │
  └─── * posters * ──── * tags
             │              │
             │              └── created_by → users
             │
             └── poster_tags (join table)

users 1 ──── * admins
users 1 ──── * admin_audit_log (actor)
admin_invites (keyed by verified email)
```

- `users` is keyed by the Hack Club Auth identity id (`ident!...`).
- `admins` is keyed by identity id too, but deliberately has **no foreign key**
  to `users`, because an administrator can be promoted before their first
  sign-in.
- `admin_invites` holds pending email promotions when no account with that
  verified email exists yet. The row is deleted when the invitation is consumed.
- `posters` references its creator and optional reviewer.
- `poster_tags` is the many-to-many join between posters and tags.
- `admin_audit_log` records administrative actions; `actor_user_id` is a plain
  text id, not a foreign key, so audit history survives account changes.

---

## 2. Tables

### `users`

A row is created or updated on every successful sign-in.

| Column | Type | Notes |
| --- | --- | --- |
| `identity_id` | `TEXT PRIMARY KEY` | HCA `sub`, e.g. `ident!abc123` |
| `display_name` | `TEXT NOT NULL DEFAULT ''` | Sanitized HCA name/nickname, max 80 chars in app code |
| `email` | `TEXT` | Lowercased, verified HCA email; `NULL` until granted |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |
| `updated_at` | `TEXT NOT NULL` | ISO timestamp |

The upsert preserves an existing non-empty display name and an existing email if
a later token omits one. Only the HCA `email` scope's verified email
(`email_verified = true`) is stored.

### `admins`

| Column | Type | Notes |
| --- | --- | --- |
| `identity_id` | `TEXT PRIMARY KEY` | HCA identity id |
| `added_by` | `TEXT` | Identity id of the administrator who added them; `NULL` for bootstrap |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |

No foreign key to `users` is intentional. Authorization is a simple existence
check against this table.

### `admin_invites`

Pending administrator promotions keyed by verified email.

| Column | Type | Notes |
| --- | --- | --- |
| `email` | `TEXT PRIMARY KEY` | Lowercased, verified HCA email |
| `added_by` | `TEXT` | Identity id of the administrator who created the invite |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |

On a successful sign-in, `worker/hca.ts` looks up the verified email in this
table, inserts the matching `admins` row if needed, and deletes the invitation.
The lookup uses the same normalized email stored in `users.email`.

### `sessions`

| Column | Type | Notes |
| --- | --- | --- |
| `id_hash` | `TEXT PRIMARY KEY` | SHA-256 hex of the random session token |
| `identity_id` | `TEXT NOT NULL` | References `users(identity_id)` with `ON DELETE CASCADE` |
| `csrf_token_hash` | `TEXT NOT NULL` | SHA-256 hex of the derived CSRF token |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |
| `expires_at` | `TEXT NOT NULL` | ISO timestamp; checked on every authenticated request |

The raw session token exists only in the cookie. The raw CSRF token is returned
by `GET /api/session` and derived again from the cookie token on each request;
only its hash is stored.

### `tags`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | UUID |
| `name` | `TEXT NOT NULL` | Display name, 1–40 characters in app code |
| `slug` | `TEXT NOT NULL UNIQUE` | Lowercase, hyphenated, derived from the name |
| `created_by` | `TEXT` | References `users(identity_id)` |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |
| `updated_at` | `TEXT NOT NULL` | ISO timestamp |

A unique index on `name COLLATE NOCASE` prevents names that differ only by case.
The slug is also unique, so punctuation-only differences collapse to the same
slug and are rejected with `tag_exists`.

### `posters`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | UUID |
| `title` | `TEXT NOT NULL` | 1–120 characters in app code |
| `description` | `TEXT` | Up to 2,000 characters |
| `alt_text` | `TEXT` | Up to 500 characters |
| `original_filename` | `TEXT NOT NULL` | Sanitized filename with the detected extension |
| `mime_type` | `TEXT NOT NULL` | `image/jpeg`, `image/png` or `image/webp` |
| `file_size` | `INTEGER NOT NULL` | Bytes, `CHECK (file_size > 0)` |
| `cdn_upload_id` | `TEXT NOT NULL` | Hack Club CDN upload id |
| `cdn_url` | `TEXT NOT NULL` | Validated CDN URL |
| `width` | `INTEGER` | Parsed from image bytes |
| `height` | `INTEGER` | Parsed from image bytes |
| `created_by` | `TEXT NOT NULL` | References `users(identity_id)` |
| `status` | `TEXT NOT NULL DEFAULT 'pending'` | `pending`, `approved` or `rejected` (`CHECK`) |
| `rejection_reason` | `TEXT` | Set on rejection, cleared on approval |
| `reviewed_by` | `TEXT` | References `users(identity_id)` |
| `reviewed_at` | `TEXT` | ISO timestamp |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |
| `updated_at` | `TEXT NOT NULL` | ISO timestamp |
| `deleted_at` | `TEXT` | Soft-delete marker |
| `cdn_cleanup_status` | `TEXT NOT NULL DEFAULT 'not_requested'` | `not_requested`, `deleted` or `failed` (`CHECK`) |

Public visibility requires `status = 'approved'` **and** `deleted_at IS NULL`.

### `poster_tags`

| Column | Type | Notes |
| --- | --- | --- |
| `poster_id` | `TEXT NOT NULL` | References `posters(id)` with `ON DELETE CASCADE` |
| `tag_id` | `TEXT NOT NULL` | References `tags(id)` with `ON DELETE CASCADE` |
| `assigned_by` | `TEXT` | References `users(identity_id)` |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |
| — | `PRIMARY KEY (poster_id, tag_id)` | A tag can appear once per poster |

### `admin_audit_log`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | UUID |
| `actor_user_id` | `TEXT NOT NULL` | Identity id of the administrator |
| `action` | `TEXT NOT NULL` | Dotted action name, e.g. `poster.approve` |
| `target_type` | `TEXT NOT NULL` | `poster`, `tag`, `admin` |
| `target_id` | `TEXT` | Target id when applicable |
| `details_json` | `TEXT` | Optional JSON object |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |

Audit rows are inserted in the same D1 batch as the mutation where practical, so
a successful mutation normally has a matching audit row.

---

## 3. Indexes

| Index | Purpose |
| --- | --- |
| `idx_posters_public` on `(status, created_at DESC, id DESC) WHERE deleted_at IS NULL` | Public gallery and cursor pagination |
| `idx_posters_creator` on `(created_by, created_at DESC)` | My submissions |
| `idx_posters_pending` on `(status, created_at) WHERE deleted_at IS NULL` | Admin pending queue |
| `idx_posters_cleanup` on `(cdn_cleanup_status) WHERE cdn_cleanup_status = 'failed'` | Finding posters with failed CDN cleanup |
| `idx_poster_tags_tag` on `(tag_id)` | Tag filters and counts |
| `idx_users_email` on `(email)` | Administrator lookup by verified email |
| `idx_sessions_identity` on `(identity_id)` | Cascades / per-user sessions |
| `idx_sessions_expires` on `(expires_at)` | Expired-session cleanup |
| `idx_audit_created` on `(created_at DESC)` | Recent audit entries |
| `idx_tags_name_nocase` unique on `name COLLATE NOCASE` | Case-insensitive tag names |

Partial indexes (`WHERE ...`) are supported by SQLite/D1 and are used to keep
public and pending queries small.

---

## 4. Invariants

These are rules the application and schema try to preserve:

1. **An approved, non-deleted poster has at least one tag.**
   - Approval requires tags.
   - Tag replacement refuses an empty set for an approved poster.
   - Tag deletion refuses if it would leave an approved poster untagged.
2. **Public posters are approved and not deleted.**
   - Every public query includes both conditions.
3. **Only administrators can mutate moderation state.**
   - Enforced in `guardAdminMutation`, not in the schema.
4. **There is always at least one administrator.**
   - Removing the last one is refused in both application code and the
     conditional `DELETE`.
5. **Session rows are never stored with raw tokens.**
   - Only SHA-256 hashes are persisted.
6. **A poster's CDN URL points at its own upload id on the configured host.**
   - Validated again on download.
7. **Soft delete precedes CDN deletion.**
   - The poster disappears from public view even if the CDN call fails.

Some of these are application-level only; direct SQL edits can violate them.

---

## 5. Query patterns

### Gallery with cursor pagination

```sql
SELECT ...
FROM posters p
JOIN users u ON u.identity_id = p.created_by
LEFT JOIN users r ON r.identity_id = p.reviewed_by
WHERE p.status = 'approved'
  AND p.deleted_at IS NULL
  AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))
ORDER BY p.created_at DESC, p.id DESC
LIMIT ?;
```

The cursor is base64url-encoded JSON `[created_at, id]`. Decoding validates both
parts before they reach SQL. The query fetches `limit + 1` rows to decide whether
`nextCursor` exists.

With a tag filter, an `EXISTS` subquery on `poster_tags`/`tags` is added rather
than a join, so a poster cannot be duplicated by multiple matching rows.

### Tag counts

Public counts only approved, non-deleted posters. Admin counts include all
non-deleted posters. Both use correlated subqueries and sort by
`name COLLATE NOCASE`.

### Pending queue

```sql
SELECT ...
FROM posters p
JOIN users u ...
LEFT JOIN users r ...
WHERE p.status = 'pending' AND p.deleted_at IS NULL
ORDER BY p.created_at ASC, p.id ASC
LIMIT 100;
```

Pending is oldest-first so the queue is fair; other filters are newest-first.

### Session lookup

One query joins `sessions` and `users`, and computes `is_admin` with an
`EXISTS` subquery. The application then re-derives the CSRF token from the
cookie token and compares hashes in constant time.

### Rate limits

- Hourly uploads: `COUNT(*) FROM posters WHERE created_by = ? AND created_at > ?`
  (any status, any deletion state).
- Pending: `COUNT(*) FROM posters WHERE created_by = ? AND status = 'pending'
  AND deleted_at IS NULL`.

Both are checked before reading the image bytes.

---

## 6. Migrations

Migration files are plain SQL in `migrations/`, named in order:

```text
0001_init.sql
0002_user_email.sql
0003_admin_invites.sql
```

Commands:

```bash
npm run db:migrate:local     # apply to the local D1 database
npm run db:migrate:remote    # apply to the production D1 database
npm run db:list:local       # status counts
```

When adding a migration:

1. Create the next numbered file, e.g. `0002_add_featured.sql`.
2. Make it forward-only; D1 migrations are applied in order and tracked.
3. Prefer additive changes. SQLite cannot drop or alter many column types
   directly, so table rebuilds need a new table + copy + rename.
4. Test locally first, then against a preview database, then production.
5. Update [DATABASE.md](DATABASE.md) and any API shapes that change.

The Worker does not run migrations at startup. Deployment and migration are
separate steps; a Worker with new code can fail if the schema is behind.

### Current schema creation

`0001_init.sql` creates:

- `users`, `admins`, `sessions`
- `tags`, `posters`, `poster_tags`
- `admin_audit_log`
- the indexes that do not depend on later columns

`0002_user_email.sql` adds `users.email` and its index. `0003_admin_invites.sql`
adds the `admin_invites` table. Migrations are applied in filename order. They
are idempotent only in the sense that D1 tracks applied migrations; do not re-run
them manually against a database that already has the tables.

---

## 7. Local and test databases

### Local development

The Cloudflare Vite plugin creates a local D1 database under `.wrangler/`.
`npm run db:migrate:local` applies migrations to it. Local data is separate from
production and is safe to delete while the dev server is stopped.

### Tests

`test/helpers.ts` starts `sql.js`, executes every SQL file in `migrations/` in
filename order, and implements the small D1 interface (`prepare`, `bind`,
`first`, `all`, `run`, `batch`) on top of it. This lets the integration tests exercise the real Worker
and SQL without network access.

Because the fake is SQLite, it does **not** validate Postgres SQL. A Postgres
migration needs a separate test database (see
[VERCEL-MIGRATION.md](VERCEL-MIGRATION.md)).

---

## 8. Backup, export and restore

### Export

```bash
# Full schema + data as SQL
wrangler d1 export DB --remote --output=backup-$(date +%Y%m%d).sql
```

Store exports outside the repository if they contain user data. The repository
ignores `*.log` but does not ignore arbitrary SQL backups, so keep them out of
the working tree.

### Restore

```bash
wrangler d1 execute DB --remote --file=backup.sql
```

Restoring into a non-empty database can conflict with existing rows; prefer
restoring into a fresh database and switching the binding, or verify the export
is a complete replacement.

### Time Travel

D1 keeps restore points (Time Travel) subject to plan limits. Check the current
Cloudflare dashboard for the retention window before relying on it. The
application itself has no undo for a hard database restore.

### What is not backed up here

Poster bytes live in the Hack Club CDN, not D1. A database backup preserves
metadata and CDN ids/URLs. Deleting a CDN object is not undone by restoring D1.

---

## 9. Retention and cleanup

| Data | Retention |
| --- | --- |
| Sessions | Deleted opportunistically on sign-in when `expires_at <= now`; otherwise expire logically |
| Posters | Soft-deleted rows remain for admin history; CDN objects are deleted on soft delete |
| Failed CDN cleanup | Remains visible to admins and can be retried |
| Audit log | Appended forever; no automatic pruning |
| Users | No deletion flow; rows persist |

If audit volume becomes a concern, add a retention policy rather than deleting
rows inline in request handlers.

---

## 10. Related documents

- [ARCHITECTURE.md](ARCHITECTURE.md) — how the data is used in request flows.
- [API.md](API.md) — response shapes built from these rows.
- [SECURITY.md](SECURITY.md) — why sessions and audit rows are stored this way.
- [OPERATIONS.md](OPERATIONS.md) — backups, migration and recovery runbooks.
- [VERCEL-MIGRATION.md](VERCEL-MIGRATION.md) — SQLite-to-Postgres considerations.
