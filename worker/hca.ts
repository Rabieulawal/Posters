import { appOrigin, hcaIssuer, redirectUri, sessionSecret } from "./config";
import {
  base64UrlToString,
  hmacBase64Url,
  randomToken,
  stringToBase64Url,
  timingSafeEqual,
} from "./crypto";
import {
  ApiError,
  cleanDisplayName,
  getCookie,
  isSecureRequest,
  safeNextPath,
  serializeCookie,
} from "./http";
import { decodeJwt, validateClaims, verifyJwtSignature } from "./jwt";
import { createSession, revokeSession } from "./session";
import type { Env } from "./types";

interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
}

interface OauthCookiePayload {
  s: string;
  n: string;
  x: string;
  e: number;
}

interface CachedDiscovery {
  value: OidcDiscovery;
  expiresAt: number;
}

const discoveryCache = new Map<string, CachedDiscovery>();
const jwksCache = new Map<string, { keys: unknown[]; expiresAt: number }>();

const HOST_OAUTH_COOKIE = "__Host-posters_oauth";
const DEV_OAUTH_COOKIE = "posters_oauth";

function oauthCookieName(request: Request): string {
  return isSecureRequest(request) ? HOST_OAUTH_COOKIE : DEV_OAUTH_COOKIE;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Only store an email that HCA has marked as verified. */
function verifiedEmail(raw: unknown, verified: unknown): string | null {
  if (typeof raw !== "string" || verified !== true) return null;
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function requireHttpsUrl(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new ApiError(500, "auth_misconfigured", `Hack Club Auth has no ${label}.`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ApiError(500, "auth_misconfigured", `Hack Club Auth has an invalid ${label}.`);
  }
  if (url.protocol !== "https:") {
    throw new ApiError(500, "auth_misconfigured", `Hack Club Auth has an insecure ${label}.`);
  }
  return url.toString();
}

async function fetchJson(url: string, init: RequestInit, timeoutMs = 15_000): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new ApiError(
      503,
      "auth_unavailable",
      "Hack Club sign-in is unavailable right now. Please try again.",
    );
  }
  if (!response.ok) {
    throw new ApiError(
      502,
      "auth_unavailable",
      "Hack Club sign-in could not complete. Please try again.",
    );
  }
  try {
    return await response.json();
  } catch {
    throw new ApiError(
      502,
      "auth_unavailable",
      "Hack Club sign-in returned an unexpected response.",
    );
  }
}

async function getDiscovery(env: Env): Promise<OidcDiscovery> {
  const issuer = hcaIssuer(env);
  const cached = discoveryCache.get(issuer);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const document = await fetchJson(
    `${issuer}/.well-known/openid-configuration`,
    { headers: { Accept: "application/json" } },
  );
  if (!isRecord(document)) {
    throw new ApiError(500, "auth_misconfigured", "Hack Club Auth discovery is not valid.");
  }
  if (document.issuer !== issuer) {
    throw new ApiError(
      500,
      "auth_misconfigured",
      "Hack Club Auth discovery has an unexpected issuer.",
    );
  }

  const discovery: OidcDiscovery = {
    issuer,
    authorization_endpoint: requireHttpsUrl(
      document.authorization_endpoint,
      "authorization endpoint",
    ),
    token_endpoint: requireHttpsUrl(document.token_endpoint, "token endpoint"),
    jwks_uri: requireHttpsUrl(document.jwks_uri, "JWKS endpoint"),
  };
  if (typeof document.userinfo_endpoint === "string") {
    discovery.userinfo_endpoint = requireHttpsUrl(
      document.userinfo_endpoint,
      "userinfo endpoint",
    );
  }

  discoveryCache.set(issuer, { value: discovery, expiresAt: Date.now() + 60 * 60 * 1000 });
  return discovery;
}

async function getJwks(uri: string, forceRefresh = false): Promise<unknown[]> {
  const cached = jwksCache.get(uri);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.keys;

  const document = await fetchJson(uri, { headers: { Accept: "application/json" } });
  if (!isRecord(document) || !Array.isArray(document.keys)) {
    throw new ApiError(502, "auth_unavailable", "Hack Club sign-in keys are unavailable.");
  }
  jwksCache.set(uri, { keys: document.keys, expiresAt: Date.now() + 60 * 60 * 1000 });
  return document.keys;
}

