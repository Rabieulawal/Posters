import { generateKeyPairSync, sign } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import initSqlJs, { type Database } from "sql.js";
import worker from "../worker/index";
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  Env,
} from "../worker/types";

export const TEST_ORIGIN = "https://posters.test";
export const HCA_ISSUER = "https://auth.hackclub.test";
export const HCA_CLIENT_ID = "client_posters_test";
export const CDN_ORIGIN = "https://cdn.hackclub.com";

type BindValue = string | number | null | Uint8Array;

function bindValue(value: unknown): BindValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" || typeof value === "number") return value;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error(`Unsupported D1 bind value: ${typeof value}`);
}

class SqliteStatement implements D1PreparedStatement {
  constructor(
    private readonly database: Database,
    private readonly sql: string,
    private readonly params: BindValue[] = [],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteStatement(this.database, this.sql, values.map(bindValue));
  }

  async first<T = unknown>(columnName?: string): Promise<T | null> {
    const rows = this.rows();
    const row = rows[0];
    if (!row) return null;
    if (columnName) return (row[columnName] ?? null) as T | null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return {
      results: this.rows() as T[],
      success: true,
      meta: { changes: 0, duration: 0 },
    };
  }

  async run(): Promise<D1Result> {
    this.database.run(this.sql, this.params);
    return {
      results: [],
      success: true,
      meta: { changes: this.database.getRowsModified(), duration: 0 },
    };
  }

  private rows(): Record<string, unknown>[] {
    const statement = this.database.prepare(this.sql);
    try {
      statement.bind(this.params);
      const rows: Record<string, unknown>[] = [];
      while (statement.step()) rows.push(statement.getAsObject());
      return rows;
    } finally {
      statement.free();
    }
  }
}

class SqliteD1 implements D1Database {
  constructor(private readonly database: Database) {}

  prepare(query: string): D1PreparedStatement {
    return new SqliteStatement(this.database, query);
  }

  async batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    this.database.exec("BEGIN");
    try {
      const results: D1Result<T>[] = [];
      for (const statement of statements) {
        results.push((await statement.run()) as D1Result<T>);
      }
      this.database.exec("COMMIT");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    this.database.exec(query);
    return { count: 0, duration: 0 };
  }
}

const migrationsDir = path.join(process.cwd(), "migrations");
const schema = readdirSync(migrationsDir)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => readFileSync(path.join(migrationsDir, file), "utf8"))
  .join("\n");

export async function createTestDatabase(): Promise<D1Database> {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(process.cwd(), "node_modules", "sql.js", "dist", file),
  });
  const database = new SQL.Database();
  database.exec(schema);
  return new SqliteD1(database);
}

export function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    HCA_CLIENT_ID,
    HCA_CLIENT_SECRET: "client_secret_test",
    CDN_API_KEY: "cdn_test_key",
    SESSION_SECRET: "test-session-secret-with-enough-length",
    APP_BASE_URL: TEST_ORIGIN,
    MAX_UPLOAD_BYTES: "8388608",
    SESSION_TTL_DAYS: "30",
    MAX_UPLOADS_PER_HOUR: "10",
    MAX_PENDING_PER_USER: "10",
    CDN_BASE_URL: CDN_ORIGIN,
    HCA_ISSUER,
    ...overrides,
  };
}

export async function callWorker(request: Request, env: Env): Promise<Response> {
  return worker.fetch(request, env, { waitUntil: () => undefined });
}

// ---------- JWT and fake upstreams ----------

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const signingJwk: Record<string, unknown> = {
  ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
  kid: "test-key",
  alg: "RS256",
  use: "sig",
};

export const testJwks = { keys: [signingJwk] };

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

export function signIdToken(payload: Record<string, unknown>): string {
  const header = { alg: "RS256", typ: "JWT", kid: "test-key" };
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signature = sign("RSA-SHA256", Buffer.from(input), privateKey);
  return `${input}.${base64url(signature)}`;
}

export interface MockCall {
  method: string;
  url: string;
  authorization: string | null;
  body: string | null;
}

export class MockUpstream {
  readonly calls: MockCall[] = [];
  readonly uploads: Array<{ id: string; filename: string; size: number; contentType: string }> = [];
  tokenPayload: Record<string, unknown> | null = null;
  uploadFailure: { status: number; code: string } | null = null;
  deleteFailure = false;
  invalidUploadUrl = false;
  quota = { storage_used: 1024 * 1024, storage_limit: 50 * 1024 * 1024 * 1024, quota_tier: "verified" };
  imageBytes = pngBytes(200, 300);
  lastTokenBody: URLSearchParams | null = null;

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const headers = new Headers(init?.headers);
    const textBody =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof URLSearchParams
          ? init.body.toString()
          : null;
    this.calls.push({
      method,
      url: url.toString(),
      authorization: headers.get("authorization"),
      body: textBody,
    });

