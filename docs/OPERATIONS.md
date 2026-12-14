# Operations

This is the runbook for running Hack Club Posters: environments, deployment
commands, configuration, health checks, common failures and recovery.

For first-time account setup, read [SETUP.md](SETUP.md). This document assumes
the accounts and credentials already exist.

---

## 1. Environments

| Environment | Frontend | API | Database | Used for |
| --- | --- | --- | --- | --- |
| Local | Vite on `:3000` | Cloudflare Vite plugin + local Worker | local D1 under `.wrangler/` | Development |
| Cloudflare production | Worker static assets | Worker | production D1 | Canonical deployment |
| Vercel hybrid | Vercel `dist/client` | proxied to the Worker | production D1 | Current live preview |

The canonical production origin is `https://posters.hackclub.com` once the
custom domain is attached. The current hybrid preview is
`https://poster-five-ecru.vercel.app`, with the API Worker at
`https://posters.hackclub-posters.workers.dev`.

### Which origin is authoritative?

`APP_BASE_URL` is the browser origin. It controls:

- the OAuth `redirect_uri`;
- the exact `Origin` accepted on mutations;
- the `__Host-` cookie behavior.

It must match the URL people actually open. If Vercel serves the frontend, set
`APP_BASE_URL` to the Vercel origin **on the Worker**. If Cloudflare serves
everything, set it to the Cloudflare origin.

Do not set it to the Worker URL while the browser is on the Vercel origin; every
mutation would return `403 origin_mismatch`.

---

## 2. Prerequisites

```bash
node --version        # 20+ (24/26 used in CI)
npm --version
npx wrangler whoami   # Cloudflare account
npx vercel whoami     # Vercel account, if using the hybrid
```

Required accounts:

- Cloudflare with Workers and D1 access.
- Hack Club Auth OAuth app with the exact callback URI(s).
- Hack Club CDN API key.

---

## 3. Local development

```bash
npm install
npm run db:migrate:local
npm run dev
```

Open `http://localhost:3000`.

`.dev.vars` must contain:

```dotenv
APP_BASE_URL=http://localhost:3000
HCA_CLIENT_ID=...
HCA_CLIENT_SECRET=...
CDN_API_KEY=...
SESSION_SECRET=...
INITIAL_ADMIN_ID=...      # optional, one-time bootstrap
INITIAL_ADMIN_EMAIL=...   # optional, one-time bootstrap by verified email
```

If `APP_BASE_URL` points to Vercel instead of localhost, local sign-in and
mutations will fail origin/callback checks. Use a separate local value.

Useful commands:

```bash
npm run typecheck
npm test
npm run build
npm run db:list:local
```

The local D1 file lives under `.wrangler/`. Stop the dev server before deleting
it.

---

## 4. Configuration

### Public variables (`wrangler.jsonc`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_BASE_URL` | `https://posters.hackclub.com` | Browser origin, OAuth callback and origin checks |
| `MAX_UPLOAD_BYTES` | `8388608` | Per-file image limit (64 KiB–100 MiB) |
| `SESSION_TTL_DAYS` | `30` | Session lifetime (1–365 days) |
| `MAX_UPLOADS_PER_HOUR` | `10` | Per-user uploads in the last hour (1–100) |
| `MAX_PENDING_PER_USER` | `10` | Pending submissions per user (1–200) |
| `CDN_BASE_URL` | `https://cdn.hackclub.com` | CDN API and file host |
| `HCA_ISSUER` | `https://auth.hackclub.com` | OIDC issuer |

### Secrets

| Secret | Required | Notes |
| --- | --- | --- |
| `HCA_CLIENT_ID` | Yes | OAuth client id |
| `HCA_CLIENT_SECRET` | Yes | OAuth client secret |
| `CDN_API_KEY` | Yes | CDN upload/delete/quota |
| `SESSION_SECRET` | Yes | At least 16 characters; signs OAuth state and derives CSRF |
| `INITIAL_ADMIN_ID` | No | One-time bootstrap identity; remove after use |
| `INITIAL_ADMIN_EMAIL` | No | One-time bootstrap by verified email; remove after use |

Local: `.dev.vars` (gitignored). Cloudflare: Worker secrets. Vercel: project
environment variables, though the hybrid frontend does not need backend secrets.

