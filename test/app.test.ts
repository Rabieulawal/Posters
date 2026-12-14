import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database, Env } from "../worker/types";
import type { PosterAdmin, SessionInfo, TagWithCount } from "../shared/types";
import {
  CDN_ORIGIN,
  MockUpstream,
  TEST_ORIGIN,
  apiRequest,
  beginLogin,
  callWorker,
  completeLogin,
  createTag,
  createTestDatabase,
  makeEnv,
  pngBytes,
  signIn,
  uploadForm,
  type TestSession,
} from "./helpers";

let db: D1Database;
let env: Env;
let upstream: MockUpstream;

beforeEach(async () => {
  db = await createTestDatabase();
  upstream = new MockUpstream();
  vi.stubGlobal("fetch", upstream.fetch);
  env = makeEnv(db);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function countPosters(): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS count FROM posters")
    .first<{ count: number }>();
  return row?.count ?? 0;
}

async function submitPoster(
  targetEnv: Env,
  user: TestSession,
  title = "Test poster",
  bytes = pngBytes(800, 600),
): Promise<PosterAdmin> {
  const response = await apiRequest(
    targetEnv,
    user,
    "POST",
    "/api/posters",
    uploadForm(bytes, { title, altText: "A test poster" }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { poster: PosterAdmin };
  return body.poster;
}

async function setupAdmin(): Promise<{ adminEnv: Env; admin: TestSession }> {
  const adminEnv = makeEnv(db, { INITIAL_ADMIN_ID: "ident!admin" });
  const admin = await signIn(adminEnv, upstream, {
    sub: "ident!admin",
    name: "Ada Admin",
  });
  return { adminEnv, admin };
}

async function approve(
  targetEnv: Env,
  admin: TestSession,
  posterId: string,
  tagIds: string[],
): Promise<PosterAdmin> {
  const response = await apiRequest(
    targetEnv,
    admin,
    "POST",
    `/api/admin/posters/${posterId}/approve`,
    { tagIds },
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { poster: PosterAdmin };
  return body.poster;
}

describe("public API", () => {
  it("starts with an empty gallery and no tags", async () => {
    const posters = await apiRequest(env, null, "GET", "/api/posters");
    expect(posters.status).toBe(200);
    expect(await posters.json()).toEqual({ posters: [], nextCursor: null });

    const tags = await apiRequest(env, null, "GET", "/api/tags");
    expect(tags.status).toBe(200);
    expect(await tags.json()).toEqual({ tags: [] });

    const session = await apiRequest(env, null, "GET", "/api/session");
    const sessionBody = (await session.json()) as SessionInfo;
    expect(sessionBody.authenticated).toBe(false);
    expect(sessionBody.isAdmin).toBe(false);
    expect(sessionBody.uploadLimitBytes).toBe(8388608);
  });

  it("rejects unknown APIs and unsupported methods", async () => {
    const missing = await apiRequest(env, null, "GET", "/api/nope");
    expect(missing.status).toBe(404);

    const wrongMethod = await apiRequest(env, null, "DELETE", "/api/posters");
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("Allow")).toContain("GET");
  });
});

describe("Hack Club Auth", () => {
  it("signs a Hack Clubber in and stores the identity id", async () => {
    const user = await signIn(env, upstream, {
      sub: "ident!alice",
      name: "Alice Hacker",
    });

    expect(user.session.authenticated).toBe(true);
    expect(user.session.isAdmin).toBe(false);
    expect(user.session.user?.displayName).toBe("Alice Hacker");
    expect(user.csrf.length).toBeGreaterThan(20);

    const row = await db
      .prepare("SELECT display_name FROM users WHERE identity_id = ?")
      .bind("ident!alice")
      .first<{ display_name: string }>();
    expect(row?.display_name).toBe("Alice Hacker");

    expect(upstream.lastTokenBody?.get("grant_type")).toBe("authorization_code");
    expect(upstream.lastTokenBody?.get("code")).toBe("test_code");
    expect(upstream.lastTokenBody?.get("redirect_uri")).toBe(
      `${TEST_ORIGIN}/auth/callback`,
    );

    const starts = await beginLogin(env);
    const authorize = new URL(starts.location);
    expect(authorize.origin + authorize.pathname).toBe(
      "https://auth.hackclub.test/oauth/authorize",
    );
    expect(authorize.searchParams.get("scope")).toBe("openid profile");
    expect(authorize.searchParams.get("response_type")).toBe("code");
    expect(authorize.searchParams.get("state")).toBe(starts.state);
    expect(authorize.searchParams.get("nonce")).toBe(starts.nonce);
  });

  it("rejects a callback with a mismatched state", async () => {
    const start = await beginLogin(env);
    upstream.tokenPayload = {
      iss: "https://auth.hackclub.test",
      aud: "client_posters_test",
      sub: "ident!eve",
      name: "Eve",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce: start.nonce,
    };

    const response = await callWorker(
      new Request(`${TEST_ORIGIN}/auth/callback?code=test_code&state=wrong_state`, {
        headers: { Cookie: start.oauthCookie.split(";")[0] },
      }),
      env,
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toContain("auth_error=state_invalid");
    expect(await countPosters()).toBe(0);
    const users = await db
      .prepare("SELECT COUNT(*) AS count FROM users")
      .first<{ count: number }>();
    expect(users?.count).toBe(0);
  });

  it("rejects an ID token for another application", async () => {
    const start = await beginLogin(env);
    const response = await completeLogin(env, upstream, start, {
      aud: "client_someone_else",
      sub: "ident!mallory",
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toContain("auth_error=identity_invalid");
    const users = await db
      .prepare("SELECT COUNT(*) AS count FROM users")
      .first<{ count: number }>();
    expect(users?.count).toBe(0);
  });

  it("expires sessions and clears them on logout", async () => {
    const user = await signIn(env, upstream, {
      sub: "ident!expiry",
      name: "Expiry Tester",
    });

    await db
      .prepare("UPDATE sessions SET expires_at = ? WHERE identity_id = ?")
      .bind("2000-01-01T00:00:00.000Z", "ident!expiry")
      .run();

    const expired = await apiRequest(env, user, "GET", "/api/session");
    const expiredBody = (await expired.json()) as SessionInfo;
    expect(expiredBody.authenticated).toBe(false);

    const again = await signIn(env, upstream, {
      sub: "ident!expiry",
      name: "Expiry Tester",
    });
    const logout = await apiRequest(env, again, "POST", "/api/auth/logout");
    expect(logout.status).toBe(204);
    expect(logout.headers.get("Set-Cookie")).toContain("posters_session=");

    const after = await apiRequest(env, again, "GET", "/api/session");
    expect(((await after.json()) as SessionInfo).authenticated).toBe(false);
    const sessions = await db
      .prepare("SELECT COUNT(*) AS count FROM sessions")
      .first<{ count: number }>();
    expect(sessions?.count).toBe(0);
  });
});

describe("submissions", () => {
  it("requires sign-in and real image bytes", async () => {
    const anonymous = await apiRequest(
      env,
      null,
      "POST",
      "/api/posters",
      uploadForm(pngBytes()),
    );
    expect(anonymous.status).toBe(401);

    const user = await signIn(env, upstream, {
      sub: "ident!bob",
      name: "Bob Builder",
    });
    const fakeImage = new TextEncoder().encode("<html>not an image</html>");
    const response = await apiRequest(
      env,
      user,
      "POST",
      "/api/posters",
      uploadForm(fakeImage, { filename: "poster.png", mimeType: "image/png" }),
    );
    expect(response.status).toBe(415);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("unsupported_file");
    expect(await countPosters()).toBe(0);
    expect(upstream.uploads).toHaveLength(0);
  });

  it("stores a pending poster without exposing it publicly", async () => {
    const user = await signIn(env, upstream, {
      sub: "ident!carol",
      name: "Carol Coder",
    });

    const form = uploadForm(pngBytes(800, 1200), {
      title: "  High Seas  ",
      description: "A sailing poster",
      altText: "A red sail on the sea",
      filename: "../../poster art.png",
    });
    const response = await apiRequest(env, user, "POST", "/api/posters", form);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { poster: PosterAdmin };
    expect(body.poster.status).toBe("pending");
    expect(body.poster.title).toBe("High Seas");
    expect(body.poster.file.name).toBe("poster art.png");
    expect(body.poster.file.mimeType).toBe("image/png");
    expect(body.poster.width).toBe(800);
    expect(body.poster.height).toBe(1200);

    const uploadCall = upstream.calls.find(
      (call) => call.url === `${CDN_ORIGIN}/api/v4/upload`,
    );
    expect(uploadCall?.authorization).toBe("Bearer cdn_test_key");
    expect(upstream.uploads).toHaveLength(1);

    const publicList = await apiRequest(env, null, "GET", "/api/posters");
    expect(((await publicList.json()) as { posters: unknown[] }).posters).toHaveLength(0);

    const publicDetail = await apiRequest(
      env,
      null,
      "GET",
      `/api/posters/${body.poster.id}`,
    );
    expect(publicDetail.status).toBe(404);

    const mine = await apiRequest(env, user, "GET", "/api/my-submissions");
    const mineBody = (await mine.json()) as { submissions: PosterAdmin[] };
    expect(mineBody.submissions).toHaveLength(1);
    expect(mineBody.submissions[0].rejectionReason).toBeNull();

    const other = await signIn(env, upstream, {
      sub: "ident!dave",
      name: "Dave Debugger",
    });
    const otherView = await apiRequest(
      env,
      other,
      "GET",
      `/api/my-submissions/${body.poster.id}`,
    );
    expect(otherView.status).toBe(404);
  });

  it("rejects oversized and malformed uploads", async () => {
    const smallEnv = makeEnv(db, { MAX_UPLOAD_BYTES: "65536" });
    const user = await signIn(smallEnv, upstream, {
      sub: "ident!bigfile",
      name: "Big File",
    });
    const oversized = await apiRequest(
      smallEnv,
      user,
      "POST",
      "/api/posters",
      uploadForm(pngBytes(800, 600, 70_000)),
    );
    expect(oversized.status).toBe(413);

    const missingRights = await apiRequest(
      smallEnv,
      user,
      "POST",
      "/api/posters",
      uploadForm(pngBytes(100, 100), { rights: false }),
    );
    expect(missingRights.status).toBe(400);

    const notMultipart = await apiRequest(smallEnv, user, "POST", "/api/posters", {
      title: "JSON upload",
    });
    expect(notMultipart.status).toBe(415);
    expect(await countPosters()).toBe(0);
  });

  it("blocks requests without CSRF tokens or from another origin", async () => {
    const user = await signIn(env, upstream, {
      sub: "ident!csrf",
      name: "Csrf Tester",
    });

    const noToken = await apiRequest(
      env,
      user,
      "POST",
      "/api/posters",
      uploadForm(pngBytes()),
      { csrf: null },
    );
    expect(noToken.status).toBe(403);
    expect(((await noToken.json()) as { error: { code: string } }).error.code).toBe(
      "csrf_failed",
    );

    const badOrigin = await apiRequest(
      env,
      user,
      "POST",
      "/api/posters",
      uploadForm(pngBytes()),
      { origin: "https://evil.example" },
    );
    expect(badOrigin.status).toBe(403);
    expect(((await badOrigin.json()) as { error: { code: string } }).error.code).toBe(
      "origin_mismatch",
    );
    expect(await countPosters()).toBe(0);
  });

  it("reports a safe error when the CDN quota is full", async () => {
    const user = await signIn(env, upstream, {
      sub: "ident!quota",
      name: "Quota Tester",
    });
    upstream.uploadFailure = { status: 402, code: "quota_exceeded" };

    const response = await apiRequest(
      env,
      user,
      "POST",
      "/api/posters",
      uploadForm(pngBytes()),
    );
    expect(response.status).toBe(507);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("cdn_quota_exceeded");
    expect(body.error.message).not.toContain("unverified");
    expect(await countPosters()).toBe(0);
  });

  it("recognises a quota response that omits the CDN error code", async () => {
    const user = await signIn(env, upstream, {
      sub: "ident!quota-no-code",
      name: "Quota No Code",
    });
    upstream.uploadFailure = { status: 402, code: "" };

    const response = await apiRequest(
      env,
      user,
      "POST",
      "/api/posters",
      uploadForm(pngBytes()),
    );
    expect(response.status).toBe(507);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "cdn_quota_exceeded",
    );
    expect(await countPosters()).toBe(0);
  });

  it("rejects CDN responses with an unexpected URL host", async () => {
    const user = await signIn(env, upstream, {
      sub: "ident!hostcheck",
      name: "Host Checker",
    });
    upstream.invalidUploadUrl = true;
    const response = await apiRequest(
      env,
      user,
      "POST",
      "/api/posters",
      uploadForm(pngBytes()),
    );
    expect(response.status).toBe(502);
    expect(await countPosters()).toBe(0);
  });
});

describe("moderation", () => {
  it("bootstraps the first admin and publishes an approved poster", async () => {
    const { adminEnv, admin } = await setupAdmin();
    expect(admin.session.isAdmin).toBe(true);

    const tag = await createTag(adminEnv, admin, "Blueprint");
    expect(tag.slug).toBe("blueprint");

    const user = await signIn(adminEnv, upstream, {
      sub: "ident!artist",
      name: "Poster Artist",
    });
    const poster = await submitPoster(adminEnv, user, "Blueprint launch");

    const queued = await apiRequest(
      adminEnv,
      admin,
      "GET",
      "/api/admin/posters?status=pending",
    );
    const queueBody = (await queued.json()) as { posters: PosterAdmin[] };
    expect(queueBody.posters.map((item) => item.id)).toContain(poster.id);

    const approved = await approve(adminEnv, admin, poster.id, [tag.id]);
    expect(approved.status).toBe("approved");
    expect(approved.tags).toHaveLength(1);

    const gallery = await apiRequest(adminEnv, null, "GET", "/api/posters");
    const galleryBody = (await gallery.json()) as { posters: PosterAdmin[] };
    expect(galleryBody.posters).toHaveLength(1);
    expect(galleryBody.posters[0].id).toBe(poster.id);

    const detail = await apiRequest(
      adminEnv,
      null,
      "GET",
      `/api/posters/${poster.id}`,
    );
    expect(detail.status).toBe(200);

    const filtered = await apiRequest(
      adminEnv,
      null,
      "GET",
      "/api/posters?tag=blueprint",
    );
    expect(
      ((await filtered.json()) as { posters: PosterAdmin[] }).posters,
    ).toHaveLength(1);

    const tags = await apiRequest(adminEnv, null, "GET", "/api/tags");
    const tagsBody = (await tags.json()) as { tags: TagWithCount[] };
    expect(tagsBody.tags[0].posterCount).toBe(1);

    const quota = await apiRequest(adminEnv, admin, "GET", "/api/admin/cdn-quota");
    expect(quota.status).toBe(200);
    expect(await quota.json()).toEqual({
      quotaTier: "verified",
      storageUsed: 1024 * 1024,
      storageLimit: 50 * 1024 * 1024 * 1024,
    });

    const audit = await apiRequest(adminEnv, admin, "GET", "/api/admin/audit");
    const auditBody = (await audit.json()) as {
      entries: Array<{ action: string }>;
    };
    expect(auditBody.entries.map((entry) => entry.action)).toContain("poster.approve");

    const forbidden = await apiRequest(
      adminEnv,
      user,
      "GET",
      "/api/admin/posters",
    );
    expect(forbidden.status).toBe(403);
  });

  it("requires a tag before approval", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const user = await signIn(adminEnv, upstream, {
      sub: "ident!untagged",
      name: "Untagged",
    });
    const poster = await submitPoster(adminEnv, user, "No tags yet");

    const response = await apiRequest(
      adminEnv,
      admin,
      "POST",
      `/api/admin/posters/${poster.id}/approve`,
      { tagIds: [] },
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "tags_required",
    );

    const stillPending = await apiRequest(
      adminEnv,
      admin,
      "GET",
      `/api/admin/posters/${poster.id}`,
    );
    const body = (await stillPending.json()) as { poster: PosterAdmin };
    expect(body.poster.status).toBe("pending");
  });

  it("keeps rejected posters out of the public gallery", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const user = await signIn(adminEnv, upstream, {
      sub: "ident!rejected",
      name: "Rejected Artist",
    });
    const poster = await submitPoster(adminEnv, user, "Needs work");

    const response = await apiRequest(
      adminEnv,
      admin,
      "POST",
      `/api/admin/posters/${poster.id}/reject`,
      { reason: "The image is too low resolution." },
    );
    expect(response.status).toBe(200);

    const publicDetail = await apiRequest(
      adminEnv,
      null,
      "GET",
      `/api/posters/${poster.id}`,
    );
    expect(publicDetail.status).toBe(404);

    const mine = await apiRequest(adminEnv, user, "GET", "/api/my-submissions");
    const body = (await mine.json()) as { submissions: PosterAdmin[] };
    expect(body.submissions[0].status).toBe("rejected");
    expect(body.submissions[0].rejectionReason).toBe(
      "The image is too low resolution.",
    );
  });

  it("does not let an administrator review their own poster", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const ownPoster = await submitPoster(adminEnv, admin, "My own poster");
    await createTag(adminEnv, admin, "Self");

    const response = await apiRequest(
      adminEnv,
      admin,
      "POST",
      `/api/admin/posters/${ownPoster.id}/approve`,
      { tagIds: [] },
    );
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "cannot_review_own",
    );
  });

  it("filters by tag and paginates without duplicates", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const tagA = await createTag(adminEnv, admin, "Tag A");
    const tagB = await createTag(adminEnv, admin, "Tag B");
    const user = await signIn(adminEnv, upstream, {
      sub: "ident!pager",
      name: "Pager",
    });

    const first = await submitPoster(adminEnv, user, "First");
    const second = await submitPoster(adminEnv, user, "Second");
    const third = await submitPoster(adminEnv, user, "Third");
    await approve(adminEnv, admin, first.id, [tagA.id]);
    await approve(adminEnv, admin, second.id, [tagB.id]);
    await approve(adminEnv, admin, third.id, [tagA.id]);

    const tagAFilter = await apiRequest(adminEnv, null, "GET", "/api/posters?tag=tag-a");
    const tagABody = (await tagAFilter.json()) as { posters: PosterAdmin[] };
    expect(tagABody.posters).toHaveLength(2);
    expect(tagABody.posters.map((poster) => poster.id).sort()).toEqual(
      [first.id, third.id].sort(),
    );

    const pageOne = await apiRequest(adminEnv, null, "GET", "/api/posters?limit=1");
    const pageOneBody = (await pageOne.json()) as {
      posters: PosterAdmin[];
      nextCursor: string | null;
    };
    expect(pageOneBody.posters).toHaveLength(1);
    expect(pageOneBody.nextCursor).toBeTruthy();

    const pageTwo = await apiRequest(
      adminEnv,
      null,
      "GET",
      `/api/posters?limit=1&cursor=${encodeURIComponent(pageOneBody.nextCursor ?? "")}`,
    );
    const pageTwoBody = (await pageTwo.json()) as {
      posters: PosterAdmin[];
      nextCursor: string | null;
    };
    expect(pageTwoBody.posters).toHaveLength(1);
    expect(pageTwoBody.posters[0].id).not.toBe(pageOneBody.posters[0].id);

    const invalidCursor = await apiRequest(
      adminEnv,
      null,
      "GET",
      "/api/posters?cursor=not-a-cursor",
    );
    expect(invalidCursor.status).toBe(400);
  });
});

