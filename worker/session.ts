import { sessionSecret, sessionTtlSeconds } from "./config";
import { hmacBase64Url, randomToken, sha256Hex, timingSafeEqual } from "./crypto";
import {
  ApiError,
  assertSameOrigin,
  getCookie,
  isSecureRequest,
  serializeCookie,
  type CookieOptions,
} from "./http";
import type { Ctx } from "./router";
import type { Env } from "./types";

const HOST_SESSION_COOKIE = "__Host-posters_session";
const DEV_SESSION_COOKIE = "posters_session";

export interface AuthContext {
  identityId: string;
  displayName: string;
  email: string | null;
  csrfToken: string;
  isAdmin: boolean;
  expiresAt: string;
  sessionIdHash: string;
}

export function sessionCookieName(request: Request): string {
  return isSecureRequest(request) ? HOST_SESSION_COOKIE : DEV_SESSION_COOKIE;
}

function cookieOptions(request: Request, maxAge: number): CookieOptions {
  return {
    maxAge,
    httpOnly: true,
    secure: isSecureRequest(request),
    sameSite: "Lax",
    path: "/",
  };
}

/** The CSRF token is derived from the opaque session token. It never touches storage. */
export async function deriveCsrfToken(env: Env, sessionToken: string): Promise<string> {
  return hmacBase64Url(sessionSecret(env), `csrf:${sessionToken}`);
}

function readSessionToken(request: Request): string | null {
  return (
    getCookie(request, HOST_SESSION_COOKIE) ?? getCookie(request, DEV_SESSION_COOKIE)
  );
}

export interface CreatedSession {
  cookie: string;
  csrfToken: string;
  expiresAt: string;
}

export async function createSession(
  env: Env,
  request: Request,
  identityId: string,
): Promise<CreatedSession> {
  const token = randomToken(32);
  const idHash = await sha256Hex(token);
  const csrfToken = await deriveCsrfToken(env, token);
  const csrfTokenHash = await sha256Hex(csrfToken);
  const ttlSeconds = sessionTtlSeconds(env);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();

  await env.DB.prepare(
    `INSERT INTO sessions (id_hash, identity_id, csrf_token_hash, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(idHash, identityId, csrfTokenHash, now.toISOString(), expiresAt)
    .run();

  return {
    cookie: serializeCookie(
      sessionCookieName(request),
      token,
      cookieOptions(request, ttlSeconds),
    ),
    csrfToken,
    expiresAt,
  };
}

export async function revokeSession(env: Env, request: Request): Promise<void> {
  const token = readSessionToken(request);
  if (!token) return;
  const idHash = await sha256Hex(token);
  await env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(idHash).run();
}

export function clearSessionCookie(request: Request): string {
  return serializeCookie(
    sessionCookieName(request),
    "",
    cookieOptions(request, 0),
  );
}

export async function getAuth(env: Env, request: Request): Promise<AuthContext | null> {
  const token = readSessionToken(request);
  if (!token) return null;

  const idHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT s.identity_id, s.csrf_token_hash, s.expires_at, u.display_name, u.email,
            EXISTS(SELECT 1 FROM admins a WHERE a.identity_id = s.identity_id) AS is_admin
     FROM sessions s
     JOIN users u ON u.identity_id = s.identity_id
     WHERE s.id_hash = ? AND s.expires_at > ?`,
  )
    .bind(idHash, new Date().toISOString())
    .first<{
      identity_id: string;
      csrf_token_hash: string;
      expires_at: string;
      display_name: string;
      email: string | null;
      is_admin: number;
    }>();

  if (!row) return null;

  const csrfToken = await deriveCsrfToken(env, token);
  const csrfHash = await sha256Hex(csrfToken);
  if (!timingSafeEqual(csrfHash, row.csrf_token_hash)) return null;

  return {
    identityId: row.identity_id,
    displayName: row.display_name,
    email: row.email,
    csrfToken,
    isAdmin: row.is_admin === 1,
    expiresAt: row.expires_at,
    sessionIdHash: idHash,
  };
}

export async function requireAuth(ctx: Ctx): Promise<AuthContext> {
  const auth = await getAuth(ctx.env, ctx.request);
  if (!auth) {
    throw new ApiError(401, "not_authenticated", "Sign in with Hack Club to continue.");
  }
  return auth;
}

export async function requireAdmin(ctx: Ctx): Promise<AuthContext> {
  const auth = await requireAuth(ctx);
  if (!auth.isAdmin) {
    throw new ApiError(403, "forbidden", "Only administrators can do that.");
  }
  return auth;
}

export function assertCsrf(ctx: Ctx, auth: AuthContext): void {
  const header = ctx.request.headers.get("X-CSRF-Token");
  if (!header || !timingSafeEqual(header, auth.csrfToken)) {
    throw new ApiError(403, "csrf_failed", "Refresh the page and try again.");
  }
}

/**
 * Standard guard for authenticated state-changing requests:
 * same origin, valid session and a matching session-bound CSRF token.
 */
export async function guardMutation(ctx: Ctx): Promise<AuthContext> {
  assertSameOrigin(ctx.request, ctx.env);
  const auth = await requireAuth(ctx);
  assertCsrf(ctx, auth);
  return auth;
}

export async function guardAdminMutation(ctx: Ctx): Promise<AuthContext> {
  const auth = await guardMutation(ctx);
  if (!auth.isAdmin) {
    throw new ApiError(403, "forbidden", "Only administrators can do that.");
  }
  return auth;
}
