# Complete setup guide

This guide takes you from a fresh checkout to a working local install and then a
production deployment at (`https://posters.hackclub.com`.) Hopefully i get the domain

If you only want the short version, read the [README](../README.md). This guide
is the detailed, click-by-click version.

The application needs four external pieces:

| Piece | What it does | Where it is configured |
|---|---|---|
| Hack Club Auth (HCA) | Signs Hack Clubbers in and provides their stable `ident!` id | HCA Developer Apps + Worker variables/secrets |
| Hack Club CDN | Stores the original poster image files | CDN dashboard + `CDN_API_KEY` Worker secret |
| Cloudflare D1 | Stores users, sessions, posters, tags and audit history | `wrangler.jsonc` + migrations |
| Cloudflare Workers | Runs the API and serves the React app | `wrangler.jsonc` + `npm run deploy` |

No R2 bucket, separate Node server or third-party database is involved.

---

## What you need

- Node.js 20 or newer. The project was developed with Node 24.
- npm.
- A Hack Club account at <https://auth.hackclub.com>.
- A Cloudflare account with Workers and D1 enabled.
- A Hack Club CDN API key.
- Access to the `hackclub.com` Cloudflare zone if you want the production custom
  domain. You can deploy to a `workers.dev` URL without it.

Check your local tools:

```bash
node --version
npm --version
npx wrangler --version
```

Use Git Bash on Windows for the commands in this guide. PowerShell equivalents
are noted where they matter.

---

## How Hack Club Auth fits in

The app uses Hack Club Auth as an OpenID Connect (OIDC) identity provider. It
does not use Slack OAuth, GitHub OAuth or a custom password system.

The sign-in flow is:

```text
Browser
  |
  | 1. GET /auth/login
  v
Cloudflare Worker
  |
  | 2. Generate random state + nonce, sign them into a short-lived HttpOnly cookie
  | 3. Redirect to https://auth.hackclub.com/oauth/authorize
  v
Hack Club Auth
  |
  | 4. User approves the app
  | 5. Redirect to /auth/callback?code=...&state=...
  v
Cloudflare Worker
  |
  | 6. Check state and cookie
  | 7. POST the code to https://auth.hackclub.com/oauth/token
  | 8. Validate the returned ID token with HCA's JWKS
  | 9. Read sub (ident!...), name, issuer, audience, expiry and nonce
  | 10. Upsert the user in D1
  | 11. Create a server-side session cookie
  v
Browser
```

The Worker gets the OIDC endpoints from:

```text
https://auth.hackclub.com/.well-known/openid-configuration
```

It verifies the ID token signature against the `jwks_uri` in that document and
checks the issuer, audience, expiry, issue time and the nonce when HCA returns
one.

The app requests:

```text
openid profile email
```

`openid` gives the stable `sub` value (`ident!abc123`). `profile` gives the
display name. `email` gives the verified email address, which is stored so
administrators can add people by email. Phone, birthday, address and Slack
scopes are not requested.

People who signed in before the email scope was added have no stored email until
their next sign-in. Email-based administrator lookup works after that.

The access token is not stored. The application creates its own opaque session,
stores only the SHA-256 hash in D1, and sends the original token in a cookie.

---

## Part 1 — Install the project locally

### 1.1 Install dependencies

From the project directory:

```bash
npm install
```

If PowerShell blocks `npm.ps1`, use `npm.cmd install` or run the commands from
Git Bash.

### 1.2 Create the local environment file

```bash
cp .dev.vars.example .dev.vars
```

PowerShell:

```powershell
Copy-Item .dev.vars.example .dev.vars
```

`.dev.vars` is gitignored. Never commit it.

### 1.3 Generate a session secret

Generate at least 32 random bytes:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Put the output in `.dev.vars` as `SESSION_SECRET`. The Worker refuses to start a
login if the secret is missing or shorter than 16 characters.

### 1.4 Apply migrations to the local database

```bash
npm run db:migrate:local
```

This creates the local D1 database inside `.wrangler/state`. It is completely
separate from production D1.

### 1.5 Start the app

```bash
npm run dev
```

Open <http://localhost:3000>. The gallery, tag filter and poster pages work
without any credentials. Sign-in and uploads will show configuration errors
until the next parts are completed.

