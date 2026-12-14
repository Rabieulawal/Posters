# Testing

The test suite runs the **real Worker** against a fake D1 database and mocked
Hack Club Auth/CDN HTTP endpoints. It does not need network access, credentials
or a browser.

```bash
npm test              # run everything once
npm run test:watch    # re-run on change
npm run typecheck     # TypeScript, no emit
npm run build         # typecheck + Vite/Worker build
```

Current suite: **35 tests** — 26 integration tests in `test/app.test.ts` and 9
unit tests in `test/units.test.ts`.

---

## 1. What is covered

### Unit tests (`test/units.test.ts`)

| Area | Checks |
| --- | --- |
| Image detection | PNG, JPEG and WebP signatures; dimensions; rejection of text, HTML, SVG and truncated files |
| Filenames | Path stripping, ASCII normalization, true extension |
| Tag slugs | Readable slugs, punctuation collapse, empty input |
| Cursors | Base64url round trip; junk rejection |
| JWTs | Valid RS256 token; tampered signature; wrong issuer, audience, expiry and nonce; absent nonce accepted |

### Integration tests (`test/app.test.ts`)

| Area | Checks |
| --- | --- |
| Public API | Empty gallery/tags; 404 and 405 behavior |
| Hack Club Auth | Full sign-in; identity and verified email storage; email scope; unverified email ignored; state mismatch; wrong audience; expiry/logout |
| Submissions | Sign-in required; real image bytes; pending poster hidden publicly; oversized/malformed uploads; CSRF/origin rejection; CDN quota errors; unexpected CDN URL rejection |
| Moderation | First-admin bootstrap by id or verified email; bootstrap blocked for unverified email and when an admin exists; approval with tags; tag required; rejection hidden from gallery; administrators can approve and reject their own posters; tag filter + cursor pagination without duplicates |
| Downloads/deletion | Approved-only download; soft delete + CDN cleanup + audit; failed cleanup + retry |
| Tags/admins | Create/rename/delete without deleting posters; approved poster never left untagged; normal users cannot manage tags; duplicate names; immediate admin add by identity id or stored verified email; pending email invites created, accepted on sign-in and cancelled; invalid emails; last-admin protection |

The tests assert status codes, response shapes, database effects and upstream
calls (for example the CDN upload id and delete request).

---

## 2. The harness

### Fake D1

`test/helpers.ts` implements the small D1 interface used by the Worker:

```ts
interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}
```

`createTestDatabase()` starts `sql.js`, executes every SQL file in `migrations/`
in filename order, and returns the adapter. Each test gets a fresh in-memory
database, so tests do not share state.

The adapter supports `bind`, `first`, `all`, `run` and transactional `batch`.
`run()` reports `meta.changes` from SQLite's modified-row count, which is what
the last-admin and optimistic-update guards rely on.

### Mocked upstreams

`MockUpstream` replaces `globalThis.fetch` and answers three hosts:

- `auth.hackclub.test` — discovery document, JWKS, token endpoint;
- `cdn.hackclub.com` — upload, delete, quota;
- the CDN file URL for downloads.

It records every call (method, URL, authorization header, text body) so tests can
assert what the Worker sent. It can simulate:

- token payloads (valid, wrong audience, expired);
- upload failures by status/code;
- invalid upload URLs (wrong host);
- delete failures;
- custom quota payloads;
- uploaded image bytes.

### Signed ID tokens

The harness generates a 2048-bit RSA key pair at module load, exports the public
JWK with a `kid`, and signs tokens with `RSA-SHA256`. `testJwks` is served from
the mock JWKS endpoint, so the Worker performs real Web Crypto signature
verification.

### Sessions and requests

`apiRequest(env, session, method, path, body, options)` builds a `Request` with:

- the test origin (`https://posters.test`);
- the session cookie;
- the CSRF header for mutations;
- JSON content type when needed.

`createTestSession` drives the real OAuth flow: it starts `/auth/login`, extracts
the nonce from the signed OAuth cookie, configures the mock token payload, calls
`/auth/callback`, and returns the session cookie and CSRF token.