Set a Worker secret without putting it in shell history:

```bash
npx wrangler secret put SESSION_SECRET
# paste the value when prompted
```

List secret names (not values):

```bash
npx wrangler secret list
```

---

## 5. Deploying to Cloudflare

### First deployment

```bash
npm install
npm run db:create                 # once; copy the database_id
# update DB.database_id in wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put HCA_CLIENT_ID
npx wrangler secret put HCA_CLIENT_SECRET
npx wrangler secret put CDN_API_KEY
npx wrangler secret put SESSION_SECRET
npm run deploy
```

`npm run deploy` runs the typecheck, builds the Vite client and Worker, and
deploys with Wrangler.

The first deploy to `workers.dev` requires a registered workers.dev subdomain.
If Wrangler says it is missing, register one in the Cloudflare dashboard or use
the API, then deploy again.

### Subsequent deployments

```bash
npm run db:migrate:remote   # only when migrations changed
npm run deploy
```

### Custom domain

1. Make sure the domain owner has authorized the subdomain and Cloudflare has
   the zone.
2. Uncomment the route in `wrangler.jsonc`:
   ```jsonc
   "routes": [{ "pattern": "posters.hackclub.com", "custom_domain": true }]
   ```
3. Set `APP_BASE_URL` to `https://posters.hackclub.com`.
4. Add `https://posters.hackclub.com/auth/callback` to the HCA app.
5. Deploy.
6. Verify the callback and a signed-in mutation on the new origin.

### Stale build redirect

Wrangler may say:

```text
Using redirected Wrangler configuration.
Configuration being used: "dist/posters/wrangler.json"
```

That is the Cloudflare Vite plugin's generated deploy config. If it is stale
after a config change, run `npm run build` to regenerate it, or remove
`.wrangler/deploy/` and deploy again from source.

Never edit `dist/posters/wrangler.json` by hand; it is build output.

---

## 6. Deploying the Vercel hybrid

1. Confirm the Worker is deployed and reachable.
2. Set the Worker's `APP_BASE_URL` to the Vercel origin.
3. Link the project:
   ```bash
   npx vercel link --yes --project poster --scope rabie-hammads-projects
   ```
4. Deploy:
   ```bash
   npx vercel deploy --prod --yes
   ```
5. Check the production alias printed by Vercel.

`vercel.json` sets:

- `buildCommand: npm run build`;
- `outputDirectory: dist/client`;
- rewrites for `/api/*` and `/auth/*` to the Worker;
- SPA fallback;
- security and cache headers.

`.vercelignore` keeps `.dev.vars`, `.env*`, `dist`, `.wrangler`, `.vercel` and
logs out of the upload.

### Git-connected projects

If the Vercel project deploys from GitHub, every push to the production branch
creates a new deployment from the repository. `vercel.json`, `.vercelignore` and
the `wrangler.jsonc` changes must be committed, or the next push will replace the
working hybrid with a build that has no API proxy.

A CLI deployment from a dirty working tree does **not** change the repository.

---

## 7. Health checks

Run these after every deploy:

```bash
BASE=https://poster-five-ecru.vercel.app

curl -sS -o /dev/null -w "home %{http_code}\n" "$BASE/"
curl -sS "$BASE/api/session"
curl -sS "$BASE/api/tags"
curl -sS "$BASE/api/posters?limit=1"
curl -sS -o /dev/null -D - "$BASE/auth/login" | grep -i '^location'
curl -sS -o /dev/null -w "download %{http_code}\n" "$BASE/api/posters/<id>/download"
```

Expected:

- home `200` with `text/html`;
- session `200` with `authenticated:false` when signed out;
- tags/posters `200` JSON;
- login `302` to `auth.hackclub.com` with the exact `redirect_uri`;
- download `200` for an approved poster, `404` otherwise.

For the Worker directly:

```bash
curl -sS https://posters.hackclub-posters.workers.dev/api/session
```

Direct Worker mutations are expected to fail the origin check unless
`APP_BASE_URL` matches that Worker origin.

### Security headers

```bash
curl -sS -o /dev/null -D - "$BASE/" | grep -iE 'content-security-policy|x-frame-options|referrer-policy|nosniff'
```

