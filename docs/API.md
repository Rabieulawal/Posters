# API reference

All application endpoints live under `/api/*` or `/auth/*` on the same origin as
the frontend. JSON is UTF-8. Successful JSON responses use
`Content-Type: application/json; charset=utf-8`.

- Public and user endpoints: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`.
- Request bodies are JSON objects unless the endpoint says `multipart/form-data`.
- Unknown routes return `404 not_found`.
- A known path with the wrong method returns `405 method_not_allowed` and an
  `Allow` header.
- Unhandled errors return a generic `500 internal_error`; details stay in logs.

The shapes below are defined in [shared/types.ts](../shared/types.ts) and are
shared by the Worker and the React client.

---

## 1. Authentication and request conventions

### Cookies

| Cookie | Purpose | Flags |
| --- | --- | --- |
| `__Host-posters_session` | Signed-in session | `HttpOnly; Secure; SameSite=Lax; Path=/` |
| `__Host-posters_oauth` | Short-lived OAuth transaction | `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600` |

On plain HTTP (local development), the names drop the `__Host-` prefix:
`posters_session` and `posters_oauth`.

### CSRF and origin requirements

Every authenticated state-changing request must include:

```http
Origin: https://poster-five-ecru.vercel.app
X-CSRF-Token: <csrfToken from GET /api/session>
```

The server compares the `Origin` header with `APP_BASE_URL` exactly. A missing
origin is `403 origin_required`; a different origin is `403 origin_mismatch`.

`POST /api/auth/logout` requires the origin header, and the CSRF token only when
a valid session exists.

### Error format

```json
{
  "error": {
    "code": "not_authenticated",
    "message": "Sign in with Hack Club to continue."
  }
}
```

Client code should treat `code` as stable and `message` as user-facing text.

### Authentication levels

| Level | Meaning |
| --- | --- |
| Public | No session required |
| User | Valid session required |
| Admin | Valid session and an `admins` row required |
| Mutation | Origin + session + CSRF (and admin where noted) |

---

## 2. Authentication endpoints

### `GET /auth/login`

Starts the Hack Club Auth authorization-code flow.

Query parameters:

| Name | Required | Description |
| --- | --- | --- |
| `next` | No | Same-origin path to return to after sign-in. Defaults to `/`. Must start with `/`, must not start with `//`, and must not contain backslashes or control characters. |

Response: `302` to `https://auth.hackclub.com/oauth/authorize` with
`client_id`, `redirect_uri`, `response_type=code`, `scope=openid profile email`,
`state` and `nonce`. Also sets the signed OAuth cookie.

Errors are rendered by the frontend after a failed callback, not by this
endpoint. If configuration is missing, the request fails with
`503 auth_not_configured` or `503 auth_misconfigured`.

### `GET /auth/callback`

Handles the provider redirect. This endpoint is called by Hack Club Auth, not by
the frontend.

Query parameters are `code` and `state`, or `error` if the user cancelled.

Behavior:

- Success: `302` to the validated `next` path, sets the session cookie, clears
  the OAuth cookie.
- Failure: `302` to `/?auth_error=<code>`, clears the OAuth cookie.

The frontend maps these codes to messages: `oauth_denied`, `state_invalid`,
`oauth_invalid`, `identity_invalid`, `auth_unavailable`,
`auth_not_configured`, `auth_misconfigured`.

### `POST /api/auth/logout`

Revokes the current session and clears the cookie.

- Auth: origin required; CSRF required if signed in.
- Response: `204 No Content`.

---

## 3. Public endpoints

### `GET /api/session`

Returns the current session and the configured upload limit. Always `200`,
including when signed out.

```json
{
  "authenticated": true,
  "csrfToken": "…",
  "user": {
    "identityId": "ident!abc123",
    "displayName": "Ada",
    "email": "ada@example.com",
    "initials": "A"
  },
  "isAdmin": false,
  "expiresAt": "2027-01-13T12:00:00.000Z",
  "uploadLimitBytes": 8388608
}
```

Signed out:

```json
{
  "authenticated": false,
  "csrfToken": null,
  "user": null,
  "isAdmin": false,
  "expiresAt": null,
  "uploadLimitBytes": 8388608
}
```

`Cache-Control: no-store`.

### `GET /api/tags`

Returns public tags with a count of approved, non-deleted posters.

```json
{
  "tags": [
    { "id": "uuid", "name": "Blueprint", "slug": "blueprint", "posterCount": 3 }
  ]
}
```

Sorted by name, case-insensitively. `Cache-Control: public, max-age=0,
must-revalidate`.

### `GET /api/posters`

Returns approved, non-deleted posters, newest first.

Query parameters:

| Name | Default | Rules |
| --- | --- | --- |
| `tag` | none | Slug matching `^[a-z0-9-]{1,64}$`; invalid values return `400 invalid_tag` |
| `cursor` | none | Opaque cursor from the previous page; invalid values return `400 invalid_cursor` |
| `limit` | `24` | Integer clamped to `1..48` |

```json
{
  "posters": [
    {
      "id": "uuid",
      "title": "Blueprint launch",
      "description": null,
      "altText": "A red and cream poster…",
      "cdnUrl": "https://cdn.hackclub.com/…",
      "width": 1200,
      "height": 1600,
      "createdAt": "2026-12-14T09:00:00.000Z",
      "creator": { "identityId": "ident!abc123", "displayName": "Ada" },
      "tags": [{ "id": "uuid", "name": "Blueprint", "slug": "blueprint" }]
    }
  ],
  "nextCursor": "WyIyMDI2LTEyLTE0VDA5OjAwOjAwLjAwMFoiLCJ1dWlkIl0"
}
```

`nextCursor` is `null` when there are no more pages. Pass it back as `cursor`.
`Cache-Control: public, max-age=0, must-revalidate`.

### `GET /api/posters/:id`

Returns one approved, non-deleted poster in the same `PosterSummary` shape.

```json
{ "poster": { "id": "uuid", "title": "…", "tags": [] } }
```

`404 not_found` if the poster is missing, pending, rejected or deleted.

### `GET /api/posters/:id/download`

Streams the original file from the CDN as an attachment.

- `Content-Type` is the stored MIME type.
- `Content-Disposition` contains an ASCII fallback and a UTF-8 filename.
- `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`.
- The CDN URL must be HTTPS on the configured CDN host and under the stored
  upload id; otherwise the request fails without contacting the URL.

Errors: `404 not_found`, `502 download_unavailable`, `503 download_unavailable`.

---

## 4. User endpoints

All of these require a session. Mutations also require origin and CSRF.

### `POST /api/posters`

Submit a poster for review.

Content type: `multipart/form-data`.

| Field | Required | Rules |
| --- | --- | --- |
| `file` | Yes | JPEG, PNG or WebP, detected from bytes; max `MAX_UPLOAD_BYTES` (8 MiB default) |
| `title` | Yes | 1–120 characters after trimming/control-character removal |
| `description` | No | Up to 2,000 characters |
| `altText` | No | Up to 500 characters |
| `rightsConfirmed` | Yes | `true`, `on` or `1` |

Additional checks:

- Per-user hourly upload limit (`MAX_UPLOADS_PER_HOUR`, default 10).
- Pending submissions per user (`MAX_PENDING_PER_USER`, default 10).
- Image dimensions must be positive and at most 20,000 × 20,000.
- The original filename is sanitized and given the extension of the detected
  format.

Success: `201`.

```json
{ "poster": { "id": "uuid", "status": "pending", "tags": [], "…": "…" } }
```

Common errors:

| Status | Code | Meaning |
| --- | --- | --- |
| `400` | `rights_required` | Rights confirmation missing |
| `400` | `file_required` | No file part |
| `400` | `invalid_form` | Multipart body could not be read |
| `413` | `file_too_large` | Declared or actual size over the limit |
| `415` | `unsupported_media_type` | Body was not multipart |
| `415` | `unsupported_file` | Bytes are not JPEG/PNG/WebP |
| `429` | `upload_rate_limited` | Hourly or pending limit reached |
| `500` | `submission_failed` | D1 insert failed after upload |
| `502`/`503`/`507` | `cdn_*` | CDN rejected, unavailable or over quota |

