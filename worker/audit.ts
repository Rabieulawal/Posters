import type { D1PreparedStatement, Env } from "./types";

export interface AuditInput {
  actorId: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details?: Record<string, unknown>;
}

export function auditStatement(
  env: Env,
  input: AuditInput,
  now = new Date().toISOString(),
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO admin_audit_log
       (id, actor_user_id, action, target_type, target_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    input.actorId,
    input.action,
    input.targetType,
    input.targetId,
    input.details ? JSON.stringify(input.details) : null,
    now,
  );
}

export async function audit(env: Env, input: AuditInput): Promise<void> {
  await auditStatement(env, input).run();
}
