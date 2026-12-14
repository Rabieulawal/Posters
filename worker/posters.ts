import { base64UrlToBytes, bytesToBase64Url } from "./crypto";
import { ApiError } from "./http";
import type {
  CdnCleanupStatus,
  PosterAdmin,
  PosterStatus,
  PosterSummary,
  TagSummary,
  TagWithCount,
} from "../shared/types";
import type { D1PreparedStatement, Env, PosterRow, TagRow } from "./types";

const POSTER_COLUMNS = `
  p.id, p.title, p.description, p.alt_text, p.original_filename, p.mime_type,
  p.file_size, p.cdn_upload_id, p.cdn_url, p.width, p.height, p.created_by,
  u.display_name AS creator_name, p.status, p.rejection_reason, p.reviewed_by,
  r.display_name AS reviewed_by_name, p.reviewed_at, p.created_at, p.updated_at,
  p.deleted_at, p.cdn_cleanup_status
`;

const POSTER_FROM = `
  FROM posters p
  JOIN users u ON u.identity_id = p.created_by
  LEFT JOIN users r ON r.identity_id = p.reviewed_by
`;

export interface Cursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(createdAt: string, id: string): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify([createdAt, id])));
}

export function decodeCursor(raw: string): Cursor | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(base64UrlToBytes(raw)));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [createdAt, id] = parsed;
    if (typeof createdAt !== "string" || typeof id !== "string") return null;
    if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(createdAt)) return null;
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

export async function findAnyPoster(env: Env, id: string): Promise<PosterRow | null> {
  return env.DB.prepare(`SELECT ${POSTER_COLUMNS} ${POSTER_FROM} WHERE p.id = ?`)
    .bind(id)
    .first<PosterRow>();
}

export async function findApprovedPoster(env: Env, id: string): Promise<PosterRow | null> {
  return env.DB.prepare(
    `SELECT ${POSTER_COLUMNS} ${POSTER_FROM}
     WHERE p.id = ? AND p.status = 'approved' AND p.deleted_at IS NULL`,
  )
    .bind(id)
    .first<PosterRow>();
}

export async function listOwnPosters(env: Env, identityId: string): Promise<PosterRow[]> {
  const result = await env.DB.prepare(
    `SELECT ${POSTER_COLUMNS} ${POSTER_FROM}
     WHERE p.created_by = ? AND p.deleted_at IS NULL
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT 100`,
  )
    .bind(identityId)
    .all<PosterRow>();
  return result.results;
}

export interface ApprovedListOptions {
  tagSlug: string | null;
  cursor: Cursor | null;
  limit: number;
}

export interface ApprovedList {
  rows: PosterRow[];
  nextCursor: string | null;
}

export async function listApprovedPosters(
  env: Env,
  options: ApprovedListOptions,
): Promise<ApprovedList> {
  const conditions = ["p.status = 'approved'", "p.deleted_at IS NULL"];
  const binds: unknown[] = [];

  if (options.tagSlug) {
    conditions.push(
      `EXISTS (
        SELECT 1 FROM poster_tags pt
        JOIN tags t ON t.id = pt.tag_id
        WHERE pt.poster_id = p.id AND t.slug = ?
      )`,
    );
    binds.push(options.tagSlug);
  }

  if (options.cursor) {
    conditions.push("(p.created_at < ? OR (p.created_at = ? AND p.id < ?))");
    binds.push(options.cursor.createdAt, options.cursor.createdAt, options.cursor.id);
  }

  binds.push(options.limit + 1);

  const result = await env.DB.prepare(
    `SELECT ${POSTER_COLUMNS} ${POSTER_FROM}
     WHERE ${conditions.join(" AND ")}
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT ?`,
  )
    .bind(...binds)
    .all<PosterRow>();

  const rows = result.results.slice(0, options.limit);
  const last = rows.at(-1);
  const hasMore = result.results.length > options.limit;
  return {
    rows,
    nextCursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
  };
}

export type AdminStatusFilter = PosterStatus | "deleted" | "all";

export async function listAdminPosters(
  env: Env,
  status: AdminStatusFilter,
): Promise<PosterRow[]> {
  const conditions: string[] = [];
  const binds: unknown[] = [];

  if (status === "deleted") {
    conditions.push("p.deleted_at IS NOT NULL");
  } else if (status === "all") {
    // no condition
  } else {
    conditions.push("p.status = ?", "p.deleted_at IS NULL");
    binds.push(status);
  }

  const order = status === "pending" ? "p.created_at ASC, p.id ASC" : "p.created_at DESC, p.id DESC";
  const result = await env.DB.prepare(
    `SELECT ${POSTER_COLUMNS} ${POSTER_FROM}
     ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
     ORDER BY ${order}
     LIMIT 100`,
  )
    .bind(...binds)
    .all<PosterRow>();
  return result.results;
}

