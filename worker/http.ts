import { appOrigin } from "./config";
import type { Env } from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export interface JsonOptions {
  status?: number;
  headers?: HeadersInit;
  cacheControl?: string;
}

function applySecurityHeaders(headers: Headers): Headers {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return headers;
}

export function json(data: unknown, options: JsonOptions = {}): Response {
  const headers = applySecurityHeaders(new Headers(options.headers));
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", options.cacheControl ?? "no-store");
  return new Response(JSON.stringify(data), {
    status: options.status ?? 200,
    headers,
  });
}

export function errorResponse(error: ApiError): Response {
  return json(
    { error: { code: error.code, message: error.message } },
    { status: error.status },
  );
}

export function redirect(location: string, cookies: string[] = []): Response {
  if (!location.startsWith("/") || location.startsWith("//")) {
    throw new Error("Redirect target must be a relative path.");
  }
  const headers = applySecurityHeaders(new Headers());
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export function assertSameOrigin(request: Request, env: Env): void {
  const origin = request.headers.get("Origin");
  if (!origin) {
    throw new ApiError(403, "origin_required", "This request must come from the posters site.");
  }
  if (origin !== appOrigin(env, request)) {
    throw new ApiError(403, "origin_mismatch", "This request must come from the posters site.");
  }
}

export async function readJson(
  request: Request,
  maxBytes = 16_384,
): Promise<Record<string, unknown>> {
  const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    throw new ApiError(415, "unsupported_media_type", "Send this request as JSON.");
  }
  const declaredLength = Number.parseInt(request.headers.get("Content-Length") ?? "0", 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new ApiError(413, "payload_too_large", "That request is too large.");
  }
  const text = await request.text();
  if (text.length > maxBytes) {
    throw new ApiError(413, "payload_too_large", "That request is too large.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "The request body is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError(400, "invalid_json", "The request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export interface StringRule {
  min?: number;
  max: number;
  required?: boolean;
}

export function readString(
  body: Record<string, unknown>,
  key: string,
  rule: StringRule,
): string | null {
  const value = body[key];
  if (value === undefined || value === null) {
    if (rule.required) throw new ApiError(400, "invalid_field", `The ${key} field is required.`);
    return null;
  }
  if (typeof value !== "string") {
    throw new ApiError(400, "invalid_field", `The ${key} field must be text.`);
  }
  // Keep tabs and newlines; drop other control characters.
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  const min = rule.min ?? 1;
  if (cleaned.length < min || (rule.required && cleaned.length === 0)) {
    throw new ApiError(400, "invalid_field", `The ${key} field is too short.`);
  }
  if (cleaned.length > rule.max) {
    throw new ApiError(400, "invalid_field", `The ${key} field is too long.`);
  }
  return cleaned;
}

export function readStringArray(
  body: Record<string, unknown>,
  key: string,
  maxItems = 20,
): string[] {
  const value = body[key];
  if (!Array.isArray(value)) {
    throw new ApiError(400, "invalid_field", `The ${key} field must be a list.`);
  }
  if (value.length > maxItems) {
    throw new ApiError(400, "invalid_field", `Too many items in the ${key} field.`);
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new ApiError(400, "invalid_field", `The ${key} field contains an invalid item.`);
    }
    result.push(item.trim());
  }
  return [...new Set(result)];
}

export function readOptionalStringArray(
  body: Record<string, unknown>,
  key: string,
  maxItems = 20,
): string[] | null {
  if (body[key] === undefined || body[key] === null) return null;
  return readStringArray(body, key, maxItems);
}

export function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

export interface CookieOptions {
  maxAge?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Lax" | "Strict" | "None";
  path?: string;
}

export function serializeCookie(
  name: string,
  value: string,
  options: CookieOptions = {},
): string {
  const parts = [`${name}=${value}`, `Path=${options.path ?? "/"}`];
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  }
  parts.push(`SameSite=${options.sameSite ?? "Lax"}`);
  if (options.secure) parts.push("Secure");
  if (options.httpOnly) parts.push("HttpOnly");
  return parts.join("; ");
}

export function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}

/** Only allow same-site relative paths for post-login redirects. */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  if (/[\\\u0000-\u001F]/.test(raw)) return "/";
  return raw.length > 512 ? "/" : raw;
}

export function cleanDisplayName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}
