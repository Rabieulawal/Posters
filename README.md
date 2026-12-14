# Hack Club Posters

A community archive of posters from Hack Club programs and events. Visitors can
browse approved posters, filter by tag, open a poster and download the original.
Hack Clubbers sign in with Hack Club Auth to submit posters. Administrators
review submissions, assign tags, manage the archive and monitor CDN storage.

The application is one Cloudflare Worker that serves the React frontend and the
API on the same origin. Metadata lives in Cloudflare D1. Poster files live in
the Hack Club CDN. There is no R2 bucket and no separate Node.js server.

- Production URL: `https://posters.hackclub.com`
- Current live preview: `https://poster-five-ecru.vercel.app` — Vercel serves
  the frontend and proxies `/api` and `/auth` to the Worker.
- Stack: React + TypeScript + Vite, Cloudflare Workers Static Assets, D1,
  Hack Club Auth (OIDC), Hack Club CDN.

> **New to the project?** The [complete setup guide](docs/SETUP.md) walks
> through every account, credential, migration and deployment step. This README
> is the project overview and reference.
>
> **Going deeper?** The [documentation index](docs/README.md) links the
> architecture, API reference, database, security, testing and operations
> guides.

## Contents

- [Complete setup guide](docs/SETUP.md)
- [Documentation index](docs/README.md)
- [What is included](#what-is-included)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Local development](#local-development)
- [Configuration](#configuration)
- [Hack Club Auth setup](#hack-club-auth-setup)
- [Hack Club CDN setup](#hack-club-cdn-setup)
- [Database](#database)
- [First administrator](#first-administrator)
- [Production deployment](#production-deployment)
- [API](#api)
- [Security notes](#security-notes)
- [Failure handling](#failure-handling)
- [CDN account migration](#cdn-account-migration)
- [Tests](#tests)
- [Project structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)

## What is included

- Public gallery of approved posters, newest first, with cursor pagination.
- One filter: tags. No search, categories, likes, comments or feeds.
- Poster detail pages with a download of the original file.
- Hack Club Auth sign-in with OIDC, one-time state, nonce and ID token checks.
- Server-side sessions with hashed tokens, `__Host-` cookies and CSRF tokens.
- Uploads with byte-level image checks, size limits, per-user rate limits and
  server-side CDN uploads.
- Personal submissions page with pending, approved and rejected states.
- Admin review queue, approve and reject with a reason, tag assignment.
- Tag creation, renaming and deletion.
- Published poster management, soft deletion and CDN cleanup retries.
- Administrator management by identity id or verified email, including pending
  email invitations, with last-admin protection.
- CDN quota display from `GET /api/v4/me`.
- Administrative audit log.
- D1 migrations, automated tests and a deployment configuration.

## Architecture

```text
Visitor / Hack Clubber
        |
        v
posters.hackclub.com
        |
Cloudflare Worker (one origin)
  |-- Static Assets: React SPA
  |-- /api/* and /auth/*: Worker routes
  |-- D1 binding: DB
  |-- Hack Club Auth: OIDC sign-in
  |-- Hack Club CDN: poster files
```

The Worker holds every secret. The browser never sees the CDN API key or the
HCA client secret. Public API responses never include pending or rejected
posters. Pending CDN URLs are only returned to their owner and to administrators.

## Requirements

- Node.js 20 or newer. Node 24 was used for development.
- npm.
- A Cloudflare account with Workers and D1 enabled.
- A Hack Club account, with developer mode enabled in Hack Club Auth, and an
  OAuth application created at <https://auth.hackclub.com/developer/apps>.
- A Hack Club CDN account and API key.
- Access to the `hackclub.com` DNS zone for the production custom domain. This
  is only needed for `posters.hackclub.com`; a `workers.dev` URL works without it.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars
# Fill in the HCA and CDN values in .dev.vars.
npm run db:migrate:local
npm run dev
```

Open <http://localhost:3000>. See the [complete setup guide](docs/SETUP.md) if
`npm install`, migrations or sign-in need more detail.

The gallery, tag filter and poster pages work without credentials. Sign-in and
uploads need a real HCA application and CDN key. Without them, the app shows
clear configuration errors instead of pretending to work.

Local scripts:

| Command | Purpose |
|---|---|
| `npm run dev` | Vite dev server with the Worker and local D1 |
| `npm run build` | Typecheck and build the client and Worker |
| `npm run preview` | Run the built app locally in the Workers runtime |
| `npm run typecheck` | TypeScript only |
| `npm test` | Automated tests |
| `npm run db:migrate:local` | Apply migrations to local D1 |
| `npm run db:migrate:remote` | Apply migrations to production D1 |
| `npm run db:create` | Create the production D1 database |
| `npm run deploy` | Build and deploy with Wrangler |

Local D1 data lives in `.wrangler/state`. It is separate from production D1.
Never point local tests at the remote database.

The Cloudflare Vite plugin copies `.dev.vars` into `dist/posters` so that
`npm run preview` can use the local secrets. Keep `dist` gitignored and do not
publish or upload that folder as a static site; `wrangler deploy` does not send
`.dev.vars` to Cloudflare.

## Configuration

`wrangler.jsonc` contains the D1 binding, the production origin and the public
limits. Secrets belong in `.dev.vars` for local development and in Worker
secrets for production.

| Name | Type | Purpose |
|---|---|---|
| `DB` | D1 binding | Database connection |
| `HCA_CLIENT_ID` | Variable or secret | Hack Club Auth OAuth client id |
| `HCA_CLIENT_SECRET` | Secret | Hack Club Auth OAuth client secret |
| `CDN_API_KEY` | Secret | Hack Club CDN API key |
| `SESSION_SECRET` | Secret | HMAC key for OAuth state and CSRF tokens |
| `INITIAL_ADMIN_ID` | Temporary secret | One-time first administrator bootstrap by identity id |
| `INITIAL_ADMIN_EMAIL` | Temporary secret | One-time first administrator bootstrap by verified email |
| `APP_BASE_URL` | Variable | Canonical public origin, used for OAuth and origin checks |
| `MAX_UPLOAD_BYTES` | Variable | Upload limit in bytes, default `8388608` (8 MiB) |
| `SESSION_TTL_DAYS` | Variable | Session lifetime, default `30` |
| `MAX_UPLOADS_PER_HOUR` | Variable | Per-user upload limit, default `10` |
| `MAX_PENDING_PER_USER` | Variable | Pending submissions per user, default `10` |
| `CDN_BASE_URL` | Variable | CDN origin, default `https://cdn.hackclub.com` |
| `HCA_ISSUER` | Variable | OIDC issuer, default `https://auth.hackclub.com` |

`APP_BASE_URL` must match the origin the browser uses. If it does not, OAuth
redirects fail and state-changing requests return `403 origin_mismatch`. The
production default is `https://posters.hackclub.com`. Local development
overrides it with `http://localhost:3000` in `.dev.vars`.

Generate `SESSION_SECRET` with a cryptographically secure random source:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# or: openssl rand -base64 32
```

Never commit `.dev.vars`. It is in `.gitignore`.

## Hack Club Auth setup

This is the summary. The click-by-click version is in
[docs/SETUP.md](docs/SETUP.md#part-2--set-up-hack-club-auth).

### 1. Create the OAuth application

1. Sign in at <https://auth.hackclub.com>.
2. Turn on developer mode at <https://auth.hackclub.com/identity/edit>.
3. Open <https://auth.hackclub.com/developer/apps> and click **app me up!**
   (or open <https://auth.hackclub.com/developer/apps/new>).
4. Name the app `Hack Club Posters`.
5. Add both redirect URIs exactly:
   - `http://localhost:3000/auth/callback`
   - `https://posters.hackclub.com/auth/callback`
6. If the form asks for scopes, enter `openid profile email`.
7. Create the app, then copy the client id and client secret.

The redirect URI must exactly equal `APP_BASE_URL + /auth/callback`. Scheme,
host, port and path all matter.

### 2. Configure the Worker

Local development, in `.dev.vars`:

```dotenv
HCA_CLIENT_ID="your_client_id"
HCA_CLIENT_SECRET="your_client_secret"
```

Production:

```bash
npx wrangler secret put HCA_CLIENT_ID
npx wrangler secret put HCA_CLIENT_SECRET
```

The client id is not sensitive, but keeping it in Worker secrets means every
deployment-specific value lives in Cloudflare instead of git. It can also be set
in the `vars` block in `wrangler.jsonc`; the Worker reads it either way.

Restart `npm run dev` after changing `.dev.vars`.

The app requests `openid profile email`. It does not request phone, birthday,
address or Slack data. The HCA identity id (`sub`, for example `ident!abc123`)
is the primary user key. Names can change; the identity id does not. The
verified email claim is stored so an administrator can promote a signed-in
person by email instead of typing their identity id.

The sign-in flow:

1. `GET /auth/login` creates a random state and nonce. It stores them in a
   short-lived, signed, `HttpOnly` cookie and redirects to the authorization
   endpoint from the OIDC discovery document.
2. HCA redirects to `/auth/callback` with a code and state.
3. The Worker checks the state, exchanges the code at the token endpoint with
   `application/x-www-form-urlencoded`, and validates the ID token:
   RS256 signature from the JWKS, issuer, audience, expiry, issue time and the
   nonce when HCA includes it.
4. The Worker creates or updates the user row and creates a new session. Any
   previous session in that browser is revoked.
5. The access token is not stored. All identity data comes from the validated
   ID token.

HCA does not list `nonce` in `claims_supported`, so the app sends a nonce and
validates it when the claim is present. It does not fail a token that omits it.

New HCA applications start at the `community_untrusted` trust level. Users see
a warning on the consent screen until the app is promoted. Ask Hack Club Auth
staff about promotion after the integration is tested.

### Finding your identity id

HCA puts the stable identity id in the OIDC `sub` claim, for example
`ident!abc123`. It is the primary user key; email addresses are not.

After signing in once, read it from D1:

```bash
npx wrangler d1 execute DB --local --command \
  "SELECT identity_id, display_name FROM users ORDER BY created_at;"
```

For production use `--remote` instead of `--local`. You need this value for
`INITIAL_ADMIN_ID`. After bootstrap, the Admins tab also accepts a person's
verified email, provided they have signed in at least once so the email is
stored.

### Sessions and CSRF

- The session token is 32 random bytes, base64url encoded.
- D1 stores only its SHA-256 hash.
- The cookie is `__Host-posters_session` on HTTPS: `HttpOnly`, `Secure`,
  `SameSite=Lax`, `Path=/`, no `Domain`. Local HTTP development uses
  `posters_session` because browsers reject `__Host-` cookies without HTTPS.
- The CSRF token is derived with HMAC-SHA256 from `SESSION_SECRET` and the
  session token. D1 stores its hash. `/api/session` returns the token to the
  signed-in browser, and the client sends it in `X-CSRF-Token`.
- Every state-changing request must have a matching `Origin` and a valid CSRF
  token. The browser never stores session tokens in local or session storage.

## Hack Club CDN setup

1. Open <https://cdn.hackclub.com/api_keys>.
2. Create an API key and copy it immediately. Keys are shown once.
3. Set it as `CDN_API_KEY` in `.dev.vars` or as a Worker secret.

The Worker uses these documented endpoints:

| Method | Endpoint | Use |
|---|---|---|
| `POST` | `/api/v4/upload` | Upload a poster as `multipart/form-data` in the `file` field |
| `DELETE` | `/api/v4/upload/:id` | Delete the original when an administrator deletes a poster |
| `GET` | `/api/v4/me` | Read `storage_used`, `storage_limit` and `quota_tier` |

The API key stays in the Worker. The browser only receives the resulting public
CDN URL for approved posters, or for the owner's own pending submissions.

The published quota tiers are:

| Tier | Maximum file size | Total storage |
|---|---:|---:|
| Unverified | 10 MB | 50 MB |
| Verified | 100 MB | 50 GB |
| Unlimited | 500 MB | 300 GB |

These values depend on the account. The app does not hardcode them. It reads the
real limits from `/api/v4/me` and shows them in the admin Storage tab. The
default upload limit is 8 MiB and can be changed with `MAX_UPLOAD_BYTES`.

CDN files are public to anyone who has the URL. Pending posters are unlisted,
not private. Do not describe them as private to users.

## Database

Create the production database:

```bash
npm run db:create
```

Wrangler prints a `database_id`. Replace the placeholder in `wrangler.jsonc`:

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "posters-db",
    "database_id": "YOUR_DATABASE_ID",
    "migrations_dir": "migrations"
  }
]
```

Apply migrations:

```bash
npm run db:migrate:local    # local development
npm run db:migrate:remote   # production
```

Tables:

- `users`: HCA identity id, display name, verified email, timestamps.
- `sessions`: hashed session id, identity, hashed CSRF token, expiry.
- `admins`: administrator identity ids. No foreign key to `users`, so a person
  can be promoted before their first sign-in.
- `admin_invites`: pending administrator invitations keyed by verified email.
  Consumed automatically on the first sign-in with that verified email.
- `posters`: metadata, CDN id and URL, status, review fields, soft deletion and
  CDN cleanup status.
- `tags`: name and unique slug.
- `poster_tags`: many-to-many poster/tag links.
- `admin_audit_log`: actor, action, target and JSON details.

Poster statuses are `pending`, `approved` and `rejected`. Deleted posters keep
their row with `deleted_at` set. Public queries always require
`status = 'approved' AND deleted_at IS NULL`.

All user values use prepared statements. Foreign keys and unique constraints are
declared in `migrations/0001_init.sql`.

## First administrator

Administrators can add other administrators, but the first one needs a secure
bootstrap.

1. Sign in to the app once with your Hack Club account, then find your identity
   id in D1:

   ```bash
   npx wrangler d1 execute DB --remote --command \
     "SELECT identity_id, display_name FROM users ORDER BY created_at;"
   ```

2. Set a temporary Worker secret with that exact id:

   ```bash
   npx wrangler secret put INITIAL_ADMIN_ID
   # enter: ident!your_identity_id
   ```

3. Sign out and sign in again. The bootstrap runs during the OAuth callback.
4. The Worker creates the admin row only when the `admins` table is empty and
   the signed-in identity matches the secret. The insert is a single atomic SQL
   statement, so repeated or concurrent requests are safe.
5. Open `/admin` and confirm that you have access.
6. Remove the secret:

   ```bash
   npx wrangler secret delete INITIAL_ADMIN_ID
   ```

For local development, put `INITIAL_ADMIN_ID` in `.dev.vars` and sign in with
that identity.

### Bootstrap by email instead

If you would rather not look up an identity id, use the verified email on your
Hack Club account. The email must be verified by HCA, and this only works while
the `admins` table is empty.

```bash
npx wrangler secret put INITIAL_ADMIN_EMAIL
# enter: you@example.com
```

Sign out and sign in again, then remove the secret. The sign-in still has to
happen: the Worker cannot create an administrator for an email it has never seen
unless the email is also left as a pending invitation through the Admins tab.
`INITIAL_ADMIN_EMAIL` is the email equivalent of `INITIAL_ADMIN_ID`; either or
both may be set.

### Adding people by email later

Once at least one administrator exists, the Admins tab accepts either an
identity id or a verified email:

- If the email belongs to someone who has signed in, they are promoted
  immediately.
- If not, the app stores a pending invitation. The person becomes an
  administrator the next time they sign in and HCA returns that verified email.
- Pending invitations are listed in the Admins tab and can be cancelled there.

Alternative: insert the first administrator directly. Use this only if you
prefer not to use the secret.

```bash
npx wrangler d1 execute DB --remote --command \
  "INSERT INTO admins (identity_id, added_by, created_at) VALUES ('ident!your_identity_id', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
```

The last administrator cannot be removed. A normal user cannot promote
themselves: every admin endpoint checks the `admins` table on the server.

## Production deployment

The full walkthrough, including the custom domain, is in
[docs/SETUP.md](docs/SETUP.md#part-7--deploy-to-production). The steps below
assume `https://posters.hackclub.com`; if you use a `workers.dev` URL, set
`APP_BASE_URL` and the HCA callback to that origin and skip the custom-domain
step.

1. Create the production D1 database and put its id in `wrangler.jsonc`.
2. Apply migrations to production:

   ```bash
   npm run db:migrate:remote
   ```

3. Check `APP_BASE_URL` in `wrangler.jsonc`. It must be the exact public origin.
   Register the exact production callback URI in the HCA application:
   `https://posters.hackclub.com/auth/callback`.
4. Deploy once:

   ```bash
   npm run deploy
   ```

5. Set the Worker secrets. Each `wrangler secret put` creates and deploys a new
   Worker version immediately:

   ```bash
   npx wrangler secret put HCA_CLIENT_ID
   npx wrangler secret put HCA_CLIENT_SECRET
   npx wrangler secret put CDN_API_KEY
   npx wrangler secret put SESSION_SECRET
   ```

6. Attach the custom domain. Uncomment the route in `wrangler.jsonc`:

   ```jsonc
   "routes": [{ "pattern": "posters.hackclub.com", "custom_domain": true }]
   ```

   The domain must be in the same Cloudflare account, and the deployer needs
   access to the `hackclub.com` zone. Deploy again after uncommenting. If you
   deploy to `workers.dev` instead, skip this step.

7. Sign in once at the origin in `APP_BASE_URL` and create the first
   administrator with `INITIAL_ADMIN_ID` or `INITIAL_ADMIN_EMAIL`, as described
   in [First administrator](#first-administrator). Remove the secret afterwards.

8. Verify:
   - `https://posters.hackclub.com/api/posters` returns JSON.
   - Sign-in returns to `/` and the navigation shows your name.
   - An upload creates a pending row and a CDN file.
   - An admin can approve it with a tag, and it appears in the gallery.
   - The download route returns an attachment.
   - The Storage tab shows the CDN quota.

If you deploy to `workers.dev` first, change `APP_BASE_URL` to that URL and add
its callback URI to the HCA application. Change both back for production.

Do not publish the `dist` folder as a static site. Deploy with Wrangler so the
Worker, D1 binding and secrets are configured. The build output is gitignored.

## API

All responses are JSON. Errors use:

```json
{ "error": { "code": "not_authenticated", "message": "Sign in with Hack Club to continue." } }
```

### Public

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/session` | Current session, CSRF token, admin flag, upload limit |
| `GET` | `/api/tags` | Tags with approved poster counts |
| `GET` | `/api/posters?tag=slug&cursor=...&limit=24` | Approved posters, newest first |
| `GET` | `/api/posters/:id` | One approved poster |
| `GET` | `/api/posters/:id/download` | Original file as an attachment |

### Authentication

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/auth/login?next=/path` | Start HCA sign-in |
| `GET` | `/auth/callback` | OAuth callback |
| `POST` | `/api/auth/logout` | End the session |

### Signed-in users

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/posters` | Submit a poster (`multipart/form-data`) |
| `GET` | `/api/my-submissions` | Own submissions, including pending and rejected |
| `GET` | `/api/my-submissions/:id` | One own submission |

Upload fields: `file`, `title` (required, up to 120 characters), `description`
(optional, up to 2000), `altText` (optional, up to 500) and `rightsConfirmed`
(`true`). Tags cannot be chosen by users.

### Administrators

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/admin/posters?status=pending` | Moderation queue; also `approved`, `rejected`, `deleted`, `all` |
| `GET` | `/api/admin/posters/:id` | Inspect any poster |
| `POST` | `/api/admin/posters/:id/approve` | Approve, with `{ "tagIds": [...] }` |
| `POST` | `/api/admin/posters/:id/reject` | Reject, with `{ "reason": "..." }` |
| `DELETE` | `/api/admin/posters/:id` | Soft delete and try CDN cleanup |
| `PUT` | `/api/admin/posters/:id/tags` | Replace tags, with `{ "tagIds": [...] }` |
| `POST` | `/api/admin/posters/:id/cdn-cleanup` | Retry a failed CDN deletion |
| `GET` | `/api/admin/tags` | All tags with counts |
| `POST` | `/api/admin/tags` | Create a tag, with `{ "name": "..." }` |
| `PATCH` | `/api/admin/tags/:id` | Rename a tag, with `{ "name": "..." }` |
| `DELETE` | `/api/admin/tags/:id` | Delete a tag; poster rows stay. Refused if it is an approved poster's only tag |
| `GET` | `/api/admin/admins` | List administrators |
| `POST` | `/api/admin/admins` | Add by `{ "identityId": "ident!..." }` or invite by `{ "email": "..." }` |
| `DELETE` | `/api/admin/admins/:identityId` | Remove an administrator |
| `DELETE` | `/api/admin/invites/:email` | Cancel a pending email invitation |
| `GET` | `/api/admin/cdn-quota` | CDN account quota |
| `GET` | `/api/admin/audit?limit=30` | Recent audit entries |

An approved poster must have at least one tag. A tag that is the only tag on an
approved poster cannot be deleted until those posters are assigned another tag;
deleting any other tag removes its links but keeps the posters.

An email entered in the administrator form is resolved through stored verified
emails. If the person has signed in, they are promoted immediately. If not, the
email is saved as a pending invitation and applied on their first sign-in. The
lookup uses HCA's verified `email` claim; unverified emails are ignored.

## Security notes

- HCA identity ids come only from validated ID tokens. The frontend cannot set
  a creator or an admin role.
- OAuth state is random, signed, bound to a short-lived cookie and checked with
  a constant-time comparison. The nonce is checked when present.
- ID tokens use RS256 and the official JWKS from OIDC discovery. Issuer,
  audience, expiry, issue time and subject format are checked.
- Sessions are opaque, hashed in D1 and rotated on sign-in. Logout deletes the
  row and clears the cookie.
- CSRF tokens are session-bound. Origin checks apply to every mutation.
- Uploads are checked by file signature, not by filename or browser MIME type.
  Only JPEG, PNG and WebP are accepted. SVG and HTML are rejected.
- Filenames are sanitized and the extension is forced to the detected type.
- CDN URLs are restricted to the configured CDN host and the upload id.
- The download route only fetches the stored URL of an approved poster. It is
  not a general URL proxy.
- The CDN key and HCA secret are Worker secrets. They never reach the browser.
- API responses use `no-store` unless they are public. Public gallery and tag
  responses must revalidate, and download responses are not cached, so
  approvals, tag changes and deletions appear immediately. Poster images are
  cached by the CDN.
- Static assets send a Content Security Policy, `nosniff`, frame denial and a
  strict referrer policy. API responses send `nosniff` and no-referrer.
- Uploads have per-user hourly and pending limits.
- Administrative actions are recorded in `admin_audit_log`.

## Failure handling

- **CDN upload fails:** no poster row is created. The user gets a safe error and
  can retry.
- **CDN upload succeeds but the D1 insert fails:** the Worker tries to delete
  the new CDN object and logs a cleanup failure if that also fails.
- **Poster deletion:** the row is soft deleted first, so it disappears from the
  public site immediately. Then the Worker tries to delete the CDN object and
  records `deleted` or `failed`. Failed cleanups appear in the admin Storage tab
  with a retry button.
- **HCA is unavailable:** no new session is issued. The user sees a sign-in
  error. Existing sessions stay valid.
- **CDN quota is full:** the upload returns a friendly error. The real quota is
  visible to administrators.
- **A poster is not approved:** it is excluded from every public listing,
  detail and download route.

## CDN account migration

Changing `CDN_API_KEY` alone does not move existing files. To move to another
CDN account:

1. Keep the old key available during the migration.
2. Download every poster file from the old account.
3. Upload each file to the new account.
4. Record the new upload id and URL.
5. Update `cdn_upload_id` and `cdn_url` in D1 for each poster.
6. Verify that every approved poster still loads and downloads.
7. Delete the old files only after verification.
8. Remove the old key.

The CDN integration is isolated in `worker/cdn.ts`, and the CDN origin is
configurable with `CDN_BASE_URL`. A different provider needs an adapter with the
same upload, delete and quota functions.

## Tests

```bash
npm test
```

The suite uses a real SQLite database through a small D1 adapter (`sql.js`) and
mocked Hack Club Auth and CDN upstreams. It covers:

- Sign-in, state checks, audience checks, session expiry and logout.
- Upload authentication, real image bytes, size limits, CSRF and origin checks.
- Pending visibility, own-submission access and public exclusion.
- Admin bootstrap, approval, rejection, reviewing own posters and tag rules.
- Tag filtering, pagination, downloads and deletion.
- Failed CDN cleanup and retry.
- Tag CRUD, admin management by identity id or verified email, pending
  invitations, and last-admin protection.
- CDN quota failures and unexpected CDN URLs.
- Image signature and dimension parsing, filename sanitization, slugs, cursors
  and JWT claim checks.

The tests do not call the real Hack Club services. A real end-to-end check needs
your HCA application and CDN key.

## Project structure

```text
docs/SETUP.md                Complete setup and deployment guide
migrations/0001_init.sql     D1 schema and indexes
shared/types.ts              API types shared by the Worker and the client
worker/index.ts              Worker entry and route table
worker/routes/               Auth, public, user and admin handlers
worker/hca.ts                OIDC discovery, login, callback and user upsert
worker/jwt.ts                RS256 JWT checks
worker/session.ts            Sessions, cookies and CSRF
worker/cdn.ts                Hack Club CDN adapter
worker/images.ts             Image signature, dimensions and filenames
worker/posters.ts            Poster and tag queries and mappers
worker/audit.ts              Audit log helper
src/                         React app, pages and components
src/styles.css               Hack Club design tokens and layout
public/fonts/                Phantom Sans and Zarathustra (official package)
public/_headers              Static security and cache headers
test/                        Automated tests and fakes
wrangler.jsonc               Worker, assets, D1 and public configuration
```

## Troubleshooting

**The page is a blank white screen.** Use <http://localhost:3000> for local
development, not an old preview port. `npm run preview` serves the built files;
after a rebuild it can keep the previous `index.html`, which points at JS and
CSS filenames that no longer exist. Restart `npm run preview`, or use
`npm run dev`. Hard-refresh with `Ctrl+Shift+R` and check the browser console
for failed `/assets/index-*.js` requests.

**`redirect_uri` mismatch at HCA.** The callback in the HCA app must exactly
match `APP_BASE_URL + /auth/callback`, including scheme and port.

**`403 origin_mismatch`.** `APP_BASE_URL` does not match the browser origin.
Set it to the exact origin, including `https://` and no trailing slash.

**`403 csrf_failed`.** Reload the page so `/api/session` returns a fresh CSRF
token. A stale tab after a sign-in can hold an old token.

**Sign-in cookie is missing.** `__Host-` cookies need HTTPS. Local HTTP uses the
non-prefixed cookie automatically. Check that the browser accepts cookies.

**CDN `invalid_auth`.** The `CDN_API_KEY` is missing, revoked or wrong. Create a
new key and update the secret.

**CDN quota errors.** Check the admin Storage tab. Delete unused posters or ask
for a higher CDN tier.

**D1 binding errors.** Check the `database_id` in `wrangler.jsonc` and run the
migrations for the right environment (`--local` or `--remote`).

**Fonts look wrong.** The fonts are served from `/fonts`. Do not rename them
without updating `src/styles.css` and the preload links in `index.html`.

## Known limitations

- CDN URLs are public. Pending posters are unlisted, not private.
- The gallery loads original files. There is no image resizing service, so large
  posters use more bandwidth. Images are lazy loaded and the gallery is paged.
- Admin lists show up to 100 rows per status.
- A tag that is the only tag on an approved poster cannot be deleted until
  those posters are assigned another tag.
- There are no email notifications, comments, likes, favorites or search. These
  are intentional product choices.
- The initial release uses a light theme only.

## Brand

Hack Club Posters uses the official Hack Club name, logo and brand colors. The
logo files are from <https://hackclub.com/brand>. Phantom Sans and Zarathustra
come from the official `@hackclub/css-base` package. Do not stretch, outline or
recolor the logo. Always write `Hack Club` and `Hack Clubbers` with that
capitalization.