export async function tagsForPosters(
  env: Env,
  posterIds: string[],
): Promise<Map<string, TagSummary[]>> {
  const grouped = new Map<string, TagSummary[]>();
  if (posterIds.length === 0) return grouped;

  const placeholders = posterIds.map(() => "?").join(",");
  const result = await env.DB.prepare(
    `SELECT pt.poster_id, t.id, t.name, t.slug
     FROM poster_tags pt
     JOIN tags t ON t.id = pt.tag_id
     WHERE pt.poster_id IN (${placeholders})
     ORDER BY t.name COLLATE NOCASE ASC`,
  )
    .bind(...posterIds)
    .all<{ poster_id: string; id: string; name: string; slug: string }>();

  for (const row of result.results) {
    const list = grouped.get(row.poster_id) ?? [];
    list.push({ id: row.id, name: row.name, slug: row.slug });
    grouped.set(row.poster_id, list);
  }
  return grouped;
}

export async function tagsForPoster(env: Env, posterId: string): Promise<TagSummary[]> {
  const grouped = await tagsForPosters(env, [posterId]);
  return grouped.get(posterId) ?? [];
}

export async function listPublicTags(env: Env): Promise<TagWithCount[]> {
  const result = await env.DB.prepare(
    `SELECT t.id, t.name, t.slug,
       (SELECT COUNT(*) FROM poster_tags pt
        JOIN posters p ON p.id = pt.poster_id
        WHERE pt.tag_id = t.id AND p.status = 'approved' AND p.deleted_at IS NULL) AS poster_count
     FROM tags t
     ORDER BY t.name COLLATE NOCASE ASC`,
  ).all<TagRow>();
  return result.results.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    posterCount: row.poster_count ?? 0,
  }));
}

export async function listAdminTags(env: Env): Promise<TagWithCount[]> {
  const result = await env.DB.prepare(
    `SELECT t.id, t.name, t.slug,
       (SELECT COUNT(*) FROM poster_tags pt
        JOIN posters p ON p.id = pt.poster_id
        WHERE pt.tag_id = t.id AND p.deleted_at IS NULL) AS poster_count
     FROM tags t
     ORDER BY t.name COLLATE NOCASE ASC`,
  ).all<TagRow>();
  return result.results.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    posterCount: row.poster_count ?? 0,
  }));
}

export async function findTag(env: Env, id: string): Promise<TagRow | null> {
  return env.DB.prepare("SELECT id, name, slug, created_at FROM tags WHERE id = ?")
    .bind(id)
    .first<TagRow>();
}

export async function requireExistingTags(env: Env, tagIds: string[]): Promise<TagRow[]> {
  if (tagIds.length === 0) return [];
  const placeholders = tagIds.map(() => "?").join(",");
  const result = await env.DB.prepare(
    `SELECT id, name, slug FROM tags WHERE id IN (${placeholders})`,
  )
    .bind(...tagIds)
    .all<TagRow>();
  if (result.results.length !== tagIds.length) {
    throw new ApiError(400, "unknown_tag", "One or more tags do not exist.");
  }
  return result.results;
}

export function replaceTagStatements(
  env: Env,
  posterId: string,
  tagIds: string[],
  actorId: string,
  now: string,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [
    env.DB.prepare("DELETE FROM poster_tags WHERE poster_id = ?").bind(posterId),
  ];
  for (const tagId of tagIds) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO poster_tags (poster_id, tag_id, assigned_by, created_at)
         VALUES (?, ?, ?, ?)`,
      ).bind(posterId, tagId, actorId, now),
    );
  }
  return statements;
}

export async function countPosterTags(env: Env, posterId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM poster_tags WHERE poster_id = ?",
  )
    .bind(posterId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

export function toPublicPoster(row: PosterRow, tags: TagSummary[]): PosterSummary {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    altText: row.alt_text,
    cdnUrl: row.cdn_url,
    width: row.width,
    height: row.height,
    createdAt: row.created_at,
    creator: {
      identityId: row.created_by,
      displayName: row.creator_name || "Hack Clubber",
    },
    tags,
  };
}

export function toAdminPoster(row: PosterRow, tags: TagSummary[]): PosterAdmin {
  return {
    ...toPublicPoster(row, tags),
    status: row.status as PosterStatus,
    rejectionReason: row.rejection_reason,
    reviewedBy: row.reviewed_by
      ? {
          identityId: row.reviewed_by,
          displayName: row.reviewed_by_name || "Hack Clubber",
        }
      : null,
    reviewedAt: row.reviewed_at,
    file: {
      name: row.original_filename,
      mimeType: row.mime_type,
      size: row.file_size,
    },
    cdnUploadId: row.cdn_upload_id,
    cleanupStatus: row.cdn_cleanup_status as CdnCleanupStatus,
    deletedAt: row.deleted_at,
    updatedAt: row.updated_at,
  };
}

export function initialsFor(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const initials = parts.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "");
  return initials.join("") || "?";
}

export function slugifyTagName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug;
}
