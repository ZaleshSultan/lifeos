import { academicTimestamp } from "./academic-concierge.js";
import {
  resolveStudyPlannerSettings,
  type StudyPlannerSettings,
  type StudyPlannerWorkItem,
  type StudyPlannerCommitment,
} from "./study-planner.js";

export class StudyPlannerValidationError extends Error {
  constructor() {
    super("study_planner_invalid_input");
  }
}
export interface StudyPlannerProgress {
  completedMinutes: number;
  done: boolean;
  fingerprint: string;
  /** Owner's total effort estimate; does not change the source task or LMS. */
  estimatedMinutes?: number | null;
}
export interface StudyPlannerState {
  revision: number;
  settings: StudyPlannerSettings;
  items: StudyPlannerWorkItem[];
  commitments: StudyPlannerCommitment[];
  progress: Record<string, StudyPlannerProgress>;
}
export type StudyPlannerMutation =
  | {
      expectedRevision: number;
      action: "settings";
      settings: StudyPlannerSettings;
    }
  | {
      expectedRevision: number;
      action: "upsert_item";
      item: StudyPlannerWorkItem;
    }
  | {
      expectedRevision: number;
      action: "import_items";
      items: StudyPlannerWorkItem[];
    }
  | {
      expectedRevision: number;
      action: "upsert_commitment";
      commitment: StudyPlannerCommitment;
    }
  | { expectedRevision: number; action: "remove_commitment"; id: string }
  | {
      expectedRevision: number;
      action: "estimate_item";
      id: string;
      estimatedMinutes: number | null;
    }
  | {
      expectedRevision: number;
      action: "complete_item";
      id: string;
      completedMinutes?: number;
      done?: boolean;
    };