### `GET /api/my-submissions`

Returns up to 100 of the caller's non-deleted posters, newest first, in the
admin-shaped `PosterAdmin` format (status, rejection reason, file info, cleanup
status).

```json
{ "submissions": [{ "id": "uuid", "status": "pending", "…": "…" }] }
```

### `GET /api/my-submissions/:id`

Returns one of the caller's non-deleted submissions. A poster owned by someone
else returns `404` rather than `403`, so ids are not confirmed.

```json
{ "poster": { "id": "uuid", "status": "rejected", "rejectionReason": "…" } }
```

---

## 5. Admin endpoints

All admin endpoints require a valid session whose identity has a row in
`admins`. Read endpoints require `Admin`; mutations require `Admin` + origin +
CSRF.

### `GET /api/admin/posters`

Query: `status` is one of `pending` (default), `approved`, `rejected`, `deleted`
or `all`. Invalid values return `400 invalid_status`.

Returns up to 100 posters in `PosterAdmin` shape. Pending posters are ordered
oldest-first; other filters newest-first.

```json
{ "posters": [{ "id": "uuid", "status": "pending", "…": "…" }] }
```

### `GET /api/admin/posters/:id`

Returns one poster in `PosterAdmin` shape, including deleted posters and
rejection metadata. `404 not_found` if the id does not exist.

### `POST /api/admin/posters/:id/approve`

Publishes a poster.

```json
{ "tagIds": ["tag-uuid"] }
```

- `tagIds` is optional. If omitted, the poster's current tags are kept.
- At least one tag is required; unknown tag ids return `400 unknown_tag`.
- All tag ids must exist.
- Sets `status=approved`, clears the rejection reason, records the reviewer and
  time, replaces tags when `tagIds` was provided, and writes an audit entry.
- `409 poster_changed` if the conditional update lost a race.

Returns `{ "poster": { … } }`.

### `POST /api/admin/posters/:id/reject`

```json
{ "reason": "The image is too low resolution to print." }
```

- Reason required, 3–500 characters.
- Sets `status=rejected`, stores the reason and reviewer, writes an audit entry.

Returns `{ "poster": { … } }`.

### `DELETE /api/admin/posters/:id`

Soft-deletes the poster, then deletes the CDN object.

- Sets `deleted_at`, clears `cdn_cleanup_status`, writes an audit entry.
- Attempts CDN deletion. Sets `cdn_cleanup_status` to `deleted` or `failed`.
- A failed cleanup is logged and audited; it does not undo the soft delete.
- Returns `{ "ok": true, "cleanup": "deleted" | "failed" }`.

### `PUT /api/admin/posters/:id/tags`

Replaces the tag set.

```json
{ "tagIds": ["tag-uuid", "tag-uuid-2"] }
```

- Up to 20 unique tag ids; all must exist.
- An approved poster must keep at least one tag.
- Writes `poster.tags.update` to the audit log.
- Returns `{ "poster": { … } }`.

### `POST /api/admin/posters/:id/cdn-cleanup`

Retries deletion of the CDN object for a soft-deleted poster.

- `400 not_deleted` if the poster is not deleted.
- If cleanup is already `deleted`, returns success without another CDN call.
- Otherwise calls the CDN, updates `cdn_cleanup_status`, audits the attempt.
- Returns `{ "ok": true|false, "cleanup": "deleted" | "failed" }`.

### `GET /api/admin/tags`

Returns every tag with a count of non-deleted posters using it.

```json
{ "tags": [{ "id": "uuid", "name": "Blueprint", "slug": "blueprint", "posterCount": 3 }] }
```

### `POST /api/admin/tags`

```json
{ "name": "Blueprint" }
```

- Name required, 1–40 characters.
- Slug is derived from the name; names must contain at least one letter or
  number.
- Duplicate names (case-insensitive) return `409 tag_exists`.
- Returns `201 { "tag": { …, "posterCount": 0 } }`.