`public/_headers` applies on Cloudflare; `vercel.json` applies on Vercel.

---

## 8. Monitoring and logs

### Cloudflare

```bash
npx wrangler tail posters
npx wrangler deployments list --name posters
```

The dashboard shows request volume, errors, CPU time and D1 metrics. The Worker
logs structured events without secrets:

- `auth_callback_failed` with a code;
- `cdn_upload_failed` with provider code/status;
- `cdn_delete_failed`;
- `cdn_orphan_cleanup_failed`;
- `poster_insert_failed`;
- `download_blocked_unexpected_url`;
- `unhandled_api_error` with name and path.

### Vercel

```bash
npx vercel ls poster
npx vercel inspect <deployment-url> --logs
npx vercel logs <deployment-url>
```

Check for build failures, 404s from a wrong output directory, and proxy errors.

### What to alert on

- Spike in `5xx` from `/api/*`.
- `507 cdn_quota_exceeded`.
- `cdn_cleanup_status = 'failed'` rows.
- Repeated `state_invalid` or `origin_mismatch` after a deploy (config drift).
- Vercel build failures on the production branch.

---

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Blank white page | Stale `index.html` pointing at deleted hashed assets, or a failed build | Hard refresh; rebuild/redeploy; check the browser console |
| Vercel URL returns `404` | `outputDirectory` not `dist/client`, or the build produced no client output | Check `vercel.json` and the build logs |
| `302` with “Protected by Vercel Authentication” | Deployment protection is on | Use the public production alias, or disable protection for the environment |
| `/api/*` returns HTML | Rewrite order is wrong or missing | Put `/api` and `/auth` rewrites before the SPA fallback |
| `403 origin_mismatch` | `APP_BASE_URL` does not match the browser origin | Set it to the exact public origin and redeploy/restart |
| `403 origin_required` | Client omitted `Origin` | Use a browser or send the header explicitly |
| `403 csrf_failed` | Missing/expired CSRF token | Refresh `/api/session`, then retry |
| `401 not_authenticated` after sign-in | Cookie not stored or wrong host | Check HTTPS, `__Host-` rules, and that the callback host matches |
| `400 state_invalid` | OAuth cookie lost, expired, or host changed | Retry sign-in on one hostname; check `APP_BASE_URL` |
| `500 no such table` | Migrations not applied | `npm run db:migrate:remote` |
| `D1 binding ... not found` | Placeholder `database_id` | Set the real id in `wrangler.jsonc` |
| `This Worker does not exist` | Never deployed, wrong account | `npx wrangler deploy`, check `wrangler whoami` |
| Workers.dev TLS handshake fails right after creating the subdomain | Certificate not issued yet | Wait a few minutes and retry |
| `413 FUNCTION_PAYLOAD_TOO_LARGE` on Vercel | Request hit a Vercel Function, not the rewrite | Keep API/auth on the external rewrite; or lower the upload limit |
| `413 file_too_large` | Over `MAX_UPLOAD_BYTES` | Raise the limit or compress the image |
| `415 unsupported_file` | Not a real JPEG/PNG/WebP | Re-export the image |
| `429 upload_rate_limited` | Hourly or pending quota | Wait for review or the hour window |
| `507 cdn_quota_exceeded` | CDN account storage full | Delete posters or upgrade the CDN account |
| `502 cdn_unavailable` | Bad/missing CDN key or provider outage | Check `CDN_API_KEY`; check CDN status |
| `cleanup: failed` after delete | CDN delete failed | Retry from the admin poster view; check the key |
| Admin tab missing after sign-in | Identity is not an administrator | Bootstrap, add the identity, or use a pending email invite |
| `last_admin` | Removing the only administrator | Add another administrator first |
| `tag_required_for_approved` | Deleting a tag that is an approved poster's only tag | Assign another tag, then delete |
| Vercel deployment overwrote the working site | Git push rebuilt without committed `vercel.json` | Commit the config, or redeploy from the working tree |

### Inspecting D1

```bash
npx wrangler d1 execute DB --remote --command "SELECT status, COUNT(*) AS count FROM posters GROUP BY status"
npx wrangler d1 execute DB --remote --command "SELECT identity_id, display_name FROM users"
npx wrangler d1 execute DB --remote --command "SELECT identity_id FROM admins"
```

