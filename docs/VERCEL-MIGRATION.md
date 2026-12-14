# Moving Hack Club Posters to Vercel

**Status:** a working hybrid deployment now exists. Vercel serves the frontend
and proxies `/api/*` and `/auth/*` to the Cloudflare Worker; D1 remains the
database. The Vercel-native migration described below has **not** been done.

**Short recommendation:** the hybrid is a stopgap, not the target architecture.
The app is not a static site with a few API routes; it is a Cloudflare Worker with
a D1 database, a Workers assets binding, and a request/response model that is
pleasant on Workers but needs an adapter on Vercel. A full migration is a small
re-platforming project, not a `vercel.json` change. The plan below is the
smallest path that keeps the product working without Cloudflare.

---

## 1. What is already set up

| Item | State |
| --- | --- |
| Vercel CLI | Installed globally, version **69.1.0** |
| Vercel login | Verified — `vercel whoami` reports `littlesciencefun-6541` |
| Vercel team | `rabie-hammads-projects` (Hobby plan) |
| Local Vercel link | Linked to `poster` (`.vercel/project.json`) |
| Vercel project | `poster`, connected to GitHub `Rabieulawal/Posters` and deployed from this workspace with `vercel deploy --prod` |
| Public site | `https://poster-five-ecru.vercel.app` — Vite SPA plus rewrites for `/api/*` and `/auth/*` |
| Worker API | `https://posters.hackclub-posters.workers.dev` |
| D1 | `posters-db` migrated remotely; the gallery is currently empty |
| HCA | The authorize page accepts the Vercel callback and displays the app; a full sign-in was not completed |
| Vercel plugin | Not installed — this agent (Freebuff) is not one of the detected clients; a dry run offered OpenCode and VS Code only |
| Vercel MCP | Not connected — Freebuff has no MCP configuration surface available to this workspace |

The hybrid depends on both platforms: Vercel serves `dist/client` and proxies
API/auth traffic to the Worker, while the Worker owns D1, sessions and CDN
access. If the Worker is down, the Vercel site loads but its API calls fail.

Do not paste a Vercel token or any other secret into chat. The CLI session is
stored by Vercel outside this repository; no credentials are in the workspace.

---

## 2. Why this is not a configuration swap

The current deployment is one Worker that serves both the React SPA and the API.
Its important Cloudflare-specific pieces are:

| Piece | Where | Vercel equivalent |
| --- | --- | --- |
| Worker entry and router | `worker/index.ts`, `worker/router.ts` | A Node.js Vercel Function with a `fetch` export |
| D1 database | `wrangler.jsonc`, `worker/types.ts`, `worker/posters.ts`, routes | External Postgres from the Vercel Marketplace |
| D1 prepared statements | Used directly throughout `worker/` | A compatibility adapter over `pg`/Neon, plus SQL dialect changes |
| Static assets binding | `env.ASSETS.fetch(request)` in `worker/index.ts` | Vercel static output and rewrites |
| Cloudflare Vite plugin | `vite.config.ts` | A separate Vite config without the Cloudflare plugin |
| `_headers` file | `public/_headers` | `headers` in `vercel.json` (Vercel does not read `_headers`) |
| `wrangler` migrations and tests | `migrations/`, `test/helpers.ts` | Postgres migrations and a Postgres test database |
| Local D1 | Cloudflare Vite plugin / Miniflare | A hosted or local Postgres |

The frontend is the easy part: React 19, React Router 7 and Vite build to
`dist/client` already. The backend, database and test harness are the work.

---

## 3. Target architecture

```text
Browser
  │
  ├── static assets ──────────────► Vercel CDN (dist/client)
  │
  └── /api/*, /auth/* ────────────► one Node.js Vercel Function
                                        │
                                        ├── Postgres (Neon / Prisma / Supabase)
                                        └── Hack Club CDN (images, unchanged)
```

Keep these things:

- Hack Club Auth OIDC and the existing session/CSRF design.
- Hack Club CDN as the image store. It already has the files and the quota view.
- The existing router and handlers, wrapped by a Vercel entrypoint.
- The public API shape, so the React app barely changes.

Do not move images into Vercel Blob. That would duplicate storage, break the CDN
quota feature, and require a data migration for every poster.

---

## 4. Constraints that shape the plan

### 4.1 Upload body size

Vercel Functions accept **4.5 MB** request bodies by default. The app currently
allows **8 MiB** (`MAX_UPLOAD_BYTES=8388608`).

