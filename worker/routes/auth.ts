import { ApiError, assertSameOrigin, redirect } from "../http";
import { clearOauthCookies, finishLogin, startLogin } from "../hca";
import type { Ctx } from "../router";
import {
  assertCsrf,
  clearSessionCookie,
  getAuth,
  revokeSession,
} from "../session";

export async function login(ctx: Ctx): Promise<Response> {
  const start = await startLogin(ctx.env, ctx.request);
  return externalRedirect(start.location, [start.cookie]);
}

function externalRedirect(location: string, cookies: string[]): Response {
  const headers = new Headers();
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export async function callback(ctx: Ctx): Promise<Response> {
  try {
    const result = await finishLogin(ctx.env, ctx.request);
    return redirect(result.location, [result.sessionCookie, ...result.clearCookies]);
  } catch (error) {
    const code = error instanceof ApiError ? error.code : "auth_failed";
    console.error("auth_callback_failed", { code });
    return redirect(`/?auth_error=${encodeURIComponent(code)}`, clearOauthCookies(ctx.request));
  }
}

export async function logout(ctx: Ctx): Promise<Response> {
  assertSameOrigin(ctx.request, ctx.env);
  const auth = await getAuth(ctx.env, ctx.request);
  if (auth) assertCsrf(ctx, auth);
  await revokeSession(ctx.env, ctx.request);

  const headers = new Headers();
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.append("Set-Cookie", clearSessionCookie(ctx.request));
  return new Response(null, { status: 204, headers });
}
