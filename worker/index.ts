import { ApiError, errorResponse } from "./http";
import { createRouter, type RouteDefinition } from "./router";
import type { Env } from "./types";
import { callback, login, logout } from "./routes/auth";
import {
  downloadPoster,
  getPoster,
  getPosters,
  getSession,
  getTags,
} from "./routes/public";
import { createPoster, mySubmission, mySubmissions } from "./routes/user";
import {
  addAdmin,
  approvePoster,
  auditLog,
  cdnQuota,
  createTag,
  deletePoster,
  deleteTag,
  getAdminPoster,
  listAdmins,
  listQueue,
  listTags,
  rejectPoster,
  removeAdmin,
  removeAdminInvite,
  renameTag,
  replacePosterTags,
  retryCdnCleanup,
} from "./routes/admin";

const routes: RouteDefinition[] = [
  // Authentication
  { method: "GET", path: "/auth/login", handler: login },
  { method: "GET", path: "/auth/callback", handler: callback },
  { method: "POST", path: "/api/auth/logout", handler: logout },

  // Public
  { method: "GET", path: "/api/session", handler: getSession },
  { method: "GET", path: "/api/tags", handler: getTags },
  { method: "GET", path: "/api/posters", handler: getPosters },
  { method: "GET", path: "/api/posters/:id", handler: getPoster },
  { method: "GET", path: "/api/posters/:id/download", handler: downloadPoster },

  // Signed-in users
  { method: "POST", path: "/api/posters", handler: createPoster },
  { method: "GET", path: "/api/my-submissions", handler: mySubmissions },
  { method: "GET", path: "/api/my-submissions/:id", handler: mySubmission },

  // Administrators
  { method: "GET", path: "/api/admin/posters", handler: listQueue },
  { method: "GET", path: "/api/admin/posters/:id", handler: getAdminPoster },
  { method: "POST", path: "/api/admin/posters/:id/approve", handler: approvePoster },
  { method: "POST", path: "/api/admin/posters/:id/reject", handler: rejectPoster },
  { method: "DELETE", path: "/api/admin/posters/:id", handler: deletePoster },
  { method: "PUT", path: "/api/admin/posters/:id/tags", handler: replacePosterTags },
  { method: "POST", path: "/api/admin/posters/:id/cdn-cleanup", handler: retryCdnCleanup },
  { method: "GET", path: "/api/admin/tags", handler: listTags },
  { method: "POST", path: "/api/admin/tags", handler: createTag },
  { method: "PATCH", path: "/api/admin/tags/:id", handler: renameTag },
  { method: "DELETE", path: "/api/admin/tags/:id", handler: deleteTag },
  { method: "GET", path: "/api/admin/admins", handler: listAdmins },
  { method: "POST", path: "/api/admin/admins", handler: addAdmin },
  { method: "DELETE", path: "/api/admin/admins/:identityId", handler: removeAdmin },
  { method: "DELETE", path: "/api/admin/invites/:email", handler: removeAdminInvite },
  { method: "GET", path: "/api/admin/cdn-quota", handler: cdnQuota },
  { method: "GET", path: "/api/admin/audit", handler: auditLog },
];

const route = createRouter(routes);

export default {
  async fetch(
    request: Request,
    env: Env,
    executionCtx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response> {
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith("/api/") || url.pathname === "/api";
    const isAuth = url.pathname.startsWith("/auth/");

    if (!isApi && !isAuth) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Not found", { status: 404 });
    }

    try {
      const response = await route({
        request,
        env,
        url,
        params: {},
        waitUntil: (promise) => executionCtx.waitUntil(promise),
      });
      if (response) return response;
      return errorResponse(
        new ApiError(404, "not_found", "That endpoint does not exist."),
      );
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error);

      console.error("unhandled_api_error", {
        name: error instanceof Error ? error.name : "unknown",
        path: url.pathname,
      });
      return errorResponse(
        new ApiError(500, "internal_error", "Something went wrong. Please try again."),
      );
    }
  },
};