describe("downloads and deletion", () => {
  it("downloads only approved originals", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const tag = await createTag(adminEnv, admin, "Download");
    const user = await signIn(adminEnv, upstream, {
      sub: "ident!downloader",
      name: "Downloader",
    });
    const poster = await submitPoster(adminEnv, user, "Download me");

    const pendingDownload = await apiRequest(
      adminEnv,
      null,
      "GET",
      `/api/posters/${poster.id}/download`,
    );
    expect(pendingDownload.status).toBe(404);

    await approve(adminEnv, admin, poster.id, [tag.id]);
    const download = await apiRequest(
      adminEnv,
      null,
      "GET",
      `/api/posters/${poster.id}/download`,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("Content-Type")).toBe("image/png");
    expect(download.headers.get("Content-Disposition")).toContain("attachment");
    expect(download.headers.get("Content-Disposition")).toContain("poster.png");
    expect((await download.arrayBuffer()).byteLength).toBe(upstream.imageBytes.byteLength);
  });

  it("deletes a poster, removes its CDN file and records the audit trail", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const tag = await createTag(adminEnv, admin, "Delete");
    const user = await signIn(adminEnv, upstream, {
      sub: "ident!delete",
      name: "Delete Tester",
    });
    const poster = await submitPoster(adminEnv, user, "Delete me");
    await approve(adminEnv, admin, poster.id, [tag.id]);

    const response = await apiRequest(
      adminEnv,
      admin,
      "DELETE",
      `/api/admin/posters/${poster.id}`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { cleanup: string };
    expect(body.cleanup).toBe("deleted");

    const publicDetail = await apiRequest(
      adminEnv,
      null,
      "GET",
      `/api/posters/${poster.id}`,
    );
    expect(publicDetail.status).toBe(404);

    const list = await apiRequest(adminEnv, null, "GET", "/api/posters");
    expect(((await list.json()) as { posters: unknown[] }).posters).toHaveLength(0);

    const row = await db
      .prepare("SELECT deleted_at, cdn_cleanup_status FROM posters WHERE id = ?")
      .bind(poster.id)
      .first<{ deleted_at: string | null; cdn_cleanup_status: string }>();
    expect(row?.deleted_at).toBeTruthy();
    expect(row?.cdn_cleanup_status).toBe("deleted");

    const deleteCall = upstream.calls.find(
      (call) => call.method === "DELETE" && call.url.includes("/api/v4/upload/"),
    );
    expect(deleteCall?.authorization).toBe("Bearer cdn_test_key");

    const audit = await db
      .prepare("SELECT action FROM admin_audit_log WHERE target_id = ?")
      .bind(poster.id)
      .all<{ action: string }>();
    expect(audit.results.map((entry) => entry.action)).toContain("poster.delete");
  });

  it("records failed CDN cleanup and retries it", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const tag = await createTag(adminEnv, admin, "Cleanup");
    const user = await signIn(adminEnv, upstream, {
      sub: "ident!cleanup",
      name: "Cleanup Tester",
    });
    const poster = await submitPoster(adminEnv, user, "Cleanup me");
    await approve(adminEnv, admin, poster.id, [tag.id]);

    upstream.deleteFailure = true;
    const deletion = await apiRequest(
      adminEnv,
      admin,
      "DELETE",
      `/api/admin/posters/${poster.id}`,
    );
    expect(((await deletion.json()) as { cleanup: string }).cleanup).toBe("failed");

    const status = await db
      .prepare("SELECT cdn_cleanup_status FROM posters WHERE id = ?")
      .bind(poster.id)
      .first<{ cdn_cleanup_status: string }>();
    expect(status?.cdn_cleanup_status).toBe("failed");

    upstream.deleteFailure = false;
    const retry = await apiRequest(
      adminEnv,
      admin,
      "POST",
      `/api/admin/posters/${poster.id}/cdn-cleanup`,
    );
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { cleanup: string }).cleanup).toBe("deleted");

    const cleaned = await db
      .prepare("SELECT cdn_cleanup_status FROM posters WHERE id = ?")
      .bind(poster.id)
      .first<{ cdn_cleanup_status: string }>();
    expect(cleaned?.cdn_cleanup_status).toBe("deleted");
  });
});

