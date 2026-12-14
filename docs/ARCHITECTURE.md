# Architecture

This document explains how Hack Club Posters fits together: the runtime
topology, the request lifecycle for each major flow, the module boundaries, and
the design decisions behind them.

For setup, see [SETUP.md](SETUP.md). For the endpoint contract, see
[API.md](API.md). For tables and invariants, see [DATABASE.md](DATABASE.md).

---

## 1. At a glance

Hack Club Posters is a single-page React application with one server-side API.
It stores **metadata** in Cloudflare D1 and **poster files** in the Hack Club
CDN. It has no R2 bucket and no separate application server.

```text
Browser
  │
  ├── HTML, CSS, JS, fonts ──────► static assets
  │
  └── /api/*, /auth/* ──────────► Worker entry (worker/index.ts)
                                      │
                                      ├── router
                                      ├── session + CSRF guards
                                      ├── D1 (metadata)
                                      └── Hack Club CDN (image bytes)
```

The canonical deployment is one Cloudflare Worker that serves both the static
assets and the API on one origin. There is also a working hybrid deployment
where Vercel serves the frontend and proxies API/auth traffic to the Worker; see
§7.

### Components

| Component | Technology | Responsibility |
| --- | --- | --- |
| Frontend | React 19, React Router 7, Vite 7, TypeScript | Public gallery, poster pages, upload flow, submissions, admin console |
| API | Cloudflare Worker, TypeScript | Routing, authentication, authorization, validation, CDN calls |
| Database | Cloudflare D1 (SQLite) | Users, sessions, posters, tags, audit log |
| File storage | Hack Club CDN | Original poster bytes and public delivery URLs |
| Identity | Hack Club Auth (OIDC) | Sign-in, stable `ident!...` subject, display name |
| Tests | Vitest, `sql.js` | Integration tests against the real Worker and a SQLite D1 fake |

---

## 2. Repository map

```text
worker/
  index.ts             Worker entry and route table
  router.ts            Method + path matching, 405 handling
  http.ts              JSON/error responses, cookies, origin checks, input readers
  config.ts            Environment parsing and bounded numeric settings
  types.ts             Minimal D1 and Env typings
  crypto.ts            Random tokens, SHA-256, HMAC, timing-safe compare
  jwt.ts               JWT decode, RS256 verification, claim validation
  hca.ts               OIDC discovery, login start/finish, user upsert, bootstrap
  session.ts           Session creation, lookup, rotation, CSRF, guards
  posters.ts           Poster/tag queries and API shape mapping
  images.ts            Byte-level image detection and filename sanitization
  cdn.ts               Hack Club CDN upload/delete/account calls
  audit.ts             Audit-log statement helpers
  routes/
    auth.ts            /auth/login, /auth/callback, /api/auth/logout
    public.ts          Session, tags, gallery, poster, download
    user.ts            Upload and own submissions
    admin.ts           Review queue, moderation, tags, admins, quota, audit

src/
  App.tsx              Route table
  pages/               Home, Poster, Upload, Submissions, Admin, NotFound
  components/          Nav, footer, cards, tag filter, states, badges
  lib/api.ts           Typed fetch wrapper, CSRF header, error mapping
  lib/session.tsx      Session context, login URL, logout
  lib/format.ts        Byte and date formatting
  styles.css           Hack Club design system and page styles

shared/types.ts        Response shapes shared by Worker and React
migrations/            D1 schema migrations
test/                  Integration and unit tests, fake D1, fake HCA/CDN
```

The Worker and the React app import `shared/types.ts`, so a response shape change
is a compile error on both sides.

---

## 3. Runtime topology

### 3.1 Local development

`vite.config.ts` uses `@cloudflare/vite-plugin`. `npm run dev` starts Vite on
port 3000 and runs the Worker and a local D1 database in the same process.

- Static requests are served by Vite.
- `/api/*` and `/auth/*` run the Worker.
- D1 is persisted under `.wrangler/`.
- `.dev.vars` supplies local secrets and `APP_BASE_URL=http://localhost:3000`.

