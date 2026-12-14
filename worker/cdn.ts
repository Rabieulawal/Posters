import { cdnBaseUrl } from "./config";
import { ApiError } from "./http";
import type { CdnQuota } from "../shared/types";
import type { Env } from "./types";

export class CdnError extends Error {
  readonly code: string;
  readonly providerStatus: number;

  constructor(code: string, providerStatus: number, message: string) {
    super(message);
    this.name = "CdnError";
    this.code = code;
    this.providerStatus = providerStatus;
  }
}

export interface CdnUpload {
  id: string;
  url: string;
  filename: string;
  size: number;
  contentType: string;
  createdAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const value = await response.json();
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function providerCode(
  data: Record<string, unknown> | null,
  status: number,
): string {
  if (data && typeof data.code === "string" && data.code.length > 0) {
    return data.code;
  }
  // The published quota example omits `code`, so use the HTTP status as a
  // fallback for the errors that matter to an upload.
  switch (status) {
    case 401:
      return "invalid_auth";
    case 402:
      return "quota_exceeded";
    case 413:
      return "file_too_large";
    case 422:
      return "validation_failed";
    case 429:
      return "rate_limited";
    default:
      return status >= 500 ? "internal_error" : "unknown_error";
  }
}

/** Only accept URLs on the configured CDN host, under this upload's id. */
export function isAllowedCdnUrl(env: Env, uploadId: string, rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const base = new URL(cdnBaseUrl(env));
  if (url.protocol !== "https:" || url.hostname !== base.hostname) return false;
  if (url.port && url.port !== "443") return false;
  return url.pathname === `/${uploadId}` || url.pathname.startsWith(`/${uploadId}/`);
}

export async function uploadToCdn(
  env: Env,
  bytes: Uint8Array,
  filename: string,
  contentType: string,
): Promise<CdnUpload> {
  if (!env.CDN_API_KEY) {
    throw new CdnError("not_configured", 0, "CDN_API_KEY is not configured.");
  }

  const form = new FormData();
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  form.append("file", new Blob([copy], { type: contentType }), filename);

  let response: Response;
  try {
    response = await fetch(`${cdnBaseUrl(env)}/api/v4/upload`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.CDN_API_KEY}`,
        Accept: "application/json",
      },
      body: form,
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new CdnError("network_error", 0, "The poster storage did not respond.");
  }

  const data = await readJson(response);
  if (!response.ok) {
    throw new CdnError(providerCode(data, response.status), response.status, "The poster storage refused the upload.");
  }
  if (!data) {
    throw new CdnError("invalid_response", response.status, "The poster storage returned no data.");
  }

  const id = data.id;
  const url = data.url;
  if (typeof id !== "string" || id.length === 0 || id.length > 200) {
    throw new CdnError("invalid_response", response.status, "The poster storage returned no id.");
  }
  if (typeof url !== "string" || !isAllowedCdnUrl(env, id, url)) {
    throw new CdnError("invalid_response", response.status, "The poster storage returned an unexpected URL.");
  }

  return {
    id,
    url,
    filename: typeof data.filename === "string" ? data.filename : filename,
    size: typeof data.size === "number" && data.size > 0 ? data.size : bytes.byteLength,
    contentType:
      typeof data.content_type === "string" ? data.content_type : contentType,
    createdAt: typeof data.created_at === "string" ? data.created_at : null,
  };
}

export type CdnDeleteResult =
  | { ok: true; alreadyGone: boolean }
  | { ok: false; code: string };

export async function deleteFromCdn(
  env: Env,
  uploadId: string,
): Promise<CdnDeleteResult> {
  if (!env.CDN_API_KEY) return { ok: false, code: "not_configured" };
  try {
    const response = await fetch(
      `${cdnBaseUrl(env)}/api/v4/upload/${encodeURIComponent(uploadId)}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${env.CDN_API_KEY}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (response.status === 404) {
      return { ok: true, alreadyGone: true };
    }
    if (!response.ok) {
      const data = await readJson(response);
      return { ok: false, code: providerCode(data, response.status) };
    }
    return { ok: true, alreadyGone: false };
  } catch {
    return { ok: false, code: "network_error" };
  }
}

export async function getCdnAccount(env: Env): Promise<CdnQuota> {
  if (!env.CDN_API_KEY) {
    throw new CdnError("not_configured", 0, "CDN_API_KEY is not configured.");
  }
  let response: Response;
  try {
    response = await fetch(`${cdnBaseUrl(env)}/api/v4/me`, {
      headers: {
        Authorization: `Bearer ${env.CDN_API_KEY}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new CdnError("network_error", 0, "The poster storage did not respond.");
  }

  const data = await readJson(response);
  if (!response.ok) {
    throw new CdnError(
      providerCode(data, response.status),
      response.status,
      "The poster storage refused the account request.",
    );
  }
  const storageUsed = data?.storage_used;
  const storageLimit = data?.storage_limit;
  const quotaTier = data?.quota_tier;
  if (
    typeof storageUsed !== "number" ||
    typeof storageLimit !== "number" ||
    storageLimit <= 0 ||
    typeof quotaTier !== "string"
  ) {
    throw new CdnError("invalid_response", response.status, "The poster storage returned no quota.");
  }

  return {
    quotaTier,
    storageUsed: Math.max(0, storageUsed),
    storageLimit,
  };
}

/** Map storage failures to safe API errors; details stay in the Worker log. */
export function cdnUploadError(error: unknown): ApiError {
  if (!(error instanceof CdnError)) {
    return new ApiError(502, "cdn_unavailable", "Uploads are unavailable right now.");
  }
  switch (error.code) {
    case "quota_exceeded":
      return new ApiError(
        507,
        "cdn_quota_exceeded",
        "The poster archive is full right now. Please try again later.",
      );
    case "file_too_large":
      return new ApiError(
        413,
        "file_too_large",
        "This file is larger than the poster archive allows.",
      );
    case "validation_failed":
      return new ApiError(
        422,
        "cdn_rejected_file",
        "The poster storage could not accept this image.",
      );
    case "not_configured":
    case "auth_failed":
    case "invalid_auth":
      return new ApiError(
        502,
        "cdn_unavailable",
        "Uploads are not available right now. Please try again later.",
      );
    case "network_error":
      return new ApiError(
        503,
        "cdn_unavailable",
        "Uploads are not available right now. Please try again later.",
      );
    default:
      return new ApiError(502, "cdn_unavailable", "Uploads are unavailable right now.");
  }
}