function fail(): never {
  throw new StudyPlannerValidationError();
}
function object(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail();
  const result = value as Record<string, unknown>;
  if (Object.keys(result).some((key) => !allowed.includes(key))) return fail();
  return result;
}
function text(value: unknown, max: number): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)
  )
    return fail();
  return value.trim();
}
export function studyPlannerId(value: unknown): string {
  const id = text(value, 180);
  if (!/^[A-Za-z0-9][A-Za-z0-9:_.-]*$/u.test(id)) return fail();
  return id;
}
function integer(value: unknown, max = 10080): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > max
  )
    return fail();
  return value;
}
function timestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  try {
    return academicTimestamp(value);
  } catch {
    return fail();
  }
}
function optionalText(value: unknown, max: number): string | null {
  return value === null || value === undefined || value === ""
    ? null
    : text(value, max);
}
export function parseStudyPlannerItem(input: unknown): StudyPlannerWorkItem {
  const v = object(input, [
    "id",
    "title",
    "kind",
    "courseId",
    "courseTitle",
    "dueAt",
    "classStartsAt",
    "estimatedMinutes",
    "completedMinutes",
    "status",
    "source",
    "sourceRef",
  ]);
  if (
    !["assignment", "reading", "exam_preparation", "task"].includes(
      String(v.kind),
    ) ||
    !["open", "done", "cancelled"].includes(String(v.status)) ||
    !["manual", "syllabus"].includes(String(v.source))
  )
    return fail();
  const estimatedMinutes =
    v.estimatedMinutes === null ? null : integer(v.estimatedMinutes);
  if (estimatedMinutes === 0) return fail();
  const completedMinutes = integer(v.completedMinutes ?? 0);
  if (estimatedMinutes !== null && completedMinutes > estimatedMinutes)
    return fail();
  const id = studyPlannerId(v.id);
  if (/^(?:task|lms|assessment):/u.test(id)) return fail();
  return {
    id,
    title: text(v.title, 500),
    kind: v.kind as StudyPlannerWorkItem["kind"],
    courseId: v.courseId == null ? null : studyPlannerId(v.courseId),
    courseTitle: optionalText(v.courseTitle, 240),
    dueAt: timestamp(v.dueAt),
    classStartsAt: timestamp(v.classStartsAt),
    estimatedMinutes,
    completedMinutes,
    status: v.status as StudyPlannerWorkItem["status"],
    source: String(v.source),
    sourceRef: optionalText(v.sourceRef, 1200),
  };
}
export function parseStudyPlannerCommitment(
  input: unknown,
): StudyPlannerCommitment {
  const v = object(input, ["id", "title", "kind", "startsAt", "endsAt"]);
  if (!["gym", "personal", "event"].includes(String(v.kind))) return fail();
  const startsAt = timestamp(v.startsAt),
    endsAt = timestamp(v.endsAt);
  if (
    !startsAt ||
    !endsAt ||
    Date.parse(endsAt) <= Date.parse(startsAt) ||
    Date.parse(endsAt) - Date.parse(startsAt) > 31 * 86400000
  )
    return fail();
  return {
    id: studyPlannerId(v.id),
    title: text(v.title, 500),
    kind: String(v.kind),
    startsAt,
    endsAt,
  };
}
function settings(value: unknown): StudyPlannerSettings {
  const v = object(value, [
    "horizonDays",
    "dayStartHour",
    "dayEndHour",
    "maxStudyMinutesPerDay",
    "blockMinutes",
    "breakMinutes",
    "transitionMinutes",
    "deadlineBufferMinutes",
  ]);
  try {
    return resolveStudyPlannerSettings(v as Partial<StudyPlannerSettings>);
  } catch {
    return fail();
  }
}
export function parseStudyPlannerMutation(
  input: unknown,
): StudyPlannerMutation {
  const v = object(input, [
    "expectedRevision",
    "action",
    "settings",
    "item",
    "items",
    "commitment",
    "id",
    "completedMinutes",
    "estimatedMinutes",
    "done",
  ]);
  const expectedRevision = integer(v.expectedRevision, 2147483646);
  const action = v.action;
  const allowed: Record<string, string[]> = {
    settings: ["settings"],
    upsert_item: ["item"],
    import_items: ["items"],
    upsert_commitment: ["commitment"],
    remove_commitment: ["id"],
    estimate_item: ["id", "estimatedMinutes"],
    complete_item: ["id", "completedMinutes", "done"],
  };
  if (
    typeof action !== "string" ||
    !Object.hasOwn(allowed, action) ||
    Object.keys(v).some(
      (key) =>
        !["action", "expectedRevision", ...allowed[action]].includes(key),
    )
  )
    return fail();
  if (action === "settings")
    return { expectedRevision, action, settings: settings(v.settings) };
  if (action === "upsert_item")
    return { expectedRevision, action, item: parseStudyPlannerItem(v.item) };
  if (action === "upsert_commitment")
    return {
      expectedRevision,
      action,
      commitment: parseStudyPlannerCommitment(v.commitment),
    };
  if (action === "remove_commitment")
    return { expectedRevision, action, id: studyPlannerId(v.id) };
  if (action === "estimate_item") {
    const estimatedMinutes =
      v.estimatedMinutes === null ? null : integer(v.estimatedMinutes);
    if (estimatedMinutes === 0) return fail();
    return {
      expectedRevision,
      action,
      id: studyPlannerId(v.id),
      estimatedMinutes,
    };
  }
  if (action === "import_items") {
    if (!Array.isArray(v.items) || !v.items.length || v.items.length > 100)
      return fail();
    const items = v.items.map(parseStudyPlannerItem);
    if (new Set(items.map((item) => item.id)).size !== items.length)
      return fail();
    return { expectedRevision, action, items };
  }
  if (v.done === undefined && v.completedMinutes === undefined) return fail();
  if (v.done !== undefined && typeof v.done !== "boolean") return fail();
  return {
    expectedRevision,
    action: "complete_item",
    id: studyPlannerId(v.id),
    ...(v.completedMinutes === undefined
      ? {}
      : { completedMinutes: integer(v.completedMinutes) }),
    ...(v.done === undefined ? {} : { done: v.done as boolean }),
  };
}
export function emptyStudyPlannerState(): StudyPlannerState {
  return {
    revision: 0,
    settings: resolveStudyPlannerSettings({}),
    items: [],
    commitments: [],
    progress: {},
  };
}
export function parseStudyPlannerState(
  input: unknown,
  revision: number,
): StudyPlannerState {
  const v = object(input, ["settings", "items", "commitments", "progress"]);
  if (
    !Array.isArray(v.items) ||
    v.items.length > 500 ||
    !Array.isArray(v.commitments) ||
    v.commitments.length > 300
  )
    return fail();
  const items = v.items.map(parseStudyPlannerItem),
    commitments = v.commitments.map(parseStudyPlannerCommitment);
  if (
    new Set(items.map((item) => item.id)).size !== items.length ||
    new Set(commitments.map((item) => item.id)).size !== commitments.length
  )
    return fail();
  if (
    !v.progress ||
    typeof v.progress !== "object" ||
    Array.isArray(v.progress) ||
    Object.keys(v.progress).length > 1000
  )
    return fail();
  const progress: Record<string, StudyPlannerProgress> = {};
  for (const [key, value] of Object.entries(v.progress)) {
    const p = object(value, [
      "completedMinutes",
      "done",
      "fingerprint",
      "estimatedMinutes",
    ]);
    if (typeof p.done !== "boolean") return fail();
    const estimatedMinutes =
      p.estimatedMinutes === undefined || p.estimatedMinutes === null
        ? p.estimatedMinutes
        : integer(p.estimatedMinutes);
    if (estimatedMinutes === 0) return fail();
    progress[studyPlannerId(key)] = {
      completedMinutes: integer(p.completedMinutes),
      done: p.done,
      fingerprint: text(p.fingerprint, 1400),
      ...(estimatedMinutes === undefined ? {} : { estimatedMinutes }),
    };
  }
  return {
    revision: integer(revision, 2147483646),
    settings: settings(v.settings),
    items,
    commitments,
    progress,
  };
}
export function studyWorkFingerprint(item: StudyPlannerWorkItem): string {
  // An owner's estimate and actual effort survive changes to a source estimate.
  // A changed title, deadline or lesson invalidates completion of the old work.
  return JSON.stringify([
    item.title,
    item.dueAt,
    item.classStartsAt ?? null,
    item.source,
  ]);
}
