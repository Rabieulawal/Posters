import { CdnError, deleteFromCdn, getCdnAccount } from "../cdn";
import { audit, auditStatement } from "../audit";
import {
  ApiError,
  json,
  readJson,
  readOptionalStringArray,
  readString,
  readStringArray,
} from "../http";
import {
  findAnyPoster,
  findTag,
  listAdminPosters,
  listAdminTags,
  replaceTagStatements,
  requireExistingTags,
  slugifyTagName,
  tagsForPoster,
  tagsForPosters,
  toAdminPoster,
  type AdminStatusFilter,
} from "../posters";
import type { Ctx } from "../router";
import { guardAdminMutation, requireAdmin } from "../session";
import type { D1PreparedStatement } from "../types";
import type {
  AdminListResponse,
  AdminPosterListResponse,
  AuditEntry,
  AuditListResponse,
  CdnQuota,
  TagWithCount,
} from "../../shared/types";

const IDENTITY_PATTERN = /^ident![\w-]{1,128}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new ApiError(400, "invalid_email", "Use a valid email address.");
  }
  return email;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

async function posterResponse(env: Ctx["env"], id: string): Promise<Response> {
  const row = await findAnyPoster(env, id);
  if (!row) throw new ApiError(404, "not_found", "That poster does not exist.");
  const tags = await tagsForPoster(env, id);
  return json({ poster: toAdminPoster(row, tags) });
}

async function currentTagIds(env: Ctx["env"], posterId: string): Promise<string[]> {
  const result = await env.DB.prepare(
    "SELECT tag_id FROM poster_tags WHERE poster_id = ?",
  )
    .bind(posterId)
    .all<{ tag_id: string }>();
  return result.results.map((row) => row.tag_id);
}

export async function listQueue(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  const statusParam = ctx.url.searchParams.get("status") ?? "pending";
  const allowed: AdminStatusFilter[] = ["pending", "approved", "rejected", "deleted", "all"];
  if (!allowed.includes(statusParam as AdminStatusFilter)) {
    throw new ApiError(400, "invalid_status", "That poster status is not valid.");
  }
  const rows = await listAdminPosters(ctx.env, statusParam as AdminStatusFilter);
  const tagMap = await tagsForPosters(ctx.env, rows.map((row) => row.id));
  const body: AdminPosterListResponse = {
    posters: rows.map((row) => toAdminPoster(row, tagMap.get(row.id) ?? [])),
  };
  return json(body);
}

export async function getAdminPoster(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  return posterResponse(ctx.env, ctx.params.id);
}

export async function approvePoster(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const poster = await findAnyPoster(ctx.env, ctx.params.id);
  if (!poster || poster.deleted_at) {
    throw new ApiError(404, "not_found", "That poster does not exist.");
  }

  const body = await readJson(ctx.request);
  const providedTagIds = readOptionalStringArray(body, "tagIds", 20);
  let tagIds = providedTagIds;
  if (tagIds) {
    await requireExistingTags(ctx.env, tagIds);
  } else {
    tagIds = await currentTagIds(ctx.env, poster.id);
  }
  if (tagIds.length === 0) {
    throw new ApiError(400, "tags_required", "Choose at least one tag before approving.");
  }

  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    ctx.env.DB.prepare(
      `UPDATE posters
       SET status = 'approved', rejection_reason = NULL, reviewed_by = ?,
           reviewed_at = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    ).bind(auth.identityId, now, now, poster.id),
  ];
  if (providedTagIds) {
    statements.push(
      ...replaceTagStatements(ctx.env, poster.id, tagIds, auth.identityId, now),
    );
  }
  statements.push(
    auditStatement(ctx.env, {
      actorId: auth.identityId,
      action: "poster.approve",
      targetType: "poster",
      targetId: poster.id,
      details: { tagIds },
    }, now),
  );

  const results = await ctx.env.DB.batch(statements);
  if ((results[0]?.meta.changes ?? 0) === 0) {
    throw new ApiError(409, "poster_changed", "This poster changed. Reload and try again.");
  }
  return posterResponse(ctx.env, poster.id);
}

export async function rejectPoster(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const poster = await findAnyPoster(ctx.env, ctx.params.id);
  if (!poster || poster.deleted_at) {
    throw new ApiError(404, "not_found", "That poster does not exist.");
  }

  const body = await readJson(ctx.request);
  const reason = readString(body, "reason", { min: 3, max: 500, required: true });
  if (!reason) throw new ApiError(400, "invalid_field", "A rejection reason is required.");

  const now = new Date().toISOString();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `UPDATE posters
       SET status = 'rejected', rejection_reason = ?, reviewed_by = ?,
           reviewed_at = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    ).bind(reason, auth.identityId, now, now, poster.id),
    auditStatement(ctx.env, {
      actorId: auth.identityId,
      action: "poster.reject",
      targetType: "poster",
      targetId: poster.id,
      details: { reason },
    }, now),
  ]);
  return posterResponse(ctx.env, poster.id);
}