`makeEnv(db, overrides)` builds a complete `Env` with test secrets and limits.

### Worker invocation

```ts
export async function callWorker(request: Request, env: Env): Promise<Response> {
  return worker.fetch(request, env, { waitUntil: () => undefined });
}
```

There is no HTTP server and no Miniflare in the test path; the Worker handler is
called directly. This keeps tests fast and deterministic.

---

## 3. Writing a test

Typical integration test:

```ts
import { describe, expect, it } from "vitest";
import { apiRequest, createTestDatabase, createTestSession, makeEnv } from "./helpers";

describe("example", () => {
  it("does the thing", async () => {
    const db = await createTestDatabase();
    const env = makeEnv(db);
    const session = await createTestSession(env, "ident!alice");

    const response = await apiRequest(env, session, "POST", "/api/…", {
      // body
    });

    expect(response.status).toBe(201);
  });
});
```

Guidelines:

- Create a fresh database per test.
- Use `apiRequest` rather than hand-building cookies; it sets the right origin.
- Assert both the response and the database effect when the behavior matters.
- For authorization tests, create two identities and confirm the second cannot
  read or mutate the first's data.
- For CDN failures, configure `MockUpstream` before the call and assert the
  mapped API error.
- Keep tests independent; do not rely on execution order.

### Testing a new admin action

1. Bootstrap an administrator (see the existing moderation tests).
2. Create a second user for the target poster.
3. Call the endpoint with the admin session and CSRF token.
4. Assert the status, the response shape, the D1 row and the audit entry.
5. Add a negative test for a normal user and for the relevant invariant.

---

## 4. Commands and filtering

```bash
npx vitest run test/units.test.ts
npx vitest run test/app.test.ts
npx vitest run -t "paginates"
npx vitest --reporter=verbose
```

Vitest config is in `vitest.config.ts`. The suite uses Node's test environment
and the project's TypeScript settings.

---

## 5. Limitations

- **SQLite, not Postgres.** The fake D1 validates SQLite SQL. A Vercel-native
  Postgres migration needs a separate Postgres test database (PGlite or a
  disposable server).
- **Mocked HCA and CDN.** The suite proves the Worker's contract with those
  services, not that the live credentials, redirect URI or CDN account are
  correct. A real sign-in and real upload are manual checks.
- **No browser E2E.** React behavior, accessibility and responsive layout are
  verified manually or with a separate Playwright suite, not here.
- **No load or concurrency testing.** The in-memory database serializes writes;
  it cannot reproduce D1 latency or edge concurrency.
- **No real image decoding.** Dimension parsing is tested on synthetic headers,
  not on a corpus of real, malformed or malicious images.
- **No email/notification flows** exist, so none are tested.
- **No visual regression tests.**

---

## 6. CI suggestion

A minimal CI job:

```yaml
- run: npm ci
- run: npm run typecheck
- run: npm test
- run: npm run build
```

Do not put real secrets in CI. The tests use fixed fake values and a generated
RSA key. If a Postgres migration lands, add a second job with a disposable
Postgres service and run the same integration contract against it.

---

## 7. Debugging a failure

- Run the single test with `-t` and `--reporter=verbose`.
- Inspect `MockUpstream.calls` to see exactly what the Worker sent upstream.
- Query the fake database with `db.prepare(...).all()` inside the test.
- Check the session cookie and CSRF token if a mutation returns `403`.
- If a JWT test fails, confirm the mock token payload still matches the claims
  the Worker requires (`iss`, `aud`, `exp`, `iat`, `sub`).
- If a cursor test fails, re-check the encoded `[createdAt, id]` tuple and the
  strict timestamp/id validation in `decodeCursor`.

---

## 8. Related documents

- [ARCHITECTURE.md](ARCHITECTURE.md) — request flows under test.
- [API.md](API.md) — expected status codes and shapes.
- [DATABASE.md](DATABASE.md) — schema and invariants.
- [OPERATIONS.md](OPERATIONS.md) — post-deploy health checks.
