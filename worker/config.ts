import type { Env } from "./types";

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** Canonical public origin. Used for OAuth redirect URIs and origin checks. */
export function appOrigin(env: Env, request: Request): string {
  const configured = (env.APP_BASE_URL ?? "").trim();
  const candidate = configured || new URL(request.url).origin;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return new URL(request.url).origin;
    }
    return url.origin;
  } catch {
    return new URL(request.url).origin;
  }
}

export function redirectUri(env: Env, request: Request): string {
  return `${appOrigin(env, request)}/auth/callback`;
}

export function cdnBaseUrl(env: Env): string {
  const raw = (env.CDN_BASE_URL ?? "").trim() || "https://cdn.hackclub.com";
  return raw.replace(/\/+$/, "");
}

export function hcaIssuer(env: Env): string {
  const raw = (env.HCA_ISSUER ?? "").trim() || "https://auth.hackclub.com";
  return raw.replace(/\/+$/, "");
}

export function maxUploadBytes(env: Env): number {
  return parsePositiveInt(env.MAX_UPLOAD_BYTES, 8 * 1024 * 1024, 64 * 1024, 100 * 1024 * 1024);
}

export function sessionTtlSeconds(env: Env): number {
  const days = parsePositiveInt(env.SESSION_TTL_DAYS, 30, 1, 365);
  return days * 24 * 60 * 60;
}

export function uploadsPerHour(env: Env): number {
  return parsePositiveInt(env.MAX_UPLOADS_PER_HOUR, 10, 1, 100);
}

export function pendingSubmissionLimit(env: Env): number {
  return parsePositiveInt(env.MAX_PENDING_PER_USER, 10, 1, 200);
}

export function sessionSecret(env: Env): string {
  const secret = (env.SESSION_SECRET ?? "").trim();
  if (secret.length < 16) {
    throw new Error("SESSION_SECRET is not configured (needs 16 or more characters).");
  }
  return secret;
}
