import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TelegramUserRecord } from "@lifeos/db";

export const courseReportsPath = "/api/tma/study/course-reports";
const reportFile = join(
  homedir(),
  ".local",
  "state",
  "lifeos-course-reports",
  "report-view.json",
);
const empty = { syncedAt: null, coverage: "unknown", courses: [] };
const numericId = /^[1-9]\d{0,15}$/;
type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const statuses = new Set([
  "reported",
  "ready",
  "awaiting_exam",
  "awaiting_grades",
  "unconfirmed",
]);

function pick(row: Fields, keys: string[]) {
  return Object.fromEntries(
    keys.filter((k) => Object.hasOwn(row, k)).map((k) => [k, row[k]]),
  );
}

function grade(value: unknown) {
  if (!object(value)) return null;
  const cell = pick(value, [
    "key",
    "title",
    "value",
    "max",
    "unit",
    "tracked_at",
    "first_seen_at",
    "changed_at",
    "graded_at",
    "history_truncated",
  ]);
  if (Array.isArray(value.history)) {
    cell.history = value.history
      .filter(
        (e) =>
          object(e) &&
          ["observed", "graded"].includes(String(e.kind)) &&
          typeof e.at === "string",
      )
      .map((e) => ({
        kind: e.kind,
        at: e.at,
        before: object(e.before)
          ? pick(e.before, ["value", "max", "unit"])
          : null,
        after: object(e.after) ? pick(e.after, ["value", "max", "unit"]) : null,
      }));
  }
  return cell;
}

/** The report worker atomically publishes the very same owner snapshot used for Telegram. */
export async function courseReportResponse(
  method: string | undefined,
  url: URL,
  user: Pick<TelegramUserRecord, "userId" | "telegramUserId" | "status">,
  file = reportFile,
) {
  const missing = { status: 404, body: { error: "course_report_not_found" } };
  const list = url.pathname === courseReportsPath;
  const id = url.pathname.slice(courseReportsPath.length + 1);
  if (!list && !numericId.test(id)) return missing;
  if (method !== "GET")
    return { status: 405, body: { error: "method_not_allowed" } };
  if (url.search) return { status: 400, body: { error: "unexpected_query" } };
  if (user.status !== "active" || !user.telegramUserId)
    return { status: 403, body: { error: "linked_profile_required" } };
  const noView = list ? { status: 200, body: { data: empty } } : missing;
  try {
    const handle = await open(file, "r");
    let view: unknown;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024)
        throw new Error("Invalid report view");
      view = JSON.parse(await handle.readFile("utf8"));
    } finally {
      await handle.close();
    }
    if (!object(view) || !Array.isArray(view.courses))
      throw new Error("Invalid report view");
    if (view.owner !== user.userId || view.chat !== String(user.telegramUserId))
      return noView;
    const meta = pick(view, ["syncedAt", "coverage"]);
    const courses = view.courses.filter(
      (c): c is Fields =>
        object(c) &&
        typeof c.moodleCourseId === "string" &&
        numericId.test(c.moodleCourseId) &&
        typeof c.title === "string" &&
        statuses.has(String(c.status)),
    );
    const summary = (course: Fields) =>
      pick(course, [
        "moodleCourseId",
        "title",
        "status",
        "examEndsAt",
        "syncedAt",
        "coverage",
        "final",
        "total",
      ]);
    if (list)
      return {
        status: 200,
        body: { data: { ...meta, courses: courses.map(summary) } },
      };
    const course = courses.find((c) => c.moodleCourseId === id);
    if (!course) return missing;
    if (!Array.isArray(course.works) || !object(course.registers))
      throw new Error("Invalid course");
    const regs = course.registers;
    return {
      status: 200,
      body: {
        data: {
          ...meta,
          course: {
            ...summary(course),
            works: course.works.map(grade).filter(Boolean),
            registers: Object.fromEntries(
              ["regmid", "regend", "regterm", "final", "total"].map((k) => [
                k,
                grade(regs[k]),
              ]),
            ),
          },
        },
      },
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return noView;
    return { status: 503, body: { error: "course_reports_unavailable" } };
  }
}