export async function deletePoster(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const poster = await findAnyPoster(ctx.env, ctx.params.id);
  if (!poster || poster.deleted_at) {
    throw new ApiError(404, "not_found", "That poster does not exist.");
  }

  const now = new Date().toISOString();
  // Remove public visibility first, then try the remote cleanup.
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `UPDATE posters
       SET deleted_at = ?, updated_at = ?, cdn_cleanup_status = 'not_requested'
       WHERE id = ? AND deleted_at IS NULL`,
    ).bind(now, now, poster.id),
    auditStatement(ctx.env, {
      actorId: auth.identityId,
      action: "poster.delete",
      targetType: "poster",
      targetId: poster.id,
      details: { cdnUploadId: poster.cdn_upload_id },
    }, now),
  ]);

  const cleanup = await deleteFromCdn(ctx.env, poster.cdn_upload_id);
  const cleanupStatus = cleanup.ok ? "deleted" : "failed";
  await ctx.env.DB.prepare(
    "UPDATE posters SET cdn_cleanup_status = ? WHERE id = ?",
  )
    .bind(cleanupStatus, poster.id)
    .run();

  if (!cleanup.ok) {
    console.error("cdn_delete_failed", { posterId: poster.id, code: cleanup.code });
    await audit(ctx.env, {
      actorId: auth.identityId,
      action: "poster.cdn_cleanup_failed",
      targetType: "poster",
      targetId: poster.id,
      details: { code: cleanup.code },
    });
  }

  return json({ ok: true, cleanup: cleanupStatus });
}

export async function retryCdnCleanup(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const poster = await findAnyPoster(ctx.env, ctx.params.id);
  if (!poster || !poster.deleted_at) {
    throw new ApiError(400, "not_deleted", "Only deleted posters can be cleaned up.");
  }
  if (poster.cdn_cleanup_status === "deleted") {
    return json({ ok: true, cleanup: "deleted" });
  }

  const cleanup = await deleteFromCdn(ctx.env, poster.cdn_upload_id);
  const cleanupStatus = cleanup.ok ? "deleted" : "failed";
  await ctx.env.DB.prepare(
    "UPDATE posters SET cdn_cleanup_status = ? WHERE id = ?",
  )
    .bind(cleanupStatus, poster.id)
    .run();
  await audit(ctx.env, {
    actorId: auth.identityId,
    action: "poster.cdn_cleanup_retry",
    targetType: "poster",
    targetId: poster.id,
    details: { success: cleanup.ok, code: cleanup.ok ? null : cleanup.code },
  });

  return json({ ok: cleanup.ok, cleanup: cleanupStatus });
}

export async function replacePosterTags(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const poster = await findAnyPoster(ctx.env, ctx.params.id);
  if (!poster || poster.deleted_at) {
    throw new ApiError(404, "not_found", "That poster does not exist.");
  }

  const body = await readJson(ctx.request);
  const tagIds = readStringArray(body, "tagIds", 20);
  await requireExistingTags(ctx.env, tagIds);
  if (poster.status === "approved" && tagIds.length === 0) {
    throw new ApiError(400, "tags_required", "An approved poster needs at least one tag.");
  }

  const now = new Date().toISOString();
  await ctx.env.DB.batch([
    ...replaceTagStatements(ctx.env, poster.id, tagIds, auth.identityId, now),
    ctx.env.DB.prepare("UPDATE posters SET updated_at = ? WHERE id = ?").bind(now, poster.id),
    auditStatement(ctx.env, {
      actorId: auth.identityId,
      action: "poster.tags.update",
      targetType: "poster",
      targetId: poster.id,
      details: { tagIds },
    }, now),
  ]);
  return posterResponse(ctx.env, poster.id);
}

export async function listTags(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  const tags = await listAdminTags(ctx.env);
  return json({ tags });
}