Never paste secrets into SQL or logs.

---

## 10. Runbooks

### First administrator

1. Sign in once with the intended account.
2. Find the identity id:
   ```bash
   npx wrangler d1 execute DB --remote \
     --command "SELECT identity_id, display_name, email FROM users ORDER BY created_at DESC LIMIT 5"
   ```
3. Set a one-time secret, either the identity id:
   ```bash
   npx wrangler secret put INITIAL_ADMIN_ID
   ```
   or the verified email:
   ```bash
   npx wrangler secret put INITIAL_ADMIN_EMAIL
   ```
4. Sign out and sign in again.
5. Confirm the admin tab appears, then remove the secret:
   ```bash
   npx wrangler secret delete INITIAL_ADMIN_ID
   npx wrangler secret delete INITIAL_ADMIN_EMAIL
   ```

Both secrets only act while the `admins` table is empty, and the email path
requires a verified email claim.

### Add or remove an administrator

Prefer the admin console. It enforces the last-admin rule and writes an audit
entry. Direct D1 inserts bypass both; only use them for recovery, and log what
you did.

The form accepts an identity id (`ident!...`) or a verified email. If the email
belongs to someone who has already signed in, they are promoted immediately. If
not, the app stores a pending invitation that is consumed on their next sign-in;
it appears in the Administrators tab and can be cancelled there. To check stored
emails:

```bash
npx wrangler d1 execute DB --remote \
  --command "SELECT identity_id, display_name, email FROM users"
```

### CDN cleanup retry

Admin → poster → deleted filter → retry cleanup. If it keeps failing:

1. Check `CDN_API_KEY` and the CDN status.
2. Confirm the upload id in D1 matches the CDN object.
3. Delete the object through the CDN API manually.
4. Re-run the retry so the status becomes `deleted`.

### Rotate a secret

```bash
npx wrangler secret put CDN_API_KEY
npx wrangler secret put HCA_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET
```

Rotating `SESSION_SECRET` signs everyone out and invalidates in-flight OAuth
transactions. Rotate it during a quiet window and announce it if needed.

### Backup before a risky change

```bash
npx wrangler d1 export DB --remote --output=backup-$(date +%Y%m%d-%H%M).sql
```

Keep backups out of the repository. CDN objects are not included.

### Roll back

Cloudflare:

```bash
npx wrangler deployments list --name posters
npx wrangler rollback <version-id>
```

Vercel:

```bash
npx vercel ls poster
npx vercel rollback <deployment-url>
```

If the schema changed, rolling back code without rolling back the database can
break the old version. Prefer forward fixes for schema changes.

### Domain cutover

1. Decide whether Cloudflare or Vercel is the browser origin.
2. Attach the domain on that platform.
3. Set `APP_BASE_URL` to the final origin.
4. Add the final `/auth/callback` to HCA.
5. Redeploy the Worker and the frontend.
6. Run the health checks on the new origin.
7. Keep the old origin available for rollback until sessions have migrated
   naturally (or accept that everyone signs in again).

Changing the origin invalidates existing `__Host-` cookies for the old host.

---

## 11. Maintenance checklist

Weekly:

- Check Worker error rate and Vercel build status.
- Check `cdn_cleanup_status = 'failed'` rows.
- Check CDN quota in the admin Storage tab.
- Review recent audit entries for unexpected admin changes.

After a dependency upgrade:

```bash
npm run typecheck
npm test
npm run build
```

Before a production deploy:

- Migrations applied?
- `APP_BASE_URL` matches the browser origin?
- HCA callback registered for that exact origin?
- Secrets present on the target platform?
- Health checks pass on a preview first?

---

## 12. Related documents

- [SETUP.md](SETUP.md) — first-time accounts and credentials.
- [ARCHITECTURE.md](ARCHITECTURE.md) — request flows and topology.
- [API.md](API.md) — endpoint contracts used by the health checks.
- [DATABASE.md](DATABASE.md) — schema, migrations and backups.
- [SECURITY.md](SECURITY.md) — incident response and secret handling.
- [VERCEL-MIGRATION.md](VERCEL-MIGRATION.md) — hybrid status and migration plan.
