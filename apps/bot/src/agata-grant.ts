import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

export const operations = [
  "day",
  "schedule",
  "calendar",
  "deadlines",
  "grades",
  "course_reports",
  "sources",
  "workouts",
  "tasks", "projects", "goals", "habits", "progress", "finance", "workout_plan",
  "academic_results",
] as const;
export type Operation = (typeof operations)[number];
export const taskWrites = ["task_create", "task_complete", "task_reschedule"] as const;
export type TaskWrite = (typeof taskWrites)[number];
export const isTaskWrite = (op: unknown): op is TaskWrite => taskWrites.some((write) => write === op);
export type AgataScope = Operation | TaskWrite;
export const ownerIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const isOperation = (value: unknown): value is Operation =>
  operations.some((op) => op === value);
export const isScope = (value: unknown): value is AgataScope => isOperation(value) || isTaskWrite(value);
export const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest();

/** Re-read the operator-controlled grant on each request so revocation needs no restart. */
export async function authorizeAgata(
  file: string | undefined,
  authorization: string | undefined,
  op: AgataScope,
) {
  const match = authorization?.match(/^Bearer (agata1_[A-Za-z0-9_-]{43})$/);
  if (!file || !isAbsolute(file) || !match) return { error: 401 } as const;
  let grant;
  try {
    const raw = await readFile(file, "utf8");
    if (raw.length > 3000) throw new Error();
    grant = JSON.parse(raw);
  } catch {
    return { error: 401 } as const;
  }
  if (
    !grant ||
    grant.version !== 1 ||
    typeof grant.userId !== "string" ||
    !ownerIdPattern.test(grant.userId) ||
    typeof grant.tokenSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(grant.tokenSha256) ||
    !Array.isArray(grant.scopes) ||
    !grant.scopes.length ||
    !grant.scopes.every(isScope) ||
    typeof grant.expiresAt !== "string" ||
    !(Date.parse(grant.expiresAt) > Date.now()) ||
    !timingSafeEqual(tokenHash(match[1]), Buffer.from(grant.tokenSha256, "hex"))
  )
    return { error: 401 } as const;
  if (!grant.scopes.includes(op)) return { error: 403 } as const;
  return { userId: grant.userId as string } as const;
}