### `PATCH /api/admin/tags/:id`

```json
{ "name": "Blueprints" }
```

Renames a tag and regenerates its slug. Duplicate names return `409 tag_exists`.
Returns the updated tag with its current poster count.

### `DELETE /api/admin/tags/:id`

Deletes a tag if it is safe.

- Refused with `409 tag_required_for_approved` if any approved, non-deleted
  poster uses **only** this tag. Assign another tag first.
- The SQL repeats that guard to prevent a concurrent approval from creating an
  invalid state.
- Returns `{ "ok": true, "affectedPosters": <count before deletion> }`.

### `GET /api/admin/admins`

Returns administrators, oldest first. `displayName` and `email` are `null` for
an administrator who has not signed in yet.

```json
{
  "admins": [
    {
      "identityId": "ident!abc123",
      "displayName": "Ada",
      "email": "ada@example.com",
      "createdAt": "2026-12-14T09:00:00.000Z",
      "isSelf": true
    }
  ],
  "invites": [
    {
      "email": "pending@example.com",
      "addedBy": "ident!abc123",
      "createdAt": "2026-12-14T09:05:00.000Z"
    }
  ]
}
```

`invites` lists pending email promotions. They are not administrators yet; each
is applied when a user signs in with that verified email.

### `POST /api/admin/admins`

Add an administrator by identity id:

```json
{ "identityId": "ident!abc123" }
```

Or by verified email:

```json
{ "email": "ada@example.com" }
```

- Provide exactly one of `identityId` or `email`; both or neither return
  `400 invalid_field`.
- `identityId` must match `^ident![A-Za-z0-9_-]{1,128}$`.
- `email` is trimmed and lowercased. An invalid address returns
  `400 invalid_email`.
- Identity ids are promoted immediately, even before the person has signed in.
- If the email belongs to an account that has signed in, that account is
  promoted immediately and the response is `201 { "admin": { … } }`.
- If no account has that stored verified email yet, the app creates a pending
  invitation and returns `201 { "invite": { … } }`. It is applied on the first
  sign-in with that verified email (see `worker/hca.ts`).
- Existing administrators return `409 admin_exists`. A duplicate pending
  invitation returns `409 admin_invite_exists`.
- A pending invitation can be created before the person has ever signed in;
  their display name and identity id appear once they do.

### `DELETE /api/admin/admins/:identityId`

Removes an administrator.

- Invalid ids return `400 invalid_identity`.
- Missing administrators return `404 not_found`.
- Removing the last administrator returns `400 last_admin`.
- The SQL repeats the last-admin guard to survive concurrent removals.
- Returns `{ "ok": true }`.

### `DELETE /api/admin/invites/:email`

Cancels a pending email invitation. The path parameter is the URL-encoded email.

- Invalid emails return `400 invalid_email`.
- Missing invitations return `404 not_found`.
- Returns `{ "ok": true }`.
- Cancelling an invitation does not affect an administrator who was already
  promoted.

### `GET /api/admin/cdn-quota`

Reads the Hack Club CDN account and returns:

```json
{
  "quotaTier": "verified",
  "storageUsed": 1048576,
  "storageLimit": 53687091200
}
```

`502 cdn_unavailable` if the account request fails or returns an unexpected
shape. Requires a configured `CDN_API_KEY`.

### `GET /api/admin/audit`

Query: `limit`, default 30, clamped to `1..100`.

Returns newest audit entries, decoded from JSON where possible:

```json
{
  "entries": [
    {
      "id": "uuid",
      "action": "poster.approve",
      "targetType": "poster",
      "targetId": "poster-uuid",
      "actor": { "identityId": "ident!abc123", "displayName": "Ada" },
      "details": { "tagIds": ["tag-uuid"] },
      "createdAt": "2026-12-14T09:00:00.000Z"
    }
  ]
}
```

Audit actions currently include `admin.bootstrap`, `admin.add`, `admin.remove`,
`admin.invite`, `admin.invite.accept`, `admin.invite.cancel`, `poster.approve`,
`poster.reject`, `poster.delete`, `poster.cdn_cleanup_failed`,
`poster.cdn_cleanup_retry`, `poster.tags.update`, `tag.create`, `tag.rename`
and `tag.delete`.