Vercel added a public-beta **20 MiB** limit in November 2026, but it requires all
of the following:

- Node.js, Python or Bun runtime (not Edge);
- fluid compute;
- **Performance (4 GB)** function memory, which is only available on Pro and
  Enterprise;
- `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`.

On Hobby, the practical upload limit is still 4.5 MB. An 8 MiB poster will fail
with `413 FUNCTION_PAYLOAD_TOO_LARGE` before the handler runs.

Options, in order of least product change:

1. **Pro + 20 MiB beta.** Keep the 8 MiB limit; pay for Pro and 4 GB memory.
   Verify the beta still behaves as documented before relying on it.
2. **Lower `MAX_UPLOAD_BYTES` to about 4 MiB.** Honest and simple, but it is a
   visible reduction for users and must be reflected in the upload page and docs.
3. **Direct browser-to-CDN upload.** Only viable if Hack Club CDN offers scoped
   upload tokens or presigned uploads. Never put `CDN_API_KEY` in the browser.
   The current CDN API uses an account-wide bearer key, so this is not available
   today without a CDN-side feature.

Downloads are different: `downloadPoster` returns `upstream.body` as a streamed
response. Vercel's response-body limit does not apply to streamed responses, but
this must be tested with an 8 MiB file on the target plan.

### 4.2 Preview deployments and auth

Hack Club Auth requires an exact redirect URI. The app derives it from
`APP_BASE_URL`:

```text
${APP_BASE_URL}/auth/callback
```

Every Vercel preview deployment gets a unique hostname, and HCA does not accept
wildcard redirect URIs. Consequences:

- Sign-in on arbitrary preview URLs will fail the redirect check.
- `assertSameOrigin` compares the browser `Origin` with `APP_BASE_URL`, so
  preview origins fail mutations too.
- Use one stable preview domain (a Vercel branch/alias domain) and register that
  exact callback, or test auth only on the production domain.
- Do not derive `APP_BASE_URL` from the request `Host`; that would weaken the
  origin check.

### 4.3 SQL dialect

The schema is SQLite. Most of it translates, but these need deliberate changes:

| SQLite now | Postgres plan |
| --- | --- |
| `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')` defaults | `to_char(now() AT TIME ZONE 'UTC', ...)`, or drop the defaults and keep passing ISO strings from the app |
| `COLLATE NOCASE` on tag names | unique index on `LOWER(name)` and `ORDER BY LOWER(t.name)` |
| `INSERT OR IGNORE` in the admin bootstrap | `INSERT ... ON CONFLICT DO NOTHING` with the existing `WHERE NOT EXISTS` guard |
| `EXISTS(...) AS is_admin` returning `0/1` | `CASE WHEN EXISTS (...) THEN 1 ELSE 0 END` |
| `COUNT(*)` returned as an integer | `pg` returns `bigint` as a string; cast in SQL or normalize in the adapter |
| Partial indexes | Supported, keep them |
| `CHECK` constraints and foreign keys | Supported, keep them |
| `batch()` transaction | Sequential statements inside `BEGIN`/`COMMIT` |

The app passes ISO-8601 strings everywhere and compares them as text. Keeping
those columns as `TEXT` in Postgres is the lowest-risk translation; do not switch
to `timestamptz` in the same migration unless the comparison code is audited.

### 4.4 Tests

`test/helpers.ts` implements a fake D1 over `sql.js` and loads every SQL file in
`migrations/`. That harness cannot validate Postgres SQL. A migration needs
either:

- **PGlite** (Postgres compiled to WASM) for fast, local integration tests; or
- a disposable Postgres database (Neon branch or local container) in CI.

Until the Postgres suite exists, the current tests only prove the Cloudflare
path still works.

### 4.5 Headers and CSP

`public/_headers` is a Cloudflare/Netlify convention. Vercel ignores it. The CSP,
`X-Frame-Options`, `Referrer-Policy`, permissions policy and cache rules must be
reproduced in `vercel.json` (or response headers in the function for API routes).
Keep the CDN hosts in `img-src`; otherwise gallery images stop loading.

---

## 5. Phased plan

### Phase 0 — Decision gate (half a day)

Answer these before writing code:

- Is Vercel required by policy, or is Cloudflare still acceptable?
- Hobby (4.5 MB uploads) or Pro (possible 20 MiB beta)?
- Which Postgres provider?
- Custom domain, or `*.vercel.app` first?
- What happens to sign-in on preview deployments?