export async function createTag(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const body = await readJson(ctx.request);
  const name = readString(body, "name", { min: 1, max: 40, required: true });
  if (!name) throw new ApiError(400, "invalid_field", "A tag name is required.");
  const slug = slugifyTagName(name);
  if (!slug) {
    throw new ApiError(400, "invalid_name", "Use at least one letter or number in the tag name.");
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  try {
    await ctx.env.DB.batch([
      ctx.env.DB.prepare(
        "INSERT INTO tags (id, name, slug, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(id, name, slug, auth.identityId, now, now),
      auditStatement(ctx.env, {
        actorId: auth.identityId,
        action: "tag.create",
        targetType: "tag",
        targetId: id,
        details: { name, slug },
      }, now),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ApiError(409, "tag_exists", "A tag with that name already exists.");
    }
    throw error;
  }

  const tag: TagWithCount = { id, name, slug, posterCount: 0 };
  return json({ tag }, { status: 201 });
}

export async function renameTag(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const tag = await findTag(ctx.env, ctx.params.id);
  if (!tag) throw new ApiError(404, "not_found", "That tag does not exist.");

  const body = await readJson(ctx.request);
  const name = readString(body, "name", { min: 1, max: 40, required: true });
  if (!name) throw new ApiError(400, "invalid_field", "A tag name is required.");
  const slug = slugifyTagName(name);
  if (!slug) {
    throw new ApiError(400, "invalid_name", "Use at least one letter or number in the tag name.");
  }

  const now = new Date().toISOString();
  try {
    await ctx.env.DB.batch([
      ctx.env.DB.prepare(
        "UPDATE tags SET name = ?, slug = ?, updated_at = ? WHERE id = ?",
      ).bind(name, slug, now, tag.id),
      auditStatement(ctx.env, {
        actorId: auth.identityId,
        action: "tag.rename",
        targetType: "tag",
        targetId: tag.id,
        details: { from: tag.name, to: name },
      }, now),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ApiError(409, "tag_exists", "A tag with that name already exists.");
    }
    throw error;
  }

  const count = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM poster_tags pt
     JOIN posters p ON p.id = pt.poster_id
     WHERE pt.tag_id = ? AND p.deleted_at IS NULL`,
  )
    .bind(tag.id)
    .first<{ count: number }>();
  return json({ tag: { id: tag.id, name, slug, posterCount: count?.count ?? 0 } });
}

export async function deleteTag(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const tag = await findTag(ctx.env, ctx.params.id);
  if (!tag) throw new ApiError(404, "not_found", "That tag does not exist.");

  const count = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM poster_tags pt
     JOIN posters p ON p.id = pt.poster_id
     WHERE pt.tag_id = ? AND p.deleted_at IS NULL`,
  )
    .bind(tag.id)
    .first<{ count: number }>();

  // Keep the invariant that every approved poster has at least one tag. An
  // administrator can reassign the affected posters, then delete the tag.
  const wouldUntagApproved = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM poster_tags pt
     JOIN posters p ON p.id = pt.poster_id
     WHERE pt.tag_id = ?
       AND p.status = 'approved'
       AND p.deleted_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM poster_tags other
         WHERE other.poster_id = pt.poster_id AND other.tag_id <> ?
       )`,
  )
    .bind(tag.id, tag.id)
    .first<{ count: number }>();
  if ((wouldUntagApproved?.count ?? 0) > 0) {
    throw new ApiError(
      409,
      "tag_required_for_approved",
      "Some approved posters use only this tag. Assign another tag to them before deleting this one.",
    );
  }

  // The DELETE repeats the guard in SQL so a concurrent approval cannot leave
  // an approved poster without a tag between the check and the delete.
  const deleted = await ctx.env.DB.prepare(
    `DELETE FROM tags
     WHERE id = ?
       AND NOT EXISTS (
         SELECT 1 FROM poster_tags pt
         JOIN posters p ON p.id = pt.poster_id
         WHERE pt.tag_id = tags.id
           AND p.status = 'approved'
           AND p.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM poster_tags other
             WHERE other.poster_id = pt.poster_id AND other.tag_id <> tags.id
           )
       )`,
  )
    .bind(tag.id)
    .run();
  if ((deleted.meta.changes ?? 0) === 0) {
    const stillExists = await findTag(ctx.env, tag.id);
    if (!stillExists) throw new ApiError(404, "not_found", "That tag does not exist.");
    throw new ApiError(
      409,
      "tag_required_for_approved",
      "Some approved posters use only this tag. Assign another tag to them before deleting this one.",
    );
  }

  await audit(ctx.env, {
    actorId: auth.identityId,
    action: "tag.delete",
    targetType: "tag",
    targetId: tag.id,
    details: { name: tag.name, affectedPosters: count?.count ?? 0 },
  });

  return json({ ok: true, affectedPosters: count?.count ?? 0 });
}

export async function listAdmins(ctx: Ctx): Promise<Response> {
  const auth = await requireAdmin(ctx);
  const result = await ctx.env.DB.prepare(
    `SELECT a.identity_id, a.created_at, u.display_name, u.email
     FROM admins a
     LEFT JOIN users u ON u.identity_id = a.identity_id
     ORDER BY a.created_at ASC`,
  ).all<{
    identity_id: string;
    created_at: string;
    display_name: string | null;
    email: string | null;
  }>();

  const invites = await ctx.env.DB.prepare(
    "SELECT email, added_by, created_at FROM admin_invites ORDER BY created_at ASC",
  ).all<{ email: string; added_by: string | null; created_at: string }>();

  const body: AdminListResponse = {
    admins: result.results.map((row) => ({
      identityId: row.identity_id,
      displayName: row.display_name,
      email: row.email,
      createdAt: row.created_at,
      isSelf: row.identity_id === auth.identityId,
    })),
    invites: invites.results.map((row) => ({
      email: row.email,
      addedBy: row.added_by,
      createdAt: row.created_at,
    })),
  };
  return json(body);
}

export async function addAdmin(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const body = await readJson(ctx.request);
  const identityInput = readString(body, "identityId", { max: 140 });
  const emailInput = readString(body, "email", { max: 254 });
  if ((identityInput === null) === (emailInput === null)) {
    throw new ApiError(
      400,
      "invalid_field",
      "Provide either an identity id or an email address.",
    );
  }

  let identityId: string;
  let email: string | null = null;
  if (emailInput !== null) {
    email = normalizeEmail(emailInput);
    const user = await ctx.env.DB.prepare(
      "SELECT identity_id FROM users WHERE email = ?",
    )
      .bind(email)
      .first<{ identity_id: string }>();
    if (!user) {
      // The person has not signed in yet, so there is no identity id to key the
      // administrator row by. Leave an invitation that is consumed on first
      // verified-email sign-in (see finishLogin in worker/hca.ts).
      const pending = await ctx.env.DB.prepare(
        "SELECT 1 AS present FROM admin_invites WHERE email = ?",
      )
        .bind(email)
        .first<{ present: number }>();
      if (pending) {
        throw new ApiError(
          409,
          "admin_invite_exists",
          "That email already has a pending administrator invitation.",
        );
      }

      const now = new Date().toISOString();
      await ctx.env.DB.batch([
        ctx.env.DB.prepare(
          "INSERT INTO admin_invites (email, added_by, created_at) VALUES (?, ?, ?)",
        ).bind(email, auth.identityId, now),
        auditStatement(ctx.env, {
          actorId: auth.identityId,
          action: "admin.invite",
          targetType: "admin_invite",
          targetId: email,
          details: { email },
        }, now),
      ]);

      return json(
        {
          invite: {
            email,
            addedBy: auth.identityId,
            createdAt: now,
          },
        },
        { status: 201 },
      );
    }
    identityId = user.identity_id;
  } else {
    identityId = identityInput ?? "";
    if (!IDENTITY_PATTERN.test(identityId)) {
      throw new ApiError(
        400,
        "invalid_identity",
        "Use a Hack Club identity id that looks like ident!abc123.",
      );
    }
  }

  const existing = await ctx.env.DB.prepare(
    "SELECT 1 AS present FROM admins WHERE identity_id = ?",
  )
    .bind(identityId)
    .first<{ present: number }>();
  if (existing) throw new ApiError(409, "admin_exists", "That person is already an administrator.");

  const now = new Date().toISOString();
  const statements = [
    ctx.env.DB.prepare(
      "INSERT INTO admins (identity_id, added_by, created_at) VALUES (?, ?, ?)",
    ).bind(identityId, auth.identityId, now),
    auditStatement(ctx.env, {
      actorId: auth.identityId,
      action: "admin.add",
      targetType: "admin",
      targetId: identityId,
      details: email ? { via: "email", email } : { via: "identity_id" },
    }, now),
  ];
  // If a pending invitation raced with this sign-in, it is now redundant.
  if (email) {
    statements.push(
      ctx.env.DB.prepare("DELETE FROM admin_invites WHERE email = ?").bind(email),
    );
  }
  await ctx.env.DB.batch(statements);

  const user = await ctx.env.DB.prepare(
    "SELECT display_name, email FROM users WHERE identity_id = ?",
  )
    .bind(identityId)
    .first<{ display_name: string; email: string | null }>();

  return json(
    {
      admin: {
        identityId,
        displayName: user?.display_name || null,
        email: user?.email ?? email,
        createdAt: now,
        isSelf: identityId === auth.identityId,
      },
    },
    { status: 201 },
  );
}

export async function removeAdmin(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const identityId = ctx.params.identityId;
  if (!IDENTITY_PATTERN.test(identityId)) {
    throw new ApiError(400, "invalid_identity", "That identity id is not valid.");
  }

  const target = await ctx.env.DB.prepare(
    "SELECT 1 AS present FROM admins WHERE identity_id = ?",
  )
    .bind(identityId)
    .first<{ present: number }>();
  if (!target) throw new ApiError(404, "not_found", "That person is not an administrator.");

  const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS count FROM admins").first<{
    count: number;
  }>();
  if ((count?.count ?? 0) <= 1) {
    throw new ApiError(400, "last_admin", "You cannot remove the last administrator.");
  }

  // Repeat the last-admin guard in the DELETE itself so two administrators
  // removing each other at the same time cannot leave zero administrators.
  const deleted = await ctx.env.DB.prepare(
    `DELETE FROM admins
     WHERE identity_id = ?
       AND (SELECT COUNT(*) FROM admins) > 1`,
  )
    .bind(identityId)
    .run();
  if ((deleted.meta.changes ?? 0) === 0) {
    const stillExists = await ctx.env.DB.prepare(
      "SELECT 1 AS present FROM admins WHERE identity_id = ?",
    )
      .bind(identityId)
      .first<{ present: number }>();
    if (!stillExists) throw new ApiError(404, "not_found", "That person is not an administrator.");
    throw new ApiError(400, "last_admin", "You cannot remove the last administrator.");
  }

  await audit(ctx.env, {
    actorId: auth.identityId,
    action: "admin.remove",
    targetType: "admin",
    targetId: identityId,
  });

  return json({ ok: true });
}

export async function removeAdminInvite(ctx: Ctx): Promise<Response> {
  const auth = await guardAdminMutation(ctx);
  const email = normalizeEmail(ctx.params.email ?? "");

  const target = await ctx.env.DB.prepare(
    "SELECT 1 AS present FROM admin_invites WHERE email = ?",
  )
    .bind(email)
    .first<{ present: number }>();
  if (!target) {
    throw new ApiError(404, "not_found", "That email has no pending administrator invitation.");
  }

  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM admin_invites WHERE email = ?").bind(email),
    auditStatement(ctx.env, {
      actorId: auth.identityId,
      action: "admin.invite.cancel",
      targetType: "admin_invite",
      targetId: email,
      details: { email },
    }),
  ]);

  return json({ ok: true });
}

export async function cdnQuota(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  try {
    const quota: CdnQuota = await getCdnAccount(ctx.env);
    return json(quota);
  } catch (error) {
    if (error instanceof CdnError) {
      console.error("cdn_account_failed", { code: error.code, status: error.providerStatus });
    }
    throw new ApiError(502, "cdn_unavailable", "Storage information is unavailable right now.");
  }
}

export async function auditLog(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  const limitParam = Number.parseInt(ctx.url.searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(limitParam) ? Math.min(100, Math.max(1, limitParam)) : 30;

  const result = await ctx.env.DB.prepare(
    `SELECT a.id, a.action, a.target_type, a.target_id, a.details_json, a.created_at,
            a.actor_user_id, u.display_name AS actor_name
     FROM admin_audit_log a
     LEFT JOIN users u ON u.identity_id = a.actor_user_id
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ?`,
  )
    .bind(limit)
    .all<{
      id: string;
      action: string;
      target_type: string;
      target_id: string | null;
      details_json: string | null;
      created_at: string;
      actor_user_id: string;
      actor_name: string | null;
    }>();

  const entries: AuditEntry[] = result.results.map((row) => {
    let details: Record<string, unknown> | null = null;
    if (row.details_json) {
      try {
        const parsed: unknown = JSON.parse(row.details_json);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          details = parsed as Record<string, unknown>;
        }
      } catch {
        details = null;
      }
    }
    return {
      id: row.id,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      actor: {
        identityId: row.actor_user_id,
        displayName: row.actor_name || "Hack Clubber",
      },
      details,
      createdAt: row.created_at,
    };
  });

  const body: AuditListResponse = { entries };
  return json(body);
}