### 3.2 Cloudflare production

`wrangler.jsonc` defines:

- the Worker entry (`worker/index.ts`);
- the static assets directory;
- the D1 binding `DB`;
- public `vars` for limits and the canonical origin;
- `run_worker_first` for `/api/*` and `/auth/*`;
- SPA fallback for all other paths.

The Worker is the only public origin. Cookies are `__Host-` because the site is
HTTPS.

### 3.3 Vercel hybrid (current live preview)

The Vercel project `poster` serves the Vite build from `dist/client` and uses
`vercel.json` rewrites:

```text
/api/*   → https://posters.hackclub-posters.workers.dev/api/*
/auth/*  → https://posters.hackclub-posters.workers.dev/auth/*
/*       → /index.html
```

Consequences:

- The browser sees one origin (`poster-five-ecru.vercel.app`), so cookies,
  CSRF and origin checks behave normally.
- Vercel forwards `Set-Cookie` on the proxied 302 responses.
- Vercel does not run the Worker. D1, sessions and CDN calls still happen in
  Cloudflare.
- The Worker's `APP_BASE_URL` must be the Vercel origin, not the Worker origin.
- Vercel's 4.5 MB Function body limit does not apply to these rewrites; a 6 MB
  request was verified to reach the Worker.
- If the Worker is unavailable, the Vercel page loads but its API calls fail.

This hybrid is a stopgap. The full Vercel-native plan is in
[VERCEL-MIGRATION.md](VERCEL-MIGRATION.md).

---

## 4. Request lifecycles

### 4.1 Public page

1. The browser requests `/` or `/posters/:id`.
2. Cloudflare serves `index.html` from static assets; Vercel serves it from
   `dist/client`.
3. React mounts and `SessionProvider` calls `GET /api/session`.
4. The gallery calls `GET /api/tags` and `GET /api/posters?limit=24`.
5. `worker/routes/public.ts` reads D1, maps rows through `toPublicPoster`, and
   returns JSON with `Cache-Control: public, max-age=0, must-revalidate`.

Poster cards use `cdnUrl` directly. The API never proxies gallery images.

### 4.2 Sign-in

```text
GET /auth/login?next=/upload
  │
  ├─ require HCA_CLIENT_ID + HCA_CLIENT_SECRET
  ├─ fetch HCA discovery document (cached 1 hour per isolate)
  ├─ generate 32-byte state and nonce
  ├─ create signed, HttpOnly OAuth cookie (10-minute expiry)
  └─ 302 to HCA authorization endpoint

HCA → GET /auth/callback?code=...&state=...
  │
  ├─ verify the OAuth cookie signature and expiry
  ├─ compare state in constant time
  ├─ POST code to the token endpoint
  ├─ verify ID token signature against HCA JWKS (RS256)
  ├─ refresh JWKS once if the key id is unknown
  ├─ validate issuer, audience, exp, iat, nbf, nonce, sub
  ├─ upsert the user: identity id, name and verified email claim
  ├─ optionally bootstrap the first administrator (id or email)
  ├─ accept a pending email invitation, if one matches
  ├─ delete expired sessions
  ├─ revoke any existing session for this browser
  ├─ create a new session (32-byte token, SHA-256 hash stored)
  └─ 302 to next path (same-origin only)
```

The OAuth cookie carries `state`, `nonce`, the post-login path and an expiry. It
is HMAC-signed with `SESSION_SECRET`; tampering fails closed. The access token is
never stored.

### 4.3 Authenticated mutation

Every state-changing user/admin request goes through `guardMutation` or
`guardAdminMutation`:

```text
Origin header === APP_BASE_URL
  → session cookie exists and hashes to a live row
  → session has not expired
  → CSRF header matches HMAC(SESSION_SECRET, "csrf:" + session token)
  → identity is an administrator (admin routes only)
  → handler validates the body
```

Failures return `403 origin_*`, `401 not_authenticated`, `403 csrf_failed` or
`403 forbidden`. The React client automatically sends `X-CSRF-Token` from the
session response.