describe("tags and administrators", () => {
  it("creates, renames and deletes tags without deleting posters", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const tag = await createTag(adminEnv, admin, "Boba Drops");
    const keep = await createTag(adminEnv, admin, "Keep This");
    expect(tag.slug).toBe("boba-drops");

    const renamed = await apiRequest(
      adminEnv,
      admin,
      "PATCH",
      `/api/admin/tags/${tag.id}`,
      { name: "Boba Club" },
    );
    expect(renamed.status).toBe(200);
    const renamedBody = (await renamed.json()) as { tag: TagWithCount };
    expect(renamedBody.tag.slug).toBe("boba-club");

    const user = await signIn(adminEnv, upstream, {
      sub: "ident!tagartist",
      name: "Tag Artist",
    });
    const poster = await submitPoster(adminEnv, user, "Tagged poster");
    await approve(adminEnv, admin, poster.id, [tag.id, keep.id]);

    const deleted = await apiRequest(
      adminEnv,
      admin,
      "DELETE",
      `/api/admin/tags/${tag.id}`,
    );
    expect(deleted.status).toBe(200);
    const deletedBody = (await deleted.json()) as { affectedPosters: number };
    expect(deletedBody.affectedPosters).toBe(1);

    const publicDetail = await apiRequest(
      adminEnv,
      null,
      "GET",
      `/api/posters/${poster.id}`,
    );
    expect(publicDetail.status).toBe(200);
    const detailBody = (await publicDetail.json()) as { poster: PosterAdmin };
    expect(detailBody.poster.tags.map((entry) => entry.id)).toEqual([keep.id]);
  });

  it("does not leave an approved poster without a tag", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const onlyTag = await createTag(adminEnv, admin, "Only Tag");
    const user = await signIn(adminEnv, upstream, {
      sub: "ident!onlytag",
      name: "Only Tag Artist",
    });
    const poster = await submitPoster(adminEnv, user, "Needs its tag");
    await approve(adminEnv, admin, poster.id, [onlyTag.id]);

    const deleted = await apiRequest(
      adminEnv,
      admin,
      "DELETE",
      `/api/admin/tags/${onlyTag.id}`,
    );
    expect(deleted.status).toBe(409);
    expect(((await deleted.json()) as { error: { code: string } }).error.code).toBe(
      "tag_required_for_approved",
    );

    const detail = await apiRequest(
      adminEnv,
      null,
      "GET",
      `/api/posters/${poster.id}`,
    );
    const detailBody = (await detail.json()) as { poster: PosterAdmin };
    expect(detailBody.poster.tags.map((entry) => entry.id)).toEqual([onlyTag.id]);
  });

  it("does not let normal users create or delete tags", async () => {
    const { adminEnv, admin } = await setupAdmin();
    const tag = await createTag(adminEnv, admin, "Protected");
    const user = await signIn(adminEnv, upstream, {
      sub: "ident!notag",
      name: "No Tag Access",
    });

    const create = await apiRequest(adminEnv, user, "POST", "/api/admin/tags", {
      name: "Nope",
    });
    expect(create.status).toBe(403);

    const remove = await apiRequest(
      adminEnv,
      user,
      "DELETE",
      `/api/admin/tags/${tag.id}`,
    );
    expect(remove.status).toBe(403);
  });

  it("rejects tag names that already exist", async () => {
    const { adminEnv, admin } = await setupAdmin();
    await createTag(adminEnv, admin, "High Seas");
    const duplicate = await apiRequest(
      adminEnv,
      admin,
      "POST",
      "/api/admin/tags",
      { name: "high seas" },
    );
    expect(duplicate.status).toBe(409);
  });

  it("manages administrators and protects the last admin", async () => {
    const { adminEnv, admin } = await setupAdmin();

    const removeLast = await apiRequest(
      adminEnv,
      admin,
      "DELETE",
      "/api/admin/admins/ident!admin",
    );
    expect(removeLast.status).toBe(400);

    const added = await apiRequest(adminEnv, admin, "POST", "/api/admin/admins", {
      identityId: "ident!newadmin",
    });
    expect(added.status).toBe(201);
    expect(((await added.json()) as { admin: { displayName: string | null } }).admin.displayName).toBeNull();

    const malformed = await apiRequest(adminEnv, admin, "POST", "/api/admin/admins", {
      identityId: "newadmin",
    });
    expect(malformed.status).toBe(400);

    const newAdminSession = await signIn(adminEnv, upstream, {
      sub: "ident!newadmin",
      name: "New Admin",
    });
    expect(newAdminSession.session.isAdmin).toBe(true);

    const list = await apiRequest(adminEnv, admin, "GET", "/api/admin/admins");
    const listBody = (await list.json()) as {
      admins: Array<{ identityId: string; displayName: string | null }>;
    };
    expect(listBody.admins).toHaveLength(2);
    expect(
      listBody.admins.find((person) => person.identityId === "ident!newadmin")
        ?.displayName,
    ).toBe("New Admin");

    const normalUser = await signIn(adminEnv, upstream, {
      sub: "ident!normal",
      name: "Normal User",
    });
    const forbidden = await apiRequest(
      adminEnv,
      normalUser,
      "GET",
      "/api/admin/admins",
    );
    expect(forbidden.status).toBe(403);

    const removed = await apiRequest(
      adminEnv,
      admin,
      "DELETE",
      "/api/admin/admins/ident!newadmin",
    );
    expect(removed.status).toBe(200);

    const after = await apiRequest(adminEnv, admin, "GET", "/api/admin/admins");
    expect(((await after.json()) as { admins: unknown[] }).admins).toHaveLength(1);
  });
});