async function readIdentityClaims(
  idToken: string,
  discovery: OidcDiscovery,
  env: Env,
  nonce: string,
): Promise<Record<string, unknown>> {
  const clientId = env.HCA_CLIENT_ID;
  if (!clientId) {
    throw new ApiError(500, "auth_misconfigured", "Hack Club sign-in is not configured.");
  }

  const decoded = decodeJwt(idToken);
  let keys = await getJwks(discovery.jwks_uri);
  try {
    await verifyJwtSignature(decoded, keys);
  } catch {
    keys = await getJwks(discovery.jwks_uri, true);
    await verifyJwtSignature(decoded, keys);
  }

  validateClaims(decoded.payload, {
    issuer: discovery.issuer,
    audience: clientId,
    nonce,
  });
  return decoded.payload;
}

async function exchangeCode(
  env: Env,
  request: Request,
  discovery: OidcDiscovery,
  code: string,
): Promise<Record<string, unknown>> {
  const clientId = env.HCA_CLIENT_ID;
  const clientSecret = env.HCA_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new ApiError(500, "auth_misconfigured", "Hack Club sign-in is not configured.");
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri(env, request),
    code,
    grant_type: "authorization_code",
  });

  const document = await fetchJson(discovery.token_endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });

  if (!isRecord(document) || typeof document.id_token !== "string") {
    throw new ApiError(
      502,
      "auth_unavailable",
      "Hack Club sign-in did not return an identity token.",
    );
  }
  return document;
}

function encodeState(payload: OauthCookiePayload): string {
  return stringToBase64Url(JSON.stringify(payload));
}

async function signState(env: Env, encoded: string): Promise<string> {
  return hmacBase64Url(sessionSecret(env), `oauth:${encoded}`);
}

export function clearOauthCookies(request: Request): string[] {
  const options = {
    maxAge: 0,
    httpOnly: true,
    secure: isSecureRequest(request),
    sameSite: "Lax" as const,
    path: "/",
  };
  return [
    serializeCookie(HOST_OAUTH_COOKIE, "", options),
    serializeCookie(DEV_OAUTH_COOKIE, "", options),
  ];
}

export interface LoginStart {
  location: string;
  cookie: string;
}

