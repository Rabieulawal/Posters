import { cdnUploadError, deleteFromCdn, uploadToCdn } from "../cdn";
import { maxUploadBytes, pendingSubmissionLimit, uploadsPerHour } from "../config";
import { ApiError, json } from "../http";
import { detectImage, sanitizeFilename } from "../images";
import {
  findAnyPoster,
  listOwnPosters,
  tagsForPoster,
  tagsForPosters,
  toAdminPoster,
} from "../posters";
import type { Ctx } from "../router";
import { guardMutation, requireAuth } from "../session";
import type { SubmissionListResponse } from "../../shared/types";

function readFormString(
  form: FormData,
  key: string,
  maxLength: number,
  required = false,
): string | null {
  const raw = form.get(key);
  if (raw === null) {
    if (required) throw new ApiError(400, "invalid_field", `The ${key} field is required.`);
    return null;
  }
  if (typeof raw !== "string") {
    throw new ApiError(400, "invalid_field", `The ${key} field must be text.`);
  }
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (required && cleaned.length === 0) {
    throw new ApiError(400, "invalid_field", `The ${key} field is required.`);
  }
  if (cleaned.length > maxLength) {
    throw new ApiError(400, "invalid_field", `The ${key} field is too long.`);
  }
  return cleaned.length > 0 ? cleaned : null;
}

export async function createPoster(ctx: Ctx): Promise<Response> {
  const auth = await guardMutation(ctx);
  const maxBytes = maxUploadBytes(ctx.env);

  const contentType = (ctx.request.headers.get("Content-Type") ?? "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data")) {
    throw new ApiError(415, "unsupported_media_type", "Send the poster as a form upload.");
  }

  const declaredLength = Number.parseInt(ctx.request.headers.get("Content-Length") ?? "0", 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes + 128 * 1024) {
    throw new ApiError(413, "file_too_large", "That file is too large.");
  }

  let form: FormData;
  try {
    form = await ctx.request.formData();
  } catch {
    throw new ApiError(400, "invalid_form", "The upload could not be read. Please try again.");
  }

  const title = readFormString(form, "title", 120, true);
  const description = readFormString(form, "description", 2000);
  const altText = readFormString(form, "altText", 500);
  const rights = form.get("rightsConfirmed");
  if (rights !== "true" && rights !== "on" && rights !== "1") {
    throw new ApiError(
      400,
      "rights_required",
      "Confirm that you have the right to share this artwork.",
    );
  }

  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    throw new ApiError(400, "file_required", "Choose a poster image to upload.");
  }
  if (file.size > maxBytes) {
    throw new ApiError(413, "file_too_large", "That file is too large.");
  }

  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const recent = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS count FROM posters WHERE created_by = ? AND created_at > ?",
  )
    .bind(auth.identityId, hourAgo)
    .first<{ count: number }>();
  if ((recent?.count ?? 0) >= uploadsPerHour(ctx.env)) {
    throw new ApiError(
      429,
      "upload_rate_limited",
      "You have reached the upload limit for now. Please try again later.",
    );
  }

  const pending = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM posters
     WHERE created_by = ? AND status = 'pending' AND deleted_at IS NULL`,
  )
    .bind(auth.identityId)
    .first<{ count: number }>();
  if ((pending?.count ?? 0) >= pendingSubmissionLimit(ctx.env)) {
    throw new ApiError(
      429,
      "upload_rate_limited",
      "You have several posters waiting for review. Please wait for those to be reviewed.",
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const image = detectImage(bytes);
  if (!image) {
    throw new ApiError(
      415,
      "unsupported_file",
      "Use a JPEG, PNG or WebP image. Other file types are not accepted.",
    );
  }

  const filename = sanitizeFilename(file.name || "poster", image.extension);

  let uploaded;
  try {
    uploaded = await uploadToCdn(ctx.env, bytes, filename, image.mime);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
    const status = error instanceof Error && "providerStatus" in error ? String(error.providerStatus) : "0";
    console.error("cdn_upload_failed", { code, status });
    throw cdnUploadError(error);
  }

  const posterId = crypto.randomUUID();
  const now = new Date().toISOString();

  try {
    await ctx.env.DB.prepare(
      `INSERT INTO posters
        (id, title, description, alt_text, original_filename, mime_type, file_size,
         cdn_upload_id, cdn_url, width, height, created_by, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
      .bind(
        posterId,
        title,
        description,
        altText,
        filename,
        image.mime,
        bytes.byteLength,
        uploaded.id,
        uploaded.url,
        image.width,
        image.height,
        auth.identityId,
        now,
        now,
      )
      .run();
  } catch (error) {
    console.error("poster_insert_failed", {
      posterId,
      error: error instanceof Error ? error.message : "unknown",
    });
    const cleanup = await deleteFromCdn(ctx.env, uploaded.id);
    if (!cleanup.ok) {
      console.error("cdn_orphan_cleanup_failed", {
        uploadId: uploaded.id,
        code: cleanup.code,
      });
    }
    throw new ApiError(500, "submission_failed", "Your poster could not be saved. Please try again.");
  }

  const row = await findAnyPoster(ctx.env, posterId);
  if (!row) {
    throw new ApiError(500, "submission_failed", "Your poster could not be loaded. Please try again.");
  }
  return json({ poster: toAdminPoster(row, []) }, { status: 201 });
}

export async function mySubmissions(ctx: Ctx): Promise<Response> {
  const auth = await requireAuth(ctx);
  const rows = await listOwnPosters(ctx.env, auth.identityId);
  const tagMap = await tagsForPosters(ctx.env, rows.map((row) => row.id));
  const body: SubmissionListResponse = {
    submissions: rows.map((row) => toAdminPoster(row, tagMap.get(row.id) ?? [])),
  };
  return json(body);
}

export async function mySubmission(ctx: Ctx): Promise<Response> {
  const auth = await requireAuth(ctx);
  const row = await findAnyPoster(ctx.env, ctx.params.id);
  if (!row || row.created_by !== auth.identityId || row.deleted_at) {
    throw new ApiError(404, "not_found", "That submission does not exist.");
  }
  const tags = await tagsForPoster(ctx.env, row.id);
  return json({ poster: toAdminPoster(row, tags) });
}
