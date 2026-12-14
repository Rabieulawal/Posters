# Security

This document describes what Hack Club Posters protects, how it authenticates
people, how it authorizes actions, and where the remaining risks are.

It is a description of the current implementation, not a claim that the app is
immune to every class of attack. The **Known limitations** section is part of the
contract; read it before treating the archive as high-assurance.

---

## 1. Assets and trust boundaries

### Assets

- Administrator accounts and the ability to publish, reject, delete and tag
  posters.
- Poster metadata and ownership in D1.
- Poster files in the Hack Club CDN.
- The Hack Club CDN API key, which can upload and delete files for the CDN
  account.
- Hack Club Auth client credentials.
- User sessions and CSRF tokens.
- The audit log.

### Trust boundaries

```text
Untrusted browser
  │  cookies, headers, bodies, filenames, image bytes
  ▼
Cloudflare edge / Worker  ── trusted application code
  │
  ├── D1                  ── trusted storage
  ├── Hack Club Auth      ── trusted identity provider (over HTTPS)
  └── Hack Club CDN       ── trusted storage provider (over HTTPS)
```

Everything from the browser is untrusted, including:

- `Origin`, `Cookie`, `Content-Type`, `Content-Length` and `X-CSRF-Token`;
- multipart field names and values;
- filenames, MIME types and image bytes;
- query parameters, ids and JSON fields;
- the `next` path on the login URL.

Configuration from `wrangler.jsonc`, `.dev.vars` or Worker secrets is trusted,
but values are still validated (for example `SESSION_SECRET` length and numeric
limits).

---

## 2. Authentication

The app uses **Hack Club Auth (HCA)** as an OIDC authorization-code provider.

### Login initiation

`GET /auth/login`:

1. Requires `HCA_CLIENT_ID` and `HCA_CLIENT_SECRET`; otherwise fails closed with
   `503 auth_not_configured`.
2. Fetches `/.well-known/openid-configuration` from the configured issuer and
   verifies the document's `issuer` matches. Endpoints must be HTTPS.
3. Generates a 32-byte random `state` and a 32-byte random `nonce`.
4. Stores `state`, `nonce`, the validated post-login path and a 10-minute expiry
   in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie.
5. HMAC-SHA256 signs the cookie payload with `SESSION_SECRET`.
6. Redirects to HCA with `response_type=code`, `scope=openid profile email`, the
   configured client id, the exact callback URI and the state/nonce.

The app is a confidential client: the token exchange uses the client secret on
the server. It does not use PKCE, which is acceptable for a confidential server
client but would be required for a public client.

### Callback validation

`GET /auth/callback`:

1. Rejects an HCA `error` parameter (`oauth_denied`).
2. Requires `code` and `state`.
3. Reads the OAuth cookie and verifies its HMAC signature in constant time.
4. Parses the payload and checks the expiry.
5. Compares the returned `state` with the stored state in constant time.
6. Exchanges the code at the HCA token endpoint over HTTPS with the client id,
   client secret, exact redirect URI and `grant_type=authorization_code`.
7. Requires an `id_token` in the response.

A missing cookie, bad signature, expired transaction or mismatched state all
fail closed. The callback clears the OAuth cookie in every case.

### ID token validation

The ID token must be a three-part JWT. The app:

- accepts **RS256 only**;
- selects the signing key by `kid` from the HCA JWKS, or the single RSA key if
  no `kid` is present;
- imports the RSA JWK and verifies the signature with Web Crypto;
- refreshes the JWKS once if signature verification fails, to tolerate key
  rotation;
- validates `iss` exactly against the discovery issuer;
- validates `aud` contains `HCA_CLIENT_ID`;
- validates `exp` and `iat` with a 60-second clock tolerance;
- validates `nbf` when present;
- validates `nonce` when the provider returns it;
- requires `sub` to match `^ident![\w-]{1,128}$`.

HCA does not currently list `nonce` in `claims_supported`, so the app checks it
when present and cannot check it when absent. This is documented in
[worker/jwt.ts](../worker/jwt.ts).

The access token is never stored. Only the identity id, display name, verified
email and sessions are persisted.

### User upsert and bootstrap

The identity id (`sub`) is the primary key. Display names are sanitized and
truncated to 80 characters. A later token without a name does not erase an
existing name.