### 4.4 Upload

1. `POST /api/posters` with `multipart/form-data`.
2. `guardMutation` validates origin, session and CSRF.
3. Check `Content-Length` early; reject clearly oversized bodies before parsing.
4. Parse the form and validate title, description, alt text and rights consent.
5. Enforce the per-file size limit and the hourly/pending quotas.
6. Detect the real image type from magic bytes and read dimensions. The
   browser-supplied MIME type and filename are not trusted.
7. Build a safe filename and upload the bytes to the Hack Club CDN with the
   server-side `CDN_API_KEY`.
8. Insert the poster row as `pending`.
9. If the insert fails, delete the just-uploaded CDN object (orphan cleanup).
10. Return `201` with the admin-shaped poster.

The image is **not** re-encoded or stripped. Detection confirms JPEG, PNG or
WebP and a sane dimension, but it is not a malware scanner.

### 4.5 Download

1. `GET /api/posters/:id/download`.
2. Look up an approved, non-deleted poster.
3. Verify `cdn_url` is HTTPS on the configured CDN host and under the stored
   upload id.
4. Fetch the CDN object with a 30-second timeout.
5. Stream it back with the stored MIME type, a safe
   `Content-Disposition: attachment` filename, `no-store` and `nosniff`.

The app never redirects the browser to an unvalidated URL.

### 4.6 Admin review

- The queue is filtered by `status` (`pending`, `approved`, `rejected`,
  `deleted`, `all`).
- Approval requires at least one tag. Administrators may review their own
  posters.
- Rejection requires a reason of 3–500 characters.
- Deletion is soft: `deleted_at` is set first, then the CDN object is deleted.
  If CDN deletion fails, `cdn_cleanup_status` becomes `failed` and an
  administrator can retry from the Storage/Posters view.
- Tag deletion is refused if it would leave an approved poster with no tags.
- Removing an administrator is refused if they are the last one.

---

## 5. Authentication and session model

| Item | Value |
| --- | --- |
| Session token | 32 random bytes, base64url |
| Stored value | SHA-256 hex of the token, never the token |
| Cookie | `__Host-posters_session` on HTTPS, `posters_session` on HTTP |
| Cookie flags | `HttpOnly`, `Secure` on HTTPS, `SameSite=Lax`, `Path=/` |
| Lifetime | `SESSION_TTL_DAYS`, default 30 days |
| CSRF token | `HMAC-SHA256(SESSION_SECRET, "csrf:" + sessionToken)` |
| CSRF storage | SHA-256 of the CSRF token in the session row |
| Rotation | A successful sign-in revokes the browser's previous session |
| Logout | Revokes the row and clears the cookie |

The identity id is HCA's `sub` (for example `ident!abc123`). It is the primary
key for users and administrators. The verified `email` claim is stored for
administrator lookup only; it is never used to authenticate. Roles are never
accepted from the client.

The first administrator is bootstrapped only when:

- `INITIAL_ADMIN_ID` equals the signing-in identity, or
  `INITIAL_ADMIN_EMAIL` equals the signing-in verified email; and
- no administrator exists yet.

The insert uses a single conditional SQL statement, so repeated or concurrent
callbacks cannot create multiple initial administrators. Remove the secret after
the first administrator is confirmed.

Email-based promotions can be created before the person signs in. If the email
does not match an existing user, `POST /api/admin/admins` writes an
`admin_invites` row. During the next sign-in, a verified email matching that row
promotes the identity and deletes the invitation. This keeps the identity id as
the only administrator key while allowing email-first invitations.

---

## 6. Data ownership and invariants

- **Poster bytes** live only in the CDN. D1 stores the upload id, URL, MIME type,
  size and dimensions.
- **Public visibility** is `status = 'approved' AND deleted_at IS NULL`.
- **Ownership** is `posters.created_by = users.identity_id`.
- **Tags** are many-to-many through `poster_tags`; every approved poster must
  have at least one tag.
- **Deletion** is soft. Public queries exclude deleted rows; admin queries can
  still see them.