---

## 6. Error code index

| Code | Typical status | Meaning |
| --- | --- | --- |
| `not_authenticated` | `401` | No valid session |
| `identity_invalid` | `401` | HCA identity could not be verified |
| `forbidden` | `403` | Authenticated but not an administrator |
| `csrf_failed` | `403` | Missing or wrong `X-CSRF-Token` |
| `origin_required` | `403` | No `Origin` header on a mutation |
| `origin_mismatch` | `403` | `Origin` is not `APP_BASE_URL` |
| `not_found` | `404` | Missing or not visible to this caller |
| `method_not_allowed` | `405` | Wrong HTTP method |
| `tag_exists` | `409` | Duplicate tag name |
| `admin_exists` | `409` | Person is already an administrator |
| `admin_invite_exists` | `409` | Email already has a pending invitation |
| `poster_changed` | `409` | Conditional update lost a race |
| `tag_required_for_approved` | `409` | Tag deletion would leave an approved poster untagged |
| `invalid_field` | `400` | Missing, wrong type, too short or too long |
| `invalid_json` | `400` | Body is not a JSON object |
| `invalid_tag` | `400` | Bad gallery tag filter |
| `invalid_cursor` | `400` | Bad gallery cursor |
| `invalid_status` | `400` | Bad admin status filter |
| `invalid_name` | `400` | Tag name has no usable characters |
| `invalid_identity` | `400` | Identity id does not look like `ident!…` |
| `invalid_email` | `400` | Email address is not valid |
| `tags_required` | `400` | Approval/replacement needs a tag |
| `last_admin` | `400` | Refused to remove the final administrator |
| `not_deleted` | `400` | Cleanup requested for a live poster |
| `rights_required` | `400` | Upload rights confirmation missing |
| `file_required` | `400` | Upload has no file |
| `invalid_form` | `400` | Multipart body could not be parsed |
| `payload_too_large` | `413` | JSON body over 16 KiB |
| `file_too_large` | `413` | Image over `MAX_UPLOAD_BYTES` |
| `unsupported_media_type` | `415` | Wrong request content type |
| `unsupported_file` | `415` | Bytes are not a supported image |
| `upload_rate_limited` | `429` | Hourly or pending limit reached |
| `internal_error` | `500` | Unexpected server error |
| `submission_failed` | `500` | Poster could not be saved |
| `auth_misconfigured` | `500`/`503` | Missing or invalid HCA configuration |
| `cdn_unavailable` | `502` | CDN request failed |
| `download_unavailable` | `502`/`503` | CDN download failed |
| `identity_invalid` | `401` | JWT signature/claims rejected |
| `cdn_quota_exceeded` | `507` | CDN account out of storage |

---

## 7. Example requests

### Sign in and read the session

```bash
# Start sign-in in a browser. The callback lands on APP_BASE_URL.
open https://poster-five-ecru.vercel.app/auth/login?next=/upload

# With a session cookie:
curl -s https://poster-five-ecru.vercel.app/api/session
```

### Submit a poster

```bash
curl -X POST https://poster-five-ecru.vercel.app/api/posters \
  -H "Origin: https://poster-five-ecru.vercel.app" \
  -H "X-CSRF-Token: $CSRF" \
  -b cookies.txt \
  -F "file=@poster.png" \
  -F "title=Blueprint launch" \
  -F "description=A poster for the launch." \
  -F "altText=Red and cream geometric poster." \
  -F "rightsConfirmed=true"
```

### Approve

```bash
curl -X POST https://poster-five-ecru.vercel.app/api/admin/posters/$ID/approve \
  -H "Origin: https://poster-five-ecru.vercel.app" \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: $CSRF" \
  -b cookies.txt \
  -d '{"tagIds":["'$TAG_ID'"]}'
```

The `Origin` must match `APP_BASE_URL`; using a different host will return
`403 origin_mismatch` even with a valid cookie.
