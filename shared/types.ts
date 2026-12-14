// Shapes returned by the API. The Worker and the React app share these types
// so that a change to a response shape is a compile error on both sides.

export type PosterStatus = "pending" | "approved" | "rejected";
export type CdnCleanupStatus = "not_requested" | "deleted" | "failed";

export interface TagSummary {
  id: string;
  name: string;
  slug: string;
}

export interface TagWithCount extends TagSummary {
  posterCount: number;
}

export interface CreatorSummary {
  identityId: string;
  displayName: string;
}

export interface PosterSummary {
  id: string;
  title: string;
  description: string | null;
  altText: string | null;
  cdnUrl: string;
  width: number | null;
  height: number | null;
  createdAt: string;
  creator: CreatorSummary;
  tags: TagSummary[];
}

export interface PosterFileInfo {
  name: string;
  mimeType: string;
  size: number;
}

export interface PosterAdmin extends PosterSummary {
  status: PosterStatus;
  rejectionReason: string | null;
  reviewedBy: CreatorSummary | null;
  reviewedAt: string | null;
  file: PosterFileInfo;
  cdnUploadId: string;
  cleanupStatus: CdnCleanupStatus;
  deletedAt: string | null;
  updatedAt: string;
}

export interface SessionInfo {
  authenticated: boolean;
  csrfToken: string | null;
  user: (CreatorSummary & { email: string | null; initials: string }) | null;
  isAdmin: boolean;
  expiresAt: string | null;
  uploadLimitBytes: number;
}

export interface PosterListResponse {
  posters: PosterSummary[];
  nextCursor: string | null;
}

export interface TagListResponse {
  tags: TagWithCount[];
}

export interface PosterResponse {
  poster: PosterSummary;
}

export interface SubmissionListResponse {
  submissions: PosterAdmin[];
}

export interface AdminPosterListResponse {
  posters: PosterAdmin[];
}

export interface AdminInviteSummary {
  email: string;
  addedBy: string | null;
  createdAt: string;
}

export interface AdminListResponse {
  admins: Array<{
    identityId: string;
    displayName: string | null;
    email: string | null;
    createdAt: string;
    isSelf: boolean;
  }>;
  invites: AdminInviteSummary[];
}

export interface CdnQuota {
  quotaTier: string;
  storageUsed: number;
  storageLimit: number;
}

export interface AuditEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  actor: CreatorSummary | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface AuditListResponse {
  entries: AuditEntry[];
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}
