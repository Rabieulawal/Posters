// Minimal D1 typing. Only the parts the application uses are declared, so the
// code type-checks without the DOM/Workers global type conflict.

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: {
    changes?: number;
    last_row_id?: number;
    duration?: number;
  };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(columnName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;

  // Public configuration (wrangler vars).
  APP_BASE_URL?: string;
  MAX_UPLOAD_BYTES?: string;
  SESSION_TTL_DAYS?: string;
  MAX_UPLOADS_PER_HOUR?: string;
  MAX_PENDING_PER_USER?: string;
  CDN_BASE_URL?: string;
  HCA_ISSUER?: string;

  // Secrets (wrangler secret put or .dev.vars).
  HCA_CLIENT_ID?: string;
  HCA_CLIENT_SECRET?: string;
  CDN_API_KEY?: string;
  SESSION_SECRET?: string;
  INITIAL_ADMIN_ID?: string;
  INITIAL_ADMIN_EMAIL?: string;
}

export interface UserRow {
  identity_id: string;
  display_name: string;
  email: string | null;
  created_at: string;
  updated_at: string;
}

export interface PosterRow {
  id: string;
  title: string;
  description: string | null;
  alt_text: string | null;
  original_filename: string;
  mime_type: string;
  file_size: number;
  cdn_upload_id: string;
  cdn_url: string;
  width: number | null;
  height: number | null;
  created_by: string;
  creator_name: string | null;
  status: string;
  rejection_reason: string | null;
  reviewed_by: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  cdn_cleanup_status: string;
}

export interface TagRow {
  id: string;
  name: string;
  slug: string;
  poster_count?: number;
  created_at?: string;
}