    if (url.hostname === "auth.hackclub.test") {
      if (url.pathname === "/.well-known/openid-configuration") {
        return jsonResponse({
          issuer: HCA_ISSUER,
          authorization_endpoint: `${HCA_ISSUER}/oauth/authorize`,
          token_endpoint: `${HCA_ISSUER}/oauth/token`,
          jwks_uri: `${HCA_ISSUER}/oauth/discovery/keys`,
          userinfo_endpoint: `${HCA_ISSUER}/oauth/userinfo`,
          id_token_signing_alg_values_supported: ["RS256"],
        });
      }
      if (url.pathname === "/oauth/discovery/keys") {
        return jsonResponse({ keys: [signingJwk] });
      }
      if (url.pathname === "/oauth/token" && method === "POST") {
        this.lastTokenBody = new URLSearchParams(textBody ?? "");
        if (!this.tokenPayload) {
          return jsonResponse({ error: "server_error" }, 500);
        }
        return jsonResponse({
          access_token: "hca_access_token",
          token_type: "Bearer",
          scope: "openid profile email",
          id_token: signIdToken(this.tokenPayload),
        });
      }
      return jsonResponse({ error: "not_found" }, 404);
    }

    if (url.hostname === "cdn.hackclub.com") {
      if (url.pathname === "/api/v4/upload" && method === "POST") {
        if (this.uploadFailure) {
          return jsonResponse(
            { error: "Upload failed", code: this.uploadFailure.code, status: this.uploadFailure.status },
            this.uploadFailure.status,
          );
        }
        const form = init?.body;
        if (!(form instanceof FormData)) {
          return jsonResponse({ error: "Missing file parameter", code: "missing_parameter" }, 400);
        }
        const file = form.get("file");
        if (!(file instanceof File)) {
          return jsonResponse({ error: "Missing file parameter", code: "missing_parameter" }, 400);
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const id = `upload-${this.uploads.length + 1}`;
        this.uploads.push({
          id,
          filename: file.name,
          size: bytes.byteLength,
          contentType: file.type,
        });
        return jsonResponse(
          {
            id,
            filename: file.name,
            size: bytes.byteLength,
            content_type: file.type,
            url: this.invalidUploadUrl
              ? "https://evil.example/upload"
              : `${CDN_ORIGIN}/${id}/${encodeURIComponent(file.name)}`,
            created_at: new Date().toISOString(),
          },
          201,
        );
      }

      if (url.pathname === "/api/v4/me" && method === "GET") {
        return jsonResponse(this.quota);
      }

      if (url.pathname.startsWith("/api/v4/upload/") && method === "DELETE") {
        if (this.deleteFailure) {
          return jsonResponse({ error: "Internal error", code: "internal_error", status: 500 }, 500);
        }
        return jsonResponse({ id: url.pathname.split("/").pop(), deleted: true });
      }

      if (method === "GET" && url.pathname.startsWith("/upload-")) {
        return new Response(this.imageBytes, {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Content-Length": String(this.imageBytes.byteLength),
          },
        });
      }

      return jsonResponse({ error: "not_found", code: "not_found" }, 404);
    }

    return jsonResponse({ error: "not_found" }, 404);
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function pngBytes(width = 800, height = 600, padding = 0): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(40 + padding);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes[24] = 8;
  bytes[25] = 6;
  return bytes;
}

// ---------- Request helpers ----------

export interface TestSession {
  cookie: string;
  csrf: string;
  session: {
    authenticated: boolean;
    isAdmin: boolean;
    user: { identityId: string; displayName: string; email: string | null } | null;
    uploadLimitBytes: number;
  };
}

function setCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

function cookiePair(cookie: string): string {
  return cookie.split(";")[0];
}

export function nonceFromOauthCookie(cookie: string): string {
  const value = cookiePair(cookie).split("=").slice(1).join("=");
  const encoded = value.split(".")[0];
  const payload = JSON.parse(Buffer.from(encoded, "base64url").toString()) as { n: string };
  return payload.n;
}

