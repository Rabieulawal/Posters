# Hack Club Posters documentation

This directory contains the detailed documentation for the project. The root
[README](../README.md) is the short overview.

## Start here

| Document | Read it when you want to… |
| --- | --- |
| [SETUP.md](SETUP.md) | Create the Hack Club Auth app, CDN key, D1 database, secrets and first deployment |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Understand how the frontend, Worker, D1 and CDN fit together and how a request flows |
| [API.md](API.md) | Call an endpoint, understand a payload, or change the API contract |
| [DATABASE.md](DATABASE.md) | Understand a table, index or invariant, or write a migration |
| [SECURITY.md](SECURITY.md) | Review authentication, authorization, upload safety, headers and residual risks |
| [OPERATIONS.md](OPERATIONS.md) | Deploy, monitor, troubleshoot, rotate secrets, back up or roll back |
| [VERCEL-MIGRATION.md](VERCEL-MIGRATION.md) | Understand the current Vercel hybrid or plan a Vercel-native migration |

## Suggested reading paths

### “I just want to run it locally”

1. [SETUP.md](SETUP.md) — local prerequisites and `.dev.vars`.
2. [OPERATIONS.md](OPERATIONS.md) §3 — local commands.
3. [ARCHITECTURE.md](ARCHITECTURE.md) §4 — what happens when you click sign in.

### “I need to deploy it”

1. [SETUP.md](SETUP.md) — accounts and credentials.
2. [OPERATIONS.md](OPERATIONS.md) §5–7 — deploy, hybrid and health checks.
3. [SECURITY.md](SECURITY.md) §8 — secret handling.

### “I am changing the API”

1. [ARCHITECTURE.md](ARCHITECTURE.md) §2 and §4 — module map and guards.
2. [API.md](API.md) — existing contract.
3. [DATABASE.md](DATABASE.md) — rows and invariants behind it.
4. [TESTING.md](TESTING.md) — how to cover the change.

### “I am reviewing security”

1. [SECURITY.md](SECURITY.md) — threat model and controls.
2. [ARCHITECTURE.md](ARCHITECTURE.md) §5 — session and token flow.
3. [API.md](API.md) §1 — origin and CSRF contract.
4. [DATABASE.md](DATABASE.md) §2 — session and audit storage.

### “I need to recover something”

1. [OPERATIONS.md](OPERATIONS.md) §9 — troubleshooting table.
2. [OPERATIONS.md](OPERATIONS.md) §10 — runbooks.
3. [DATABASE.md](DATABASE.md) §8 — export and restore.

## Conventions used in these docs

- **Worker** means the Cloudflare Worker in `worker/`.
- **Client** means the React app in `src/`.
- **Public** means visible without a session.
- **Admin** means a signed-in identity with a row in `admins`.
- Timestamps are ISO-8601 UTC strings with milliseconds.
- “Approved” always implies `deleted_at IS NULL` when discussing public
  visibility.
- Commands are shown for a Bash-like shell; on Windows, use Git Bash or adapt
  paths.

## Keeping docs current

When a change affects behavior, update the smallest relevant document:

| Change | Update |
| --- | --- |
| New/changed route or payload | [API.md](API.md) |
| New table, column or index | [DATABASE.md](DATABASE.md) |
| Auth, session, CSRF or upload rule | [SECURITY.md](SECURITY.md) and [ARCHITECTURE.md](ARCHITECTURE.md) |
| Deploy command or environment variable | [OPERATIONS.md](OPERATIONS.md) and [SETUP.md](SETUP.md) |
| Platform topology | [ARCHITECTURE.md](ARCHITECTURE.md) and [VERCEL-MIGRATION.md](VERCEL-MIGRATION.md) |

The docs describe the code as it exists. If code and docs disagree, the code is
the source of truth; fix the docs in the same change.