Leave this server running while you work. It hot-reloads source changes.

---

## Part 2 — Set up Hack Club Auth

This is the part that lets people sign in. It has two sides: the OAuth
application registered inside HCA, and the `HCA_CLIENT_ID` /
`HCA_CLIENT_SECRET` values the Worker uses.

### 2.1 Turn on developer mode

1. Sign in at <https://auth.hackclub.com>.
2. Open <https://auth.hackclub.com/identity/edit>.
3. Turn on **developer mode**.
4. Open the Developer Apps page: <https://auth.hackclub.com/developer/apps>.

If the Developer Apps page still says you do not have access, the developer-mode
setting did not save. Try signing out and back in, then open the page again.

The HCA documentation for this is at <https://auth.hackclub.com/docs/tldr>.

### 2.2 Create the OAuth application

1. On the Developer Apps page, click **app me up!** (or open
   <https://auth.hackclub.com/developer/apps/new>).
2. Fill in the application details.
3. Add the redirect URIs.
4. Add the scopes if the form asks for them.
5. Click **Create App**.
6. Copy the **Client ID** and **Client Secret**.

Use these values:

| Field | Value |
|---|---|
| App name | `Hack Club Posters` |
| Description | A community archive of posters from Hack Club programs and events. |
| Redirect URI (local) | `http://localhost:3000/auth/callback` |
| Redirect URI (production) | `https://posters.hackclub.com/auth/callback` |
| Scopes | `openid profile email` |
| Trust level | Default (`community_untrusted`) is fine for development |

The redirect URIs must match **exactly**, including the scheme, host, port and
path. HCA displays a `redirect_uri` error if they do not.

If the app form accepts a list, add both redirect URIs, one per line. If it only
accepts one, create one app for local development and another for production,
and use the matching client ID and secret in each environment.

A new HCA app has the `community_untrusted` trust level. Users will see a
warning on the consent screen until it is promoted. The HCA documentation says
to ask Nora / the Hack Club Auth team for `community_trusted` after the
integration has been tested. This warning does not prevent sign-in.

### 2.3 Configure the local Worker

Put the client credentials in `.dev.vars`:

```dotenv
APP_BASE_URL="http://localhost:3000"
HCA_CLIENT_ID="your_hca_client_id"
HCA_CLIENT_SECRET="your_hca_client_secret"
```

`APP_BASE_URL` is used for two things:

1. Building the `redirect_uri` sent to HCA: `${APP_BASE_URL}/auth/callback`.
2. Checking the `Origin` header on every state-changing request.

It must be the exact origin the browser is using. Do not add a trailing slash.

Restart `npm run dev` after changing `.dev.vars`; Vite does not always pick up
Worker environment changes without a restart.

### 2.4 Test local sign-in

1. Open <http://localhost:3000>.
2. Click **Sign in**.
3. You should be sent to `auth.hackclub.com`.
4. Approve the app.
5. You should return to `http://localhost:3000/` and see your name in the
   navigation.

If the callback fails, the app redirects to `/?auth_error=...` and logs a safe
error code in the terminal running `npm run dev`. Common causes are covered in
[Troubleshooting](#troubleshooting).

### 2.5 Find your Hack Club identity id

The stable user key is the OIDC `sub` claim, for example `ident!abc123`. The app
does not use email addresses as the primary key, though administrators can use a
stored verified email as a shortcut when adding another administrator.

After you have signed in once, the `users` row exists. Find your id locally:

```bash
npx wrangler d1 execute DB --local --command \
  "SELECT identity_id, display_name, created_at FROM users ORDER BY created_at;"
```

Alternatively, open DevTools on the signed-in page, look at the
`GET /api/session` response, and read `user.identityId`.

This id is what you put in `INITIAL_ADMIN_ID` below. It is a public identifier,
not a secret, but do not publish it unnecessarily. The email equivalent,
`INITIAL_ADMIN_EMAIL`, is described in
[Part 6](#part-6--create-the-first-administrator).

### 2.6 If you need to change the OAuth app later

Changing `HCA_CLIENT_ID` or `HCA_CLIENT_SECRET` does not revoke existing
application sessions; those remain valid until they expire or are revoked.
Future sign-ins use the new credentials.

You must keep the redirect URI registered for every origin you actually use.
For example, if you deploy to `https://posters.example.workers.dev` instead of
the custom domain, add that callback to HCA and set `APP_BASE_URL` to that
origin.

---

## Part 3 — Set up Hack Club CDN

Poster files are stored on the Hack Club CDN. D1 stores only the metadata and
the CDN URL.

### 3.1 Create an API key

1. Open <https://cdn.hackclub.com/api_keys>.
2. Sign in with the Hack Club account that owns the CDN storage.
3. Create an API key.
4. Copy the key immediately and store it securely.

The initial version uses the owner's personal CDN account. The storage limit
therefore belongs to that account, not to the application. The admin Storage
tab reads the real account limits.

Put the key in `.dev.vars`:

```dotenv
CDN_API_KEY="your_cdn_api_key"
```

Never prefix it with `VITE_`. Vite exposes `VITE_*` variables to the browser.
This project never sends the CDN key to the frontend.

### 3.2 Understand the quota

The published CDN tiers are:

| Account tier | Maximum file size | Total storage |
|---|---:|---:|
| Unverified | 10 MB | 50 MB |
| Verified | 100 MB | 50 GB |
| Unlimited | 500 MB | 300 GB |

These are account-dependent. The app does not hardcode them. The admin Storage
tab calls:

```text
GET https://cdn.hackclub.com/api/v4/me
```

and shows `storage_used`, `storage_limit` and `quota_tier`.

The app's upload limit is separate. It defaults to 8 MiB and is controlled by
`MAX_UPLOAD_BYTES`. The server rejects files larger than the limit before it
calls the CDN.

### 3.3 Important privacy note

A CDN URL is publicly reachable by anyone who has the URL. Pending posters are
**unlisted, not private**. The application excludes pending and rejected posters
from public API responses, but it cannot stop someone who already has the direct
CDN URL from opening it. Do not describe pending files as private.

### 3.4 Verify the key (optional)

Use a temporary shell variable rather than putting the key in a command that
will be saved in history:

```bash
# Git Bash, temporary for this shell only
export CDN_API_KEY="your_key_here"
curl -sS https://cdn.hackclub.com/api/v4/me \
  -H "Authorization: Bearer $CDN_API_KEY"
unset CDN_API_KEY
```

A successful response contains `storage_used`, `storage_limit` and
`quota_tier`. Do not paste the key or the full response into a public issue.

---

## Part 4 — Set up Cloudflare D1

### 4.1 Log in to Cloudflare

```bash
npx wrangler login
npx wrangler whoami
```

Use the account that owns the Worker and, if applicable, the `hackclub.com`
zone.

### 4.2 Create the production database

```bash
npm run db:create
```

This runs `wrangler d1 create posters-db`. It prints a `database_id`. If the
database already exists, use its existing id from the Cloudflare dashboard.

### 4.3 Put the database id in `wrangler.jsonc`

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "posters-db",
    "database_id": "REPLACE_WITH_YOUR_DATABASE_ID",
    "migrations_dir": "migrations"
  }
]
```

The binding name `DB` is used by the Worker as `env.DB`. Do not rename it unless
you also change the code.

### 4.4 Apply migrations

Local development has its own database:

```bash
npm run db:migrate:local
```

Production D1 is separate:

```bash
npm run db:migrate:remote
```

Run the remote migration only after the real `database_id` is in
`wrangler.jsonc`. Never point local tests at the remote database.

Verify the tables locally:

```bash
npx wrangler d1 execute DB --local --command \
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
```

Expected tables include `users`, `sessions`, `admins`, `posters`, `tags`,
`poster_tags` and `admin_audit_log`.

The schema is in the SQL files in [`migrations/`](../migrations).

---

## Part 5 — Finish the local environment

At this point `.dev.vars` should look like:

```dotenv
APP_BASE_URL="http://localhost:3000"

HCA_CLIENT_ID="your_hca_client_id"
HCA_CLIENT_SECRET="your_hca_client_secret"

CDN_API_KEY="your_cdn_api_key"

SESSION_SECRET="a_long_random_value"

# Optional until you are ready to bootstrap the first administrator:
# INITIAL_ADMIN_ID="ident!your_identity_id"
# INITIAL_ADMIN_EMAIL="you@example.com"
```

The remaining limits are in `wrangler.jsonc`:

| Variable | Default | Meaning |
|---|---:|---|
| `MAX_UPLOAD_BYTES` | 8388608 (8 MiB) | Largest accepted image |
| `SESSION_TTL_DAYS` | 30 | Application session lifetime |
| `MAX_UPLOADS_PER_HOUR` | 10 | Per-user upload limit |
| `MAX_PENDING_PER_USER` | 10 | Pending submissions per user |
| `CDN_BASE_URL` | `https://cdn.hackclub.com` | CDN origin |
| `HCA_ISSUER` | `https://auth.hackclub.com` | OIDC issuer |

`npm run dev` needs a restart after changing `.dev.vars`.

---

## Part 6 — Create the first administrator

Administrators can add other administrators, but someone has to be first. The
app uses a one-time bootstrap secret.

### 6.1 Add a bootstrap value locally

Use either the `identity_id` you found in Part 2.5:

```dotenv
INITIAL_ADMIN_ID="ident!your_identity_id"
```

or the verified email on your Hack Club account:

```dotenv
INITIAL_ADMIN_EMAIL="you@example.com"
```

Either one works, and setting both is harmless. The identity id avoids relying
on the email claim; the email avoids looking up the id.

Restart `npm run dev`.

### 6.2 Sign in with that account

The bootstrap runs during the OAuth callback, after the user row is created. It
only inserts an admin when:

- the signed-in identity id equals `INITIAL_ADMIN_ID`, **or** the stored
  verified email equals `INITIAL_ADMIN_EMAIL`; **and**
- the `admins` table is empty.

The SQL is a single `INSERT OR IGNORE ... SELECT ... WHERE NOT EXISTS`, so
repeated and concurrent requests are safe. An unverified email cannot trigger
the email bootstrap.

If you were already signed in before adding the secret, sign out and sign in
again, or the callback will not run.

### 6.3 Confirm access

Open <http://localhost:3000/admin>. You should see the tabs for the review
queue, published posters, tags, administrators and storage.

### 6.4 Remove the bootstrap value

Remove the `INITIAL_ADMIN_ID` and/or `INITIAL_ADMIN_EMAIL` line from `.dev.vars`
and restart the dev server.

Once you are in, the Administrators tab accepts an identity id or a verified
email. Emails that have not signed in yet become pending invitations and are
applied on their first sign-in; they can be cancelled in the same tab.

If you ever need to repair a local admin list, the manual alternative is:

```bash
npx wrangler d1 execute DB --local --command \
  "INSERT INTO admins (identity_id, added_by) VALUES ('ident!your_identity_id', NULL);"
```

Do not make someone an admin by putting their id in a frontend request. The
Worker checks the `admins` table on every admin endpoint.

---

## Part 7 — Deploy to production

The intended production origin is `https://posters.hackclub.com`. The steps
below assume you can attach that custom domain. If you cannot, substitute your
`https://posters.<subdomain>.workers.dev` origin everywhere in this part, register
that callback in HCA instead, and skip section 7.5.

### 7.1 Production checklist

Before deploying, confirm:

- [ ] The production D1 database exists and its id is in `wrangler.jsonc`.
- [ ] `npm run db:migrate:remote` has been run successfully.
- [ ] `APP_BASE_URL` is the exact origin you will use (the custom domain or the
      `workers.dev` URL).
- [ ] The matching callback is registered in HCA, for example
      `https://posters.hackclub.com/auth/callback`.
- [ ] You have the HCA client ID and secret.
- [ ] You have the CDN API key.
- [ ] You have generated a production `SESSION_SECRET`.

### 7.2 Choose the public origin

Use `https://posters.hackclub.com` if you can attach the custom domain:

1. Check that `APP_BASE_URL` in `wrangler.jsonc` is
   `https://posters.hackclub.com`.
2. Register `https://posters.hackclub.com/auth/callback` in HCA.
3. Uncomment the `"routes"` entry in `wrangler.jsonc`.

If you cannot attach the domain yet, use a `workers.dev` URL instead:

1. Set `APP_BASE_URL` to the exact
   `https://posters.<subdomain>.workers.dev` origin.
2. Register `https://posters.<subdomain>.workers.dev/auth/callback` in HCA.
3. Leave the `"routes"` entry commented out.

Do not mix the two. The origin in `APP_BASE_URL`, the callback registered in HCA
and the URL you open in the browser must match.

The rest of the `vars` block can stay as it is:

```jsonc
"vars": {
  "APP_BASE_URL": "https://posters.hackclub.com",
  "MAX_UPLOAD_BYTES": "8388608",
  "SESSION_TTL_DAYS": "30",
  "MAX_UPLOADS_PER_HOUR": "10",
  "MAX_PENDING_PER_USER": "10",
  "CDN_BASE_URL": "https://cdn.hackclub.com",
  "HCA_ISSUER": "https://auth.hackclub.com"
}
```

### 7.3 Deploy

```bash
npm run deploy
```

This runs the typecheck and Vite build, then `wrangler deploy`.

A `workers.dev` URL is available immediately. A custom domain may take a short
while to create its DNS record and certificate.

### 7.4 Set the production secrets

After the first deploy, the Worker exists. Set the values that must not be in
git:

```bash
npx wrangler secret put HCA_CLIENT_SECRET
npx wrangler secret put CDN_API_KEY
npx wrangler secret put SESSION_SECRET
```

`HCA_CLIENT_ID` is not secret, but it is convenient to set it the same way so
every deployment-specific value lives in Cloudflare:

```bash
npx wrangler secret put HCA_CLIENT_ID
```

Alternatively, put `HCA_CLIENT_ID` in the `vars` block in `wrangler.jsonc`. The
Worker reads it from the environment either way.

If you deploy to a `workers.dev` URL, add its callback
(`https://posters.<subdomain>.workers.dev/auth/callback`) to HCA and set
`APP_BASE_URL` to that origin before testing sign-in.

### 7.5 Confirm or add the custom domain

The `hackclub.com` zone must be in the same Cloudflare account, and the
deploying account needs permission to create the DNS record. Skip this section
if you are staying on a `workers.dev` URL.

If you uncommented the route in 7.2, the deploy in 7.3 already attached the
domain. Confirm it in the Cloudflare dashboard under **Workers & Pages →
posters → Settings → Domains & Routes**.

If you started on `workers.dev` and later get domain access:

1. Set `APP_BASE_URL` to `https://posters.hackclub.com`.
2. Add `https://posters.hackclub.com/auth/callback` to HCA.
3. Uncomment the route in `wrangler.jsonc`:

   ```jsonc
   "routes": [
     { "pattern": "posters.hackclub.com", "custom_domain": true }
   ]
   ```

4. Deploy again:

   ```bash
   npm run deploy
   ```

If you do not control the `hackclub.com` zone, keep using the `workers.dev` URL
until a zone owner authorizes the subdomain. Do not change DNS outside the
Cloudflare account without permission.

### 7.6 Create the production first administrator

Sign in to the production app once, at the origin in `APP_BASE_URL`, so the
`users` row exists. Then either find your identity id:

```bash
npx wrangler d1 execute DB --remote --command \
  "SELECT identity_id, display_name, email FROM users ORDER BY created_at;"
```

and set the matching bootstrap secret:

```bash
npx wrangler secret put INITIAL_ADMIN_ID
```

or set the verified email directly:

```bash
npx wrangler secret put INITIAL_ADMIN_EMAIL
```

Sign out and sign in again, then open `/admin`. Remove the bootstrap secret when
it works:

```bash
npx wrangler secret delete INITIAL_ADMIN_ID
npx wrangler secret delete INITIAL_ADMIN_EMAIL
```

The bootstrap only creates an administrator when the `admins` table is empty and
the email path requires a verified email. If someone else is already an
administrator, use the Admin tab to add people instead.

### 7.7 Verify production

Run these checks on the real origin (substitute the `workers.dev` origin if that
is what you deployed):

```bash
curl -i https://posters.hackclub.com/api/posters
curl -i https://posters.hackclub.com/api/tags
```

Then verify in a browser:

- [ ] The gallery loads and shows approved posters.
- [ ] Tag filtering changes the gallery URL to `/?tag=...`.
- [ ] Sign in completes and the navigation shows your name.
- [ ] The session cookie is `HttpOnly`, `Secure` and `SameSite=Lax`. On HTTPS it
      is named `__Host-posters_session`.
- [ ] A small PNG or JPEG upload creates a row with status `pending`.
- [ ] The uploader can see the pending item in **My submissions**.
- [ ] The pending item does **not** appear in the public gallery.
- [ ] An administrator can see it in `/admin`, assign a tag and approve it.
- [ ] The approved poster appears publicly and loads from the CDN.
- [ ] The download button returns the original filename as an attachment.
- [ ] The Storage tab shows the real CDN quota.
- [ ] A signed-out request to `POST /api/posters` returns 401.
- [ ] A non-admin request to an `/api/admin/*` endpoint returns 403.
- [ ] A rejected poster never appears publicly.

Use a second Hack Club account to test the ordinary-user and admin boundaries.
Testing only while signed in as the administrator can hide authorization bugs.

---

## Part 8 — Day-to-day commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start Vite plus the Worker on port 3000 |
| `npm run typecheck` | TypeScript checks only |
| `npm test` | Vitest suite with a local SQLite D1 adapter and mocked HCA/CDN |
| `npm run build` | Typecheck and build the client and Worker |
| `npm run preview` | Serve the built app in the Workers runtime |
| `npm run deploy` | Build and deploy with Wrangler |
| `npm run db:migrate:local` | Apply migrations to local D1 |
| `npm run db:migrate:remote` | Apply migrations to production D1 |
| `npm run db:create` | Create the production D1 database |
| `npx wrangler tail posters` | Stream production Worker logs |
| `npx wrangler d1 export DB --remote --output backup.sql` | Export production D1 |

`npm run preview` uses the built files in `dist`. Restart it after every new
build, because the asset filenames are hashed and an old preview process keeps
the old HTML in memory.

---

## Troubleshooting

### The page is a blank white screen

**Local development:** use <http://localhost:3000>, not an old preview port.
`npm run dev` serves the live app.

**After `npm run preview` or a rebuild:** the preview process may still be
serving the previous `index.html`, which points at JS and CSS filenames that no
longer exist. Those assets return 500 and React never starts. Stop the preview
process and run `npm run preview` again, or keep using `npm run dev`.

Also hard-refresh the browser with `Ctrl+Shift+R`. To confirm the cause, open
DevTools → Console and Network and look for failed `/assets/index-*.js` requests.

### `auth_not_configured` or sign-in is unavailable

The Worker is missing `HCA_CLIENT_ID` or `HCA_CLIENT_SECRET`. Locally, check
`.dev.vars` and restart `npm run dev`. In production, check the Worker secrets:

```bash
npx wrangler secret list
```

### `redirect_uri` mismatch at Hack Club Auth

The callback registered in HCA must exactly equal:

```text
APP_BASE_URL + /auth/callback
```

Check the scheme, host, port and path. `http://localhost:3000` is different from
`http://127.0.0.1:3000`, and `https://` is not the same as `http://`.

If you switched between the custom domain and a `workers.dev` URL, update both
`APP_BASE_URL` and the HCA redirect URI.

### Sign-in returns `state_invalid` or `oauth_invalid`

The OAuth state cookie is missing, expired or does not match. Common causes:

- Cookies are blocked for `localhost` or for the site.
- More than 10 minutes passed on the consent screen.
- The callback was opened in a different browser or private window.
- `APP_BASE_URL` does not match the origin that started the login.

Start the sign-in again from the same browser window.

### `403 origin_mismatch`

The browser's `Origin` does not equal `APP_BASE_URL`. Set `APP_BASE_URL` to the
exact origin in the address bar, including the correct port scheme. There must be
no trailing slash.

### `403 csrf_failed`

Reload the page so `/api/session` returns a fresh CSRF token, then retry. This
usually means a stale tab after signing in or out.

### The session cookie is ignored

Production uses a `__Host-` cookie, which browsers only accept over HTTPS with
`Path=/` and no `Domain` attribute. Use the HTTPS custom domain or a `workers.dev`
HTTPS URL. Local HTTP development automatically uses a non-prefixed cookie.

### CDN `invalid_auth` or uploads are unavailable

The `CDN_API_KEY` is missing, revoked or wrong. Create a new key at
<https://cdn.hackclub.com/api_keys>, update the local `.dev.vars` or the Worker
secret, and try again. Restart the dev server after changing `.dev.vars`.

### CDN quota exceeded

The admin Storage tab shows the real `storage_used` and `storage_limit`. Delete
unused posters or ask for a higher CDN tier. The upload endpoint returns a
friendly error; it does not create a D1 row when the CDN refuses the file.

### D1 binding errors

Check that `database_id` in `wrangler.jsonc` is the real id, not the placeholder.
Apply the migration for the correct environment:

```bash
npm run db:migrate:local
npm run db:migrate:remote
```

Local data in `.wrangler/state` is separate from production. Running
`--remote` affects the real users and posters.

### Static files return 500 after a build

This is the stale preview problem described above. Restart the preview process.
Do not publish `dist` as a static site; deploy with Wrangler so the Worker, D1
binding and secrets are attached.

### Fonts look wrong

Fonts are served from `/fonts` and are referenced in `src/styles.css` and the
preload tags in `index.html`. Do not rename them without updating both.

---

## CDN account migration

Changing `CDN_API_KEY` alone does **not** move existing files. The key grants
access to an account; ownership of uploaded objects stays with the old account.

To move to a replacement CDN account:

1. Keep the old key working during the migration.
2. Back up D1 first:

   ```bash
   npx wrangler d1 export DB --remote --output posters-backup.sql
   ```

3. List the stored objects:

   ```bash
   npx wrangler d1 execute DB --remote --command \
     "SELECT id, cdn_upload_id, cdn_url, original_filename FROM posters ORDER BY created_at;"
   ```

4. Download every original from the old account.
5. Upload each file to the new account.
6. Record the new upload id and URL.
7. Update `cdn_upload_id` and `cdn_url` in D1 for each row. Use a prepared
   statement or a reviewed migration; do not paste untrusted URLs into SQL.
8. Verify every approved poster still loads and that downloads return the
   correct bytes.
9. Delete the old files only after verification.
10. Remove the old API key and update `CDN_API_KEY`.

The CDN integration is isolated in [`worker/cdn.ts`](../worker/cdn.ts), and
`CDN_BASE_URL` is configurable. A different provider needs an adapter with the
same upload, delete and account-quota functions. The rest of the application
does not need to change.

---

## Security and operations

- Keep `.dev.vars`, `CDN_API_KEY`, `HCA_CLIENT_SECRET` and `SESSION_SECRET` out
  of git, screenshots and chat.
- Use `npx wrangler secret put` for production secrets. Do not put them in
  `wrangler.jsonc`.
- Rotate the CDN key and HCA secret if they are exposed.
- Back up D1 before schema changes or large admin operations:

  ```bash
  npx wrangler d1 export DB --remote --output posters-backup.sql
  ```

- Review `/admin?tab=storage` for failed CDN cleanups and recent audit activity.
- Deleted posters are soft-deleted first, then their CDN object is removed. If
  cleanup fails, the poster is already invisible publicly and the admin can retry
  it from the Storage tab.
- The audit log records approvals, rejections, deletions, tag changes and
  administrator changes.
- The last administrator cannot be removed by the API or UI.

---

## What is tested, and what needs real credentials

The automated suite uses a real in-process SQLite database through a small D1
adapter, plus mocked Hack Club Auth and CDN servers. It covers:

- login, state and audience checks, session expiry and logout;
- upload validation, CSRF, origin checks and size limits;
- pending and rejected visibility;
- approval, rejection, self-review blocking and tag rules;
- tag CRUD, admin management and last-admin protection;
- downloads and failed CDN cleanup retries.

Run it with:

```bash
npm test
```

The suite does **not** call the real Hack Club services. A complete end-to-end
check still requires your HCA application and CDN key, and should be done against
the deployed origin using the checklist in Part 7.7.