export async function apiRequest(
  env: Env,
  session: TestSession | null,
  method: string,
  path: string,
  body?: unknown,
  options: { csrf?: string | null; origin?: string } = {},
): Promise<Response> {
  const headers = new Headers();
  if (session) headers.set("Cookie", session.cookie);

  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    payload = JSON.stringify(body);
  }

  if (method !== "GET" && method !== "HEAD") {
    headers.set("Origin", options.origin ?? TEST_ORIGIN);
    const csrf = options.csrf === undefined ? session?.csrf : options.csrf;
    if (csrf) headers.set("X-CSRF-Token", csrf);
  }

  return callWorker(
    new Request(`${TEST_ORIGIN}${path}`, { method, headers, body: payload }),
    env,
  );
}

export interface LoginStart {
  oauthCookie: string;
  state: string;
  nonce: string;
  location: string;
}

export async function beginLogin(env: Env, next = "/"): Promise<LoginStart> {
  const begin = await callWorker(
    new Request(`${TEST_ORIGIN}/auth/login?next=${encodeURIComponent(next)}`),
    env,
  );
  if (begin.status !== 302) {
    throw new Error(`Login did not redirect: ${begin.status}`);
  }
  const location = begin.headers.get("Location") ?? "";
  const authorize = new URL(location);
  const state = authorize.searchParams.get("state") ?? "";
  const oauthCookie = setCookies(begin).find((cookie) =>
    cookie.includes("posters_oauth"),
  );
  if (!oauthCookie) throw new Error("No OAuth cookie was set.");
  return {
    oauthCookie,
    state,
    nonce: nonceFromOauthCookie(oauthCookie),
    location,
  };
}

export async function completeLogin(
  env: Env,
  upstream: MockUpstream,
  start: LoginStart,
  payloadOverrides: Record<string, unknown> = {},
): Promise<Response> {
  const now = Math.floor(Date.now() / 1000);
  upstream.tokenPayload = {
    iss: HCA_ISSUER,
    aud: HCA_CLIENT_ID,
    sub: "ident!tester",
    name: "Test Hacker",
    iat: now,
    exp: now + 600,
    nonce: start.nonce,
    ...payloadOverrides,
  };

  return callWorker(
    new Request(
      `${TEST_ORIGIN}/auth/callback?code=test_code&state=${encodeURIComponent(start.state)}`,
      { headers: { Cookie: cookiePair(start.oauthCookie) } },
    ),
    env,
  );
}

export async function signIn(
  env: Env,
  upstream: MockUpstream,
  identity: { sub: string; name: string; email?: string; emailVerified?: boolean },
  next = "/",
): Promise<TestSession> {
  const start = await beginLogin(env, next);
  const payloadOverrides: Record<string, unknown> = {
    sub: identity.sub,
    name: identity.name,
  };
  if (identity.email) {
    payloadOverrides.email = identity.email;
    payloadOverrides.email_verified = identity.emailVerified ?? true;
  }
  const callback = await completeLogin(env, upstream, start, payloadOverrides);
  if (callback.status !== 302) {
    throw new Error(`Callback did not redirect: ${callback.status}`);
  }
  const sessionCookie = setCookies(callback).find((cookie) =>
    cookie.includes("posters_session"),
  );
  if (!sessionCookie) throw new Error("No session cookie was set.");

  const cookie = cookiePair(sessionCookie);
  const sessionResponse = await callWorker(
    new Request(`${TEST_ORIGIN}/api/session`, { headers: { Cookie: cookie } }),
    env,
  );
  const session = (await sessionResponse.json()) as TestSession["session"] & {
    csrfToken: string;
  };
  if (!session.authenticated) throw new Error("Session was not created.");

  return { cookie, csrf: session.csrfToken, session };
}

export function uploadForm(
  bytes: Uint8Array,
  options: {
    title?: string;
    description?: string;
    altText?: string;
    filename?: string;
    mimeType?: string;
    rights?: boolean;
  } = {},
): FormData {
  const form = new FormData();
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  form.append(
    "file",
    new File([copy], options.filename ?? "poster.png", {
      type: options.mimeType ?? "image/png",
    }),
  );
  form.append("title", options.title ?? "Test poster");
  if (options.description) form.append("description", options.description);
  if (options.altText) form.append("altText", options.altText);
  form.append("rightsConfirmed", options.rights === false ? "false" : "true");
  return form;
}

export async function createTag(
  env: Env,
  session: TestSession,
  name: string,
): Promise<{ id: string; name: string; slug: string; posterCount: number }> {
  const response = await apiRequest(env, session, "POST", "/api/admin/tags", { name });
  if (response.status !== 201) {
    throw new Error(`Tag creation failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as {
    tag: { id: string; name: string; slug: string; posterCount: number };
  };
  return body.tag;
}