The `email` scope is requested only to support administrator promotion by
email. The email is stored lowercased and only when the ID token marks it as
verified; an unverified or malformed email is ignored. Email lookup is an
administrator-only shortcut that resolves to a stored identity id — it is not
used for authentication, and the identity id remains the administrator key.

The first administrator is bootstrapped only when:

- `INITIAL_ADMIN_ID` equals the signing-in identity, or
  `INITIAL_ADMIN_EMAIL` equals the signing-in **verified** email; and
- no administrator exists.

The SQL is a single conditional insert, so concurrent callbacks cannot create
multiple initial administrators. Bootstrap by email cannot run for an unverified
email because the comparison uses the stored verified value. Remove the secret
after confirming the first administrator.

Pending email invitations are separate from bootstrap. They are created only by
an authenticated administrator through `POST /api/admin/admins`, are keyed by a
normalized email, and are consumed only when the same normalized email arrives
as a verified claim during sign-in. An unverified email neither matches nor
consumes an invitation. Cancelling an invitation deletes the row and writes an
audit entry.

---

## 3. Sessions

| Control | Implementation |
| --- | --- |
| Token generation | 32 random bytes from `crypto.getRandomValues`, base64url |
| Storage | SHA-256 hex of the token in `sessions.id_hash` |
| Cookie | `__Host-posters_session` on HTTPS; `posters_session` on HTTP |
| Flags | `HttpOnly`, `Secure` on HTTPS, `SameSite=Lax`, `Path=/` |
| Expiry | `SESSION_TTL_DAYS`, bounded to 1–365, default 30 |
| Revocation | `POST /api/auth/logout` deletes the row and clears the cookie |
| Rotation | A successful sign-in revokes the browser's existing session |
| Expired cleanup | Deletes `expires_at <= now` during sign-in |
| CSRF | Derived per session; hash stored; checked on mutations |

`__Host-` requires HTTPS, `Path=/` and no `Domain` attribute. The app does not set
`Domain`, so the cookie is scoped to the exact host. On local HTTP it falls back
to a non-prefixed cookie because browsers reject `Secure` cookies on HTTP.

The session lookup requires both a live row and a matching CSRF hash. A stolen
session token alone is not enough to perform a mutation without the derived
CSRF token, which is only returned by `GET /api/session` to the cookie holder.

### CSRF

Every authenticated mutation requires:

```http
Origin: <exact APP_BASE_URL>
X-CSRF-Token: <token from GET /api/session>
```

The server:

1. Requires an `Origin` header.
2. Compares it to `APP_BASE_URL` exactly; it does **not** derive the origin from
   the request `Host`.
3. Re-derives the CSRF token from the session cookie and compares hashes in
   constant time.

`SameSite=Lax` blocks most cross-site cookie sends, and the origin check blocks
cross-site form posts that would otherwise be allowed. The CSRF header is an
additional layer for same-site but cross-origin cases.

### Logout

Logout requires the origin header and, when a session exists, a valid CSRF token.
It deletes the session row and clears the cookie. A missing session still
returns `204`.

---

## 4. Authorization

### Roles

| Role | Source | Powers |
| --- | --- | --- |
| Visitor | none | Read approved posters, tags, downloads, session state |
| User | `users` row + session | Upload, read own submissions |
| Administrator | `admins` row + session | Queue, approve/reject, delete, tags, admins, quota, audit |

Roles are never accepted from the client. The `isAdmin` flag in `GET /api/session`
is computed from D1 on each request.

### Guards

- `requireAuth` — valid, unexpired session.
- `requireAdmin` — valid session plus an `admins` row.
- `guardMutation` — origin + session + CSRF.
- `guardAdminMutation` — `guardMutation` + administrator.

### Additional rules

- An approved poster must have at least one tag.
- Deleting a tag is refused if it would leave an approved poster untagged.
- Removing the last administrator is refused; the SQL repeats the guard.
- Administrators can be promoted by identity id before their first sign-in, or
  by verified email through a pending invitation. Their profile is filled in
  later.
- A user's submission lookup returns `404` for someone else's poster, not `403`,
  to avoid confirming ids.

Direct SQL access to D1 bypasses these checks. Treat database credentials as
administrator credentials.

---

## 5. Upload security

### Accepted formats

Only JPEG, PNG and WebP are accepted. Detection uses magic bytes, not the
filename or the browser-provided MIME type:

- PNG signature `89 50 4E 47 0D 0A 1A 0A`;
- JPEG SOI `FF D8 FF`, with a start-of-frame dimension scan;
- WebP `RIFF....WEBP`, with VP8/VP8L/VP8X dimension parsing.

SVG, HTML, GIF and arbitrary binaries are rejected. Dimensions must be positive
and at most 20,000 × 20,000.

### Size and quota

- Per-file limit: `MAX_UPLOAD_BYTES`, default 8 MiB, bounded 64 KiB–100 MiB.
- Early `Content-Length` check rejects oversized bodies before parsing.
- Hourly limit: `MAX_UPLOADS_PER_HOUR`, default 10.
- Pending limit: `MAX_PENDING_PER_USER`, default 10.
- Limits are database counts, not in-memory counters, so they work across
  isolates and deployments.

### Filenames

The original name is stripped of path components, normalized, reduced to ASCII
`A-Za-z0-9 ._-`, trimmed, collapsed and truncated to 80 characters. The
extension is replaced with the detected format. The CDN receives the sanitized
name.

### Storage and orphan cleanup

The CDN API key stays server-side. The upload response is validated:

- `id` is a non-empty string of at most 200 characters;
- `url` is HTTPS;
- host matches `CDN_BASE_URL`;
- port is empty or 443;
- path equals `/<id>` or starts with `/<id>/`.

If the D1 insert fails after a successful CDN upload, the Worker deletes the
uploaded object. If that cleanup also fails, it logs the upload id and the
poster is not created, but the CDN object may remain as an orphan. There is no
background reconciler; an operator must remove it with the CDN API.

### Residual image risk

The app does **not** re-encode images, strip EXIF/metadata, decode with a
sandboxed image library, or run malware scanning. Magic-byte checks prevent
obvious content-type spoofing, but a crafted file that is both a valid image and
another format is a residual risk. Posters are served with
`Content-Type: image/*`, `nosniff`, and (for downloads)
`Content-Disposition: attachment`, which reduces browser interpretation risk.

If the archive accepts untrusted artwork at scale, add server-side re-encoding
and an image sanitizer.

---

## 6. SSRF and CDN URL handling

Downloads never accept a URL from the client. They use the stored `cdn_url`,
which was validated at upload time, and validate it again:

- HTTPS only;
- exact CDN hostname;
- port 443;
- path under the stored upload id.

If validation fails, the Worker logs `download_blocked_unexpected_url` and
returns an error without fetching. This prevents a corrupted database row or a
provider response from turning the download endpoint into an open proxy.

Uploads also validate the provider-returned URL before storing it.

---

## 7. XSS and content security