export async function startLogin(env: Env, request: Request): Promise<LoginStart> {
  if (!env.HCA_CLIENT_ID || !env.HCA_CLIENT_SECRET) {
    throw new ApiError(503, "auth_not_configured", "Hack Club sign-in is not configured yet.");
  }
  // Validate the secret early, so a bad deployment fails at login, not at callback.
  sessionSecret(env);
  const discovery = await getDiscovery(env);

  const state = randomToken(32);
  const nonce = randomToken(32);
  const next = safeNextPath(new URL(request.url).searchParams.get("next"));
  const payload: OauthCookiePayload = {
    s: state,
    n: nonce,
    x: next,
    e: Date.now() + 10 * 60 * 1000,
  };
  const encoded = encodeState(payload);
  const signature = await signState(env, encoded);

  const authorize = new URL(discovery.authorization_endpoint);
  authorize.searchParams.set("client_id", env.HCA_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", redirectUri(env, request));
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", "openid profile email");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("nonce", nonce);

  const cookie = serializeCookie(oauthCookieName(request), `${encoded}.${signature}`, {
    maxAge: 600,
    httpOnly: true,
    secure: isSecureRequest(request),
    sameSite: "Lax",
    path: "/",
  });

  return { location: authorize.toString(), cookie };
}

export interface LoginFinish {
  location: string;
  sessionCookie: string;
  clearCookies: string[];
}

export async function finishLogin(
  env: Env,
  request: Request,
): Promise<LoginFinish> {
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  if (error) {
    throw new ApiError(400, "oauth_denied", "You cancelled the Hack Club sign-in.");
  }

  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  if (!code || !returnedState) {
    throw new ApiError(400, "oauth_invalid", "Hack Club sign-in returned no code.");
  }

  const cookieValue = getCookie(request, oauthCookieName(request));
  if (!cookieValue) {
    throw new ApiError(400, "state_invalid", "This sign-in link has expired. Please try again.");
  }

  const separator = cookieValue.lastIndexOf(".");
  if (separator === -1) {
    throw new ApiError(400, "state_invalid", "This sign-in link is not valid.");
  }
  const encoded = cookieValue.slice(0, separator);
  const signature = cookieValue.slice(separator + 1);
  const expectedSignature = await signState(env, encoded);
  if (!timingSafeEqual(signature, expectedSignature)) {
    throw new ApiError(400, "state_invalid", "This sign-in link is not valid.");
  }

  let payload: OauthCookiePayload;
  try {
    payload = JSON.parse(base64UrlToString(encoded)) as OauthCookiePayload;
  } catch {
    throw new ApiError(400, "state_invalid", "This sign-in link is not valid.");
  }
  if (
    typeof payload.s !== "string" ||
    typeof payload.n !== "string" ||
    typeof payload.e !== "number" ||
    payload.e < Date.now()
  ) {
    throw new ApiError(400, "state_invalid", "This sign-in link has expired. Please try again.");
  }
  if (!timingSafeEqual(returnedState, payload.s)) {
    throw new ApiError(400, "state_invalid", "This sign-in link does not match this browser.");
  }

  const discovery = await getDiscovery(env);
  const tokens = await exchangeCode(env, request, discovery, code);
  if (typeof tokens.id_token !== "string") {
    throw new ApiError(502, "identity_invalid", "Hack Club sign-in returned no identity.");
  }

  let claims: Record<string, unknown>;
  try {
    claims = await readIdentityClaims(tokens.id_token, discovery, env, payload.n);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(401, "identity_invalid", "Hack Club could not verify your identity.");
  }

  const identityId = claims.sub as string;
  const displayName = cleanDisplayName(claims.name) || cleanDisplayName(claims.nickname);
  const email = verifiedEmail(claims.email, claims.email_verified);
  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO users (identity_id, display_name, email, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(identity_id) DO UPDATE SET
       display_name = CASE
         WHEN excluded.display_name = '' THEN users.display_name
         ELSE excluded.display_name
       END,
       email = COALESCE(excluded.email, users.email),
       updated_at = excluded.updated_at`,
  )
    .bind(identityId, displayName, email, now, now)
    .run();

  // One-time bootstrap: only while no administrator exists, and only for the
  // identity or verified email in the secret. Safe against repeated or
  // concurrent requests.
  const bootstrapById = Boolean(env.INITIAL_ADMIN_ID && env.INITIAL_ADMIN_ID === identityId);
  const bootstrapEmail = env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase() ?? null;
  const bootstrapByEmail = Boolean(email && bootstrapEmail && email === bootstrapEmail);
  if (bootstrapById || bootstrapByEmail) {
    const bootstrap = await env.DB.prepare(
      `INSERT OR IGNORE INTO admins (identity_id, added_by, created_at)
       SELECT ?, NULL, ?
       WHERE NOT EXISTS (SELECT 1 FROM admins)`,
    )
      .bind(identityId, now)
      .run();
    if ((bootstrap.meta.changes ?? 0) > 0) {
      await env.DB.prepare(
        `INSERT INTO admin_audit_log
           (id, actor_user_id, action, target_type, target_id, details_json, created_at)
         VALUES (?, ?, 'admin.bootstrap', 'admin', ?, ?, ?)`,
      )
        .bind(
          crypto.randomUUID(),
          identityId,
          identityId,
          JSON.stringify({
            via: bootstrapByEmail && !bootstrapById ? "INITIAL_ADMIN_EMAIL" : "INITIAL_ADMIN_ID",
          }),
          now,
        )
        .run();
    }
  }

  // Accept a pending administrator invitation for this verified email.
  if (email) {
    const invite = await env.DB.prepare(
      "SELECT added_by FROM admin_invites WHERE email = ?",
    )
      .bind(email)
      .first<{ added_by: string | null }>();
    if (invite) {
      const accepted = await env.DB.prepare(
        `INSERT OR IGNORE INTO admins (identity_id, added_by, created_at)
         VALUES (?, ?, ?)`,
      )
        .bind(identityId, invite.added_by, now)
        .run();
      await env.DB.prepare("DELETE FROM admin_invites WHERE email = ?")
        .bind(email)
        .run();
      if ((accepted.meta.changes ?? 0) > 0) {
        await env.DB.prepare(
          `INSERT INTO admin_audit_log
             (id, actor_user_id, action, target_type, target_id, details_json, created_at)
           VALUES (?, ?, 'admin.invite.accept', 'admin', ?, ?, ?)`,
        )
          .bind(
            crypto.randomUUID(),
            identityId,
            identityId,
            JSON.stringify({ email }),
            now,
          )
          .run();
      }
    }
  }

  await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?")
    .bind(now)
    .run();

  // Rotate: a new sign-in replaces any existing application session.
  await revokeSession(env, request);
  const session = await createSession(env, request, identityId);
  return {
    location: safeNextPath(payload.x),
    sessionCookie: session.cookie,
    clearCookies: clearOauthCookies(request),
  };
}

export function externalOrigin(env: Env, request: Request): string {
  return appOrigin(env, request);
}
