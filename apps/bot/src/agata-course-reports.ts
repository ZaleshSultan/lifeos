import { DateTime } from "luxon";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { redactAiText } from "./planning-context.js";

const reportStatuses = new Set([
  "ready",
  "reported",
  "awaiting_exam",
  "awaiting_grades",
  "unconfirmed",
]);

/** The list view of the Moodle course reports, after the owner was resolved. */
export interface CourseReportList {
  syncedAt: string | null;
  coverage: string;
  courses: ReadonlyArray<{
    title: string;
    status: string;
    final: number | string | null;
    total: number | string | null;
    regterm?: number | string | null;
    overviewGrade?: number;
    overviewSyncedAt?: string;
    syncedAt?: string | null;
    coverage?: string | null;
  }>;
}

export type CourseReportReader = (ownerId: string) => Promise<CourseReportList>;

async function gradeOverview(owner: string, path: string) {
  let handle;
  try {
    handle = await open(path, "r");
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 128 * 1024) return null;
    const saved = JSON.parse(await handle.readFile("utf8"));
    const stamp = timestamp(saved?.observedAt);
    const age = stamp ? Date.now() - Date.parse(stamp) : Number.NaN;
    if (saved?.version !== 1 || saved.source !== "moodle_grade_overview" ||
        saved.owner !== owner || !stamp || !(age >= -300_000 && age <= 6 * 3600_000) ||
        !saved.grades || typeof saved.grades !== "object" || Array.isArray(saved.grades)) return null;
    return { stamp, grades: saved.grades as Record<string, unknown> };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** The report worker publishes its bounded snapshot by atomic replacement. */
export async function ownerCourseReports(owner: string, chat: number | null, file = join(
  homedir(), ".local", "state", "lifeos-course-reports", "report-view.json",
)): Promise<CourseReportList> {
  const empty = { syncedAt: null, coverage: "unknown", courses: [] };
  if (!chat) return empty;
  let handle;
  try {
    handle = await open(file, "r");
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error("Invalid report size");
    const view = JSON.parse(await handle.readFile("utf8"));
    if (view?.owner !== owner || view?.chat !== String(chat)) return empty;
    if (!Array.isArray(view.courses)) throw new Error("Invalid report shape");
    const overview = await gradeOverview(owner, join(dirname(file), "grade-overview.json"));
    return {
      syncedAt: timestamp(view.syncedAt),
      coverage: coverage(view.coverage),
      courses: view.courses.filter((row: Record<string, unknown>) => typeof row?.title === "string" &&
        reportStatuses.has(String(row.status))).map((row: NonNullable<typeof view.courses[number]>) => {
          const id = String(row.moodleCourseId);
          const grade = /^[1-9]\d{0,15}$/.test(id) ? overview?.grades[id] : null;
          return {
            title: row.title, status: row.status, final: mark(row.final), total: mark(row.total),
            regterm: mark(row.registers?.regterm?.value), syncedAt: row.syncedAt, coverage: row.coverage,
            ...(overview && typeof grade === "number" && Number.isFinite(grade) && grade >= 0
              ? { overviewGrade: grade, overviewSyncedAt: overview.stamp } : {}),
          };
        }),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw error;
  } finally {
    await handle?.close();
  }
}

function timestamp(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/i.test(value))
    return null;
  return DateTime.fromISO(value, { setZone: true }).isValid ? value : null;
}

function freshness(syncedAt: string | null, now: number) {
  if (syncedAt === null) return "unknown";
  const age = now - Date.parse(syncedAt);
  if (age < -300_000) return "unknown";
  return age < 24 * 60 * 60 * 1000 ? "current" : "stale";
}

function coverage(value: string | null) {
  return value === "complete" || value === "partial" ? value : "unknown";
}

function mark(value: number | string | null) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return typeof value === "string" && value.trim()
    ? redactAiText(value.trim(), 32)
    : null;
}

/** Project only the list fields that Agata's course_reports grant authorizes. */
export function projectCourseReportList(
  list: CourseReportList,
  now = Date.now(),
) {
  const syncedAt = timestamp(list.syncedAt);
  const listCoverage = coverage(list.coverage);
  const sourceFreshness = freshness(syncedAt, now);
  const items = list.courses.map((course) => {
    if (!reportStatuses.has(course.status))
      throw new Error("Unsupported course report status");
    const subjectSync =
      course.syncedAt === undefined ? syncedAt : timestamp(course.syncedAt);
    return {
      course: redactAiText(course.title, 240),
      report_status: course.status,
      final: mark(course.final),
      total: mark(course.total),
      ...(course.overviewGrade !== undefined && course.overviewSyncedAt ? {
        overview_grade: course.overviewGrade,
        overview_synced_at: course.overviewSyncedAt,
        overview_source: "moodle_grade_overview",
      } : {}),
      synced_at: subjectSync,
      freshness: freshness(subjectSync, now),
      coverage:
        course.coverage === undefined
          ? listCoverage
          : coverage(course.coverage),
    };
  });
  let status: "success" | "unavailable" | "stale" | "partial" = "success";
  if (!items.length && sourceFreshness === "unknown") {
    status = "unavailable";
  } else if (
    sourceFreshness === "stale" ||
    (items.length && items.every((i) => i.freshness === "stale"))
  ) {
    status = "stale";
  } else if (
    listCoverage !== "complete" ||
    sourceFreshness !== "current" ||
    items.some((i) => i.freshness !== "current" || i.coverage !== "complete")
  ) {
    status = "partial";
  }
  return { items, status, syncedAt, coverage: listCoverage } as const;
}
