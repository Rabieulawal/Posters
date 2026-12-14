import { isAllowedCdnUrl } from "../cdn";
import { maxUploadBytes } from "../config";
import { ApiError, json } from "../http";
import {
  decodeCursor,
  findApprovedPoster,
  initialsFor,
  listApprovedPosters,
  listPublicTags,
  tagsForPoster,
  tagsForPosters,
  toPublicPoster,
} from "../posters";
import type { Ctx } from "../router";
import { getAuth } from "../session";
import type {
  PosterListResponse,
  PosterResponse,
  SessionInfo,
  TagListResponse,
} from "../../shared/types";

export async function getSession(ctx: Ctx): Promise<Response> {
  const auth = await getAuth(ctx.env, ctx.request);
  const body: SessionInfo = auth
    ? {
        authenticated: true,
        csrfToken: auth.csrfToken,
        user: {
          identityId: auth.identityId,
          displayName: auth.displayName || "Hack Clubber",
          email: auth.email,
          initials: initialsFor(auth.displayName),
        },
        isAdmin: auth.isAdmin,
        expiresAt: auth.expiresAt,
        uploadLimitBytes: maxUploadBytes(ctx.env),
      }
    : {
        authenticated: false,
        csrfToken: null,
        user: null,
        isAdmin: false,
        expiresAt: null,
        uploadLimitBytes: maxUploadBytes(ctx.env),
      };
  return json(body);
}

export async function getTags(ctx: Ctx): Promise<Response> {
  const tags = await listPublicTags(ctx.env);
  const body: TagListResponse = { tags };
  return json(body, { cacheControl: "public, max-age=0, must-revalidate" });
}

export async function getPosters(ctx: Ctx): Promise<Response> {
  const tagParam = ctx.url.searchParams.get("tag");
  if (tagParam !== null && !/^[a-z0-9-]{1,64}$/.test(tagParam)) {
    throw new ApiError(400, "invalid_tag", "That tag filter is not valid.");
  }

  const cursorParam = ctx.url.searchParams.get("cursor");
  const cursor = cursorParam ? decodeCursor(cursorParam) : null;
  if (cursorParam && !cursor) {
    throw new ApiError(400, "invalid_cursor", "That page link is not valid.");
  }

  const limitParam = Number.parseInt(ctx.url.searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(limitParam) ? Math.min(48, Math.max(1, limitParam)) : 24;

  const { rows, nextCursor } = await listApprovedPosters(ctx.env, {
    tagSlug: tagParam || null,
    cursor,
    limit,
  });
  const tagMap = await tagsForPosters(ctx.env, rows.map((row) => row.id));

  const body: PosterListResponse = {
    posters: rows.map((row) => toPublicPoster(row, tagMap.get(row.id) ?? [])),
    nextCursor,
  };
  return json(body, { cacheControl: "public, max-age=0, must-revalidate" });
}

export async function getPoster(ctx: Ctx): Promise<Response> {
  const row = await findApprovedPoster(ctx.env, ctx.params.id);
  if (!row) throw new ApiError(404, "not_found", "That poster does not exist.");
  const tags = await tagsForPoster(ctx.env, row.id);
  const body: PosterResponse = { poster: toPublicPoster(row, tags) };
  return json(body, { cacheControl: "public, max-age=0, must-revalidate" });
}

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export async function downloadPoster(ctx: Ctx): Promise<Response> {
  const row = await findApprovedPoster(ctx.env, ctx.params.id);
  if (!row) throw new ApiError(404, "not_found", "That poster does not exist.");
  if (!isAllowedCdnUrl(ctx.env, row.cdn_upload_id, row.cdn_url)) {
    console.error("download_blocked_unexpected_url", { posterId: row.id });
    throw new ApiError(502, "download_unavailable", "This poster cannot be downloaded right now.");
  }

  let upstream: Response;
  try {
    upstream = await fetch(row.cdn_url, {
      headers: { Accept: "image/*" },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new ApiError(503, "download_unavailable", "The poster storage did not respond.");
  }
  if (!upstream.ok || !upstream.body) {
    throw new ApiError(502, "download_unavailable", "This poster cannot be downloaded right now.");
  }

  const headers = new Headers();
  headers.set("Content-Type", row.mime_type);
  headers.set("Content-Disposition", contentDisposition(row.original_filename));
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  const length = upstream.headers.get("Content-Length");
  if (length) headers.set("Content-Length", length);

  return new Response(upstream.body, { status: 200, headers });
}