- **Audit rows** are append-only from the app's perspective. They record the
  actor, action, target and optional JSON details.
- **Timestamps** are ISO-8601 UTC strings with milliseconds, so lexicographic
  order is chronological.
- **Sessions** cascade-delete when their user is deleted (the app does not
  currently delete users).

See [DATABASE.md](DATABASE.md) for the full schema.

---

## 7. Design decisions

### One Worker instead of separate frontend and API services

The Worker serves static assets and API routes on one origin. This removes CORS,
makes cookies straightforward, and keeps deployment to one artifact + one D1
database. The trade-off is platform coupling, which is why the Vercel hybrid
uses a proxy rather than a second backend.

### D1 for metadata, CDN for bytes

D1 is a good fit for small relational metadata and cursor queries. It is not a
blob store. The CDN already provides public delivery, an account quota and
deletion, so posters stay there.

### Opaque server-side sessions instead of JWTs

Sessions can be revoked immediately (logout, sign-in rotation), and the cookie
contains no claims. The cost is one D1 lookup per authenticated request.

### Text timestamps

ISO-8601 strings compare correctly in SQLite and are easy to return to the
client. The app always writes UTC with milliseconds. This trade-off would need
review in a Postgres migration.

### Cursor pagination

The gallery orders by `created_at DESC, id DESC` and uses a `(created_at, id)`
cursor. This stays stable when new posters are approved and avoids `OFFSET`
costs.

### Server-side byte detection

Filenames and browser MIME types are attacker-controlled. Magic-byte checks and
dimension parsing prevent a `.jpg` label from standing in for validation. The
app still relies on the CDN for delivery and does not re-encode images.

### Shared types

`shared/types.ts` is the contract between Worker and React. It is intentionally
smaller than the database row shapes; `worker/posters.ts` maps rows to API
objects so internal columns do not leak.

---

## 8. Failure behavior

| Failure | Behavior |
| --- | --- |
| D1 unavailable | API returns `500 internal_error`; the page shows a retry state |
| CDN upload fails | Upload returns a mapped `502`/`503`/`507`; no D1 row is written |
| D1 insert fails after upload | The Worker deletes the orphan CDN object and logs the failure |
| CDN delete fails | Poster is hidden, cleanup is marked `failed`, admin can retry |
| HCA unavailable | Sign-in returns `503 auth_unavailable`; the gallery still works |
| HCA config missing | Sign-in returns `503 auth_not_configured` |
| Invalid/expired OAuth state | Callback redirects to `/?auth_error=state_invalid` and clears cookies |
| Session expired | API returns `401`; the client refreshes the session and shows sign-in |
| CSRF mismatch | `403 csrf_failed`; the client asks the user to refresh |

Unhandled errors are logged with a code and path, but the response never includes
stack traces or provider details.

---

## 9. Scaling and limits

- D1 is the single relational store. Read-heavy gallery traffic is small and
  cacheable for a short window; the API currently sends
  `Cache-Control: public, max-age=0, must-revalidate`.
- Uploads are limited by `MAX_UPLOAD_BYTES` (8 MiB default), hourly submissions
  and pending submissions. These are per-user database counts, not in-memory
  counters, so they survive isolates and deployments.
- The CDN quota is read live from `/api/v4/me` for administrators and is not
  cached by the app.
- There is no background job queue. CDN cleanup happens inline during deletion;
  failures are retried manually from the admin console.
- Sessions are cleaned up opportunistically on sign-in (`expires_at <= now`).

---

## 10. Related documents

- [SETUP.md](SETUP.md) — accounts, credentials and first deployment.
- [API.md](API.md) — every endpoint, auth level, payload and error.
- [DATABASE.md](DATABASE.md) — tables, indexes, invariants and migrations.
- [SECURITY.md](SECURITY.md) — threat model and security controls.
- [OPERATIONS.md](OPERATIONS.md) — deploys, monitoring, troubleshooting.
- [VERCEL-MIGRATION.md](VERCEL-MIGRATION.md) — hybrid status and full migration plan.