**Exit:** a written decision. If Cloudflare is still acceptable, stop here and
keep the current, already-tested deployment.

### Phase 1 — Decouple data access (1–1.5 days)

- Introduce a small database interface and a factory (`createDatabase(env)`).
- Move direct `env.DB.prepare(...)` calls behind repository functions. The D1
  surface is already narrow: `prepare`, `bind`, `first`, `all`, `run`, `batch`.
- Keep the Cloudflare adapter as the default so the existing app and tests keep
  working.
- Add a contract test suite that runs the same queries against the adapter.

**Exit:** `npm test` is still green on the Cloudflare path, and no route imports
D1-specific types directly.

### Phase 2 — Postgres schema and adapter (1.5–2 days)

- Provision Postgres from the Vercel Marketplace. Current options include
  **Neon**, **Prisma Postgres**, **Supabase** and **AWS Aurora Postgres**.
  Neon is the closest fit for this app: standard Postgres, an HTTP serverless
  driver, branching for preview/test databases, and a free tier. Prisma Postgres
  is a reasonable alternative with a generous free operation allowance. Verify
  current plan limits before committing; they change.
- Create `migrations/postgres/0001_init.sql` with the dialect changes above.
- Implement the Postgres adapter:
  - rewrite `?` placeholders to `$1, $2, ...`;
  - buffer parameters and execute on `first`/`all`/`run`;
  - normalize `bigint` counts and booleans;
  - implement `batch` as a transaction;
  - return `meta.changes` from `rowCount`.
- Use a pooled/serverless connection string (`DATABASE_URL`). Do not open a new
  TCP connection per request in a serverless function.
- Add a seed/import script for local development.

**Exit:** the integration suite passes against Postgres, including gallery
pagination, tag filtering, admin review, audit log and session lookup.

### Phase 3 — Vercel runtime entrypoint (1 day)

- Add `api/index.ts`:

  ```ts
  import worker from "../worker/index";

  export default {
    fetch(request: Request) {
      return worker.fetch(request, envFromProcess(), { waitUntil: () => {} });
    },
  };
  ```

- Build an `Env` object from `process.env`. Validate required secrets at startup
  or on first request.
- Remove the `ASSETS` branch from the Vercel path. Static files are served by
  Vercel before the function is reached.
- Add rewrites in `vercel.json`:

  ```json
  {
    "rewrites": [
      { "source": "/api/:path*", "destination": "/api/index" },
      { "source": "/auth/:path*", "destination": "/api/index" },
      { "source": "/(.*)", "destination": "/index.html" }
    ]
  }
  ```

  Order matters: API and auth routes must be matched before the SPA fallback.
- Use the Node.js runtime, not Edge. The app needs `pg`/TLS and possibly larger
  bodies; Edge is capped at 4.5 MB and has a different module surface.

**Exit:** `/api/session`, `/api/posters`, `/auth/login` and `/auth/callback`
respond on a Vercel deployment.

### Phase 4 — Build, static output and headers (half a day)

- Add `vite.config.vercel.ts` with only `@vitejs/plugin-react`, output
  `dist/client`, and no Cloudflare plugin.
- Set the Vercel build command to `tsc --noEmit && vite build --config
  vite.config.vercel.ts`, output directory `dist/client`.
- Convert `public/_headers` to `vercel.json` headers. Keep the CSP, cache rules
  and security headers.
- Confirm deep links such as `/posters/:id` and `/admin` load the SPA rather than
  a 404.
- Remove or ignore `dist/posters` from the Vercel output; it is a Worker bundle.

**Exit:** static assets, fonts, favicons, SPA routes and security headers are
correct on Vercel.

### Phase 5 — Uploads and downloads (1 day)

- Choose one of the three upload strategies in §4.1.
- Update `MAX_UPLOAD_BYTES`, the upload page copy and the README to match the
  chosen plan.
- Test:
  - a small JPEG, PNG and WebP;
  - a file just under the new limit;
  - a file just over it (expect a clean 413 before or inside the handler);
  - a CDN failure;
  - an 8 MiB download, to confirm streaming is not capped.
- Keep the existing signature checks, rights confirmation, rate limits and
  orphan cleanup. None of that is Cloudflare-specific.

**Exit:** uploads and downloads work on the target Vercel plan, and the product
copy states the real limit.

