import type {
  AdminListResponse,
  AdminPosterListResponse,
  ApiErrorBody,
  AuditListResponse,
  CdnQuota,
  PosterAdmin,
  PosterListResponse,
  PosterResponse,
  SessionInfo,
  SubmissionListResponse,
  TagListResponse,
  TagWithCount,
} from "../../shared/types";

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");

  if (method !== "GET" && method !== "HEAD") {
    if (csrfToken) headers.set("X-CSRF-Token", csrfToken);
    if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      method,
      headers,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError("The server could not be reached. Check your connection.", 0, "network_error");
  }

  if (response.status === 204) return undefined as T;

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const body = payload as ApiErrorBody | null;
    throw new ApiError(
      body?.error?.message ?? "Something went wrong. Please try again.",
      response.status,
      body?.error?.code ?? "request_failed",
    );
  }

  return payload as T;
}

function encodeQuery(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export const api = {
  session: () => request<SessionInfo>("/api/session"),

  tags: () => request<TagListResponse>("/api/tags"),

  posters: (params: { tag?: string | null; cursor?: string | null; limit?: number } = {}) =>
    request<PosterListResponse>(`/api/posters${encodeQuery(params)}`),

  poster: (id: string) =>
    request<PosterResponse>(`/api/posters/${encodeURIComponent(id)}`),

  mySubmissions: () => request<SubmissionListResponse>("/api/my-submissions"),

  submitPoster: (form: FormData) =>
    request<{ poster: PosterAdmin }>("/api/posters", { method: "POST", body: form }),

  logout: () => request<void>("/api/auth/logout", { method: "POST" }),

  admin: {
    posters: (status: "pending" | "approved" | "rejected" | "deleted" | "all") =>
      request<AdminPosterListResponse>(`/api/admin/posters${encodeQuery({ status })}`),

    poster: (id: string) =>
      request<PosterResponse>(`/api/admin/posters/${encodeURIComponent(id)}`),

    approve: (id: string, tagIds: string[]) =>
      request<PosterResponse>(`/api/admin/posters/${encodeURIComponent(id)}/approve`, {
        method: "POST",
        body: JSON.stringify({ tagIds }),
      }),

    reject: (id: string, reason: string) =>
      request<PosterResponse>(`/api/admin/posters/${encodeURIComponent(id)}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      }),

    deletePoster: (id: string) =>
      request<{ ok: boolean; cleanup: string }>(
        `/api/admin/posters/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    replaceTags: (id: string, tagIds: string[]) =>
      request<{ poster: PosterAdmin }>(`/api/admin/posters/${encodeURIComponent(id)}/tags`, {
        method: "PUT",
        body: JSON.stringify({ tagIds }),
      }),

    retryCleanup: (id: string) =>
      request<{ ok: boolean; cleanup: string }>(
        `/api/admin/posters/${encodeURIComponent(id)}/cdn-cleanup`,
        { method: "POST" },
      ),

    tags: () => request<{ tags: TagWithCount[] }>("/api/admin/tags"),

    createTag: (name: string) =>
      request<{ tag: TagWithCount }>("/api/admin/tags", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),

    renameTag: (id: string, name: string) =>
      request<{ tag: TagWithCount }>(`/api/admin/tags/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }),

    deleteTag: (id: string) =>
      request<{ ok: boolean; affectedPosters: number }>(
        `/api/admin/tags/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    admins: () => request<AdminListResponse>("/api/admin/admins"),

    addAdmin: (input: { identityId?: string; email?: string }) =>
      request<
        | { admin: AdminListResponse["admins"][number] }
        | { invite: AdminListResponse["invites"][number] }
      >("/api/admin/admins", {
        method: "POST",
        body: JSON.stringify(input),
      }),

    removeAdmin: (identityId: string) =>
      request<{ ok: boolean }>(`/api/admin/admins/${encodeURIComponent(identityId)}`, {
        method: "DELETE",
      }),

    removeAdminInvite: (email: string) =>
      request<{ ok: boolean }>(`/api/admin/invites/${encodeURIComponent(email)}`, {
        method: "DELETE",
      }),

    cdnQuota: () => request<CdnQuota>("/api/admin/cdn-quota"),

    audit: (limit = 30) =>
      request<AuditListResponse>(`/api/admin/audit${encodeQuery({ limit })}`),
  },
};
