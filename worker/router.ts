import type { Env } from "./types";

export interface Ctx {
  request: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
  waitUntil: (promise: Promise<unknown>) => void;
}

export type Handler = (ctx: Ctx) => Promise<Response>;

export interface RouteDefinition {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  handler: Handler;
}

interface CompiledRoute extends RouteDefinition {
  segments: string[];
}

function matchPath(
  pattern: string[],
  path: string[],
): Record<string, string> | null {
  if (pattern.length !== path.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i += 1) {
    const expected = pattern[i];
    const actual = path[i];
    if (expected.startsWith(":")) {
      if (!actual) return null;
      try {
        params[expected.slice(1)] = decodeURIComponent(actual);
      } catch {
        return null;
      }
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}

function splitPath(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

export function createRouter(routes: RouteDefinition[]) {
  const compiled: CompiledRoute[] = routes.map((route) => ({
    ...route,
    segments: splitPath(route.path),
  }));

  return async function route(ctx: Ctx): Promise<Response | null> {
    const path = splitPath(ctx.url.pathname);
    const allowed = new Set<string>();

    for (const candidate of compiled) {
      const params = matchPath(candidate.segments, path);
      if (!params) continue;
      allowed.add(candidate.method);
      if (candidate.method !== ctx.request.method) continue;
      ctx.params = params;
      return candidate.handler(ctx);
    }

    if (allowed.size > 0) {
      return new Response(
        JSON.stringify({
          error: {
            code: "method_not_allowed",
            message: `Use ${[...allowed].join(" or ")} for this path.`,
          },
        }),
        {
          status: 405,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            Allow: [...allowed].join(", "),
            "Cache-Control": "no-store",
          },
        },
      );
    }

    return null;
  };
}