### Phase 6 — Auth, sessions and configuration (1 day)

- Register the Vercel production callback in the HCA app:
  `https://<domain>/auth/callback`.
- If preview auth is needed, register a stable preview alias callback too.
- Set `APP_BASE_URL` per Vercel environment. It must be the exact public origin.
- Set secrets in Vercel Project Settings → Environment Variables:
  `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET`, `CDN_API_KEY`, `SESSION_SECRET`,
  and temporarily `INITIAL_ADMIN_ID` or `INITIAL_ADMIN_EMAIL`.
- Keep `__Host-` cookies. Vercel serves HTTPS, so the secure branch is used.
- Verify sign-in, callback, session, CSRF mutation, logout, admin bootstrap and
  last-admin protection on the real Vercel origin.
- Two-account isolation test: user A cannot read or mutate user B's submissions.

**Exit:** a complete sign-in → upload → admin approve → public view → download
flow works on Vercel with real HCA and CDN credentials.

### Phase 7 — Data migration (1 day, scheduled)

- Freeze writes on the Cloudflare deployment.
- Export D1 (`wrangler d1 export`) and transform:
  - keep ISO timestamp text;
  - preserve IDs and foreign-key order;
  - drop SQLite-only defaults/index syntax;
  - convert the `is_admin` expression;
  - re-create partial indexes.
- Import into Postgres inside a transaction.
- Verify:
  - row counts per table;
  - poster status counts;
  - tag/poster relationships;
  - session count (or intentionally drop sessions and force re-login);
  - a sample of CDN URLs still resolve.
- Run the full test suite against the imported database.

**Exit:** production data is present and verified, with a recorded rollback
point.

### Phase 8 — Cutover and rollback (half a day)

- Deploy to a Vercel preview, then production.
- Point DNS at Vercel only after the preview passes auth, upload, download and
  admin smoke tests.
- Keep the Cloudflare deployment and D1 database intact and read-only for a
  rollback window.
- Monitor function errors, 413s, database connection errors and CDN failures.
- After the rollback window, remove the old deployment and the one-time admin
  bootstrap secret.

**Exit:** production traffic is on Vercel and the old stack can be removed.

---

## 6. Effort and cost

| Work | Estimate |
| --- | --- |
| Data access refactor | 1–1.5 days |
| Postgres schema and adapter | 1.5–2 days |
| Vercel runtime and build | 1–1.5 days |
| Uploads/downloads | 1 day |
| Auth and configuration | 1 day |
| Data migration and cutover | 1–1.5 days |
| **Total** | **5–8 focused engineering days**, plus review and QA |

Costs to verify at purchase time:

- Vercel Hobby is free but caps uploads at 4.5 MB.
- Vercel Pro is required for the 4 GB memory setting behind the 20 MiB beta.
- Postgres free tiers vary by provider; check storage, compute and connection
  limits.
- Hack Club CDN remains the image host; no new storage bill.

---

## 7. Main risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| 8 MiB uploads exceed the plan limit | Uploads fail with 413 | Choose Pro/20 MiB or lower the limit before launch |
| Preview URLs cannot use HCA auth | No authenticated preview testing | Stable preview alias, or test auth only on production |
| SQL dialect drift | Subtle wrong results or failed writes | Postgres integration suite, not just typecheck |
| `pg` connection exhaustion | 500s under load | Pooled/serverless connection string, one client per instance |
| `_headers` ignored | Missing CSP/security headers | Reproduce in `vercel.json` and verify with `curl -I` |
| Data migration mistakes | Lost or misattributed posters | Freeze writes, verify counts, keep rollback export |
| Vercel cold starts | Slower first request | Accept for this traffic level, or keep a warm path if needed |

---

## 8. Decisions needed before Phase 1

1. **Host:** Is Vercel definitely required, or is the existing Cloudflare
   deployment acceptable? Staying on Cloudflare avoids every risk in this
   document.
2. **Plan:** Hobby with a ~4 MiB upload limit, or Pro for the 20 MiB beta?
3. **Database:** Neon, Prisma Postgres, Supabase, or another Marketplace option?
4. **Domain:** Start on `*.vercel.app`, or attach the final custom domain
   immediately? HCA callbacks must match whichever is used.
5. **Preview auth:** stable preview alias, or production-only sign-in?

Once those are answered, Phase 1 can start without touching production.