- React escapes user text by default. The frontend has no
  `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `document.write`.
- Canonical values are rendered as text, not HTML.
- The CSP restricts scripts to same-origin:
  `script-src 'self'`; no inline scripts, no third-party script origins.
- Styles allow `'unsafe-inline'` because the design system and React style
  attributes rely on it. This is a deliberate trade-off.
- `frame-ancestors 'none'` and `X-Frame-Options: DENY` prevent framing.
- `img-src` allows `self`, `blob:` and the Hack Club CDN/asset hosts; poster
  images are loaded from the CDN.
- `connect-src 'self'` means the frontend cannot send API data to third parties.
- `form-action 'self'` blocks cross-origin form submissions.
- `base-uri 'self'` blocks `<base>` injection.

Headers are defined in [public/_headers](../public/_headers) for Cloudflare and
[vercel.json](../vercel.json) for Vercel. API responses also set
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
`X-Frame-Options: DENY` and `Cross-Origin-Resource-Policy: same-origin` where
appropriate.

HSTS is not set by the application. Cloudflare and Vercel may add it at the edge,
but do not assume it; consider an explicit HSTS header after the final domain is
stable.

---

## 8. Secrets

| Secret | Used by | Notes |
| --- | --- | --- |
| `HCA_CLIENT_SECRET` | Worker | Token exchange; never sent to the browser |
| `CDN_API_KEY` | Worker | Upload, delete, quota; account-wide bearer key |
| `SESSION_SECRET` | Worker | OAuth state signing and CSRF derivation; minimum 16 characters |
| `INITIAL_ADMIN_ID` | Worker | One-time bootstrap; remove after use |
| `HCA_CLIENT_ID` | Worker + redirect | Public identifier, but stored as a secret for convenience |

Handling rules:

- Local secrets live in `.dev.vars`, which is gitignored.
- Production secrets live in Worker secrets (`wrangler secret put`) or Vercel
  environment variables; never in source.
- `.vercelignore` excludes `.dev.vars`, `.env*`, `dist`, `.wrangler` and
  `.vercel` from Vercel uploads.
- Do not print secret values in logs. Worker logs include error codes and ids,
  not tokens or keys.
- Rotating `SESSION_SECRET` invalidates all OAuth transactions and all existing
  sessions. Rotating `CDN_API_KEY` requires updating the Worker secret and
  redeploying/restarting; existing CDN objects remain.
- Compromising `CDN_API_KEY` gives access to the CDN account's uploads, not the
  admin panel. Treat it as sensitive.
- Compromising the D1 credentials gives full metadata and admin-role control.

The Vercel CLI stores its own session outside the repository. The project's
`.vercel/project.json` contains only project and team ids, not a token.

---

## 9. Audit logging

Administrative actions write to `admin_audit_log`:

- `admin.bootstrap`, `admin.add`, `admin.remove`
- `poster.approve`, `poster.reject`, `poster.delete`
- `poster.tags.update`
- `poster.cdn_cleanup_failed`, `poster.cdn_cleanup_retry`
- `tag.create`, `tag.rename`, `tag.delete`

Entries include the actor identity id, action, target type/id, optional JSON
details and a timestamp. The admin audit view reads the newest 1–100 entries.

The log is append-only in the application, but it is **not** tamper-evident:
anyone with D1 write access can edit or delete rows. Export it if you need an
independent record.

---

## 10. Abuse and availability

- Upload quotas are per-user and database-backed.
- Public reads are not rate-limited.
- There is no per-IP limiter, CAPTCHA or WAF rule in the application.
- A signed-in user can create up to the hourly limit of pending posters; the
  pending limit caps the backlog.
- Admin endpoints are authenticated; there is no separate admin hostname.
- The CDN has its own quota and rate limits; upload failures are mapped to safe
  API errors.

If the site is targeted, add edge rate limiting (Cloudflare WAF or Vercel
Firewall), per-IP limits and alerting on upload volume. Do not add in-memory
counters; they do not work reliably across isolates or serverless instances.

---

## 11. Known limitations

1. **No image re-encoding or malware scan.** See §5.
2. **No MFA in the app.** It inherits whatever HCA enforces.
3. **No independent audit storage.** D1 write access can alter audit rows.
4. **CDN key is account-wide.** There is no per-upload scoped token.
5. **`style-src 'unsafe-inline'`** is required by the current styling approach.
6. **No HSTS header** is set by the app.
7. **No per-IP rate limiting.**
8. **The Vercel hybrid keeps a public Worker URL.** Requests sent directly to
   the Worker can read public data; mutations fail the origin check because
   `APP_BASE_URL` is the Vercel origin. Do not treat the Worker URL as a secret.
9. **Preview deployments** may be protected by Vercel Authentication. That is an
   access control, not an application security boundary.
10. **No CSRF token rotation on privilege change.** The token is derived from the
    session; promoting a user to admin does not rotate the session. The next
    request reads the current role from D1.

---

## 12. Incident checklist

If a secret is exposed:

1. Rotate `SESSION_SECRET` (invalidates all sessions), then `CDN_API_KEY`, then
   the HCA client secret in the provider dashboard.
2. Update Worker secrets and redeploy.
3. Review `admin_audit_log` for unexpected admin or moderation actions.
4. Review CDN uploads and quota for unknown files.
5. Check Vercel and Cloudflare deployment history for unauthorized changes.
6. If D1 may be compromised, export the database before changing anything and
   preserve logs.

If a malicious poster is reported:

1. Reject or soft-delete it from the admin console.
2. Confirm CDN cleanup succeeded; retry if `failed`.
3. Preserve the audit entry and the CDN upload id.
4. If the file is still reachable, delete it directly through the CDN API.

---

## 13. Related documents

- [ARCHITECTURE.md](ARCHITECTURE.md) — request flows and trust boundaries.
- [API.md](API.md) — CSRF, origin and error contracts.
- [DATABASE.md](DATABASE.md) — session and audit storage.
- [OPERATIONS.md](OPERATIONS.md) — rotation and incident runbooks.
