import type { IncomingMessage, ServerResponse } from "node:http";
import { DateTime } from "luxon";
import { dailyLifeDate, dailyLifeObject, dailyLifeTimestamp, DailyLifeConflictError, parseTaskMutation } from "@lifeos/core";
import { readPersonal, readResult as result, taskRef } from "./agata-personal.js";
import type { LifeOSStore, TelegramUserRecord } from "@lifeos/db";
import { authorizeAgata, isTaskWrite, isOperation, type Operation } from "./agata-grant.js";
import { loadPlanningData, redactAiText } from "./planning-context.js";
import {
  ownerCourseReports, projectCourseReportList,
  type CourseReportReader,
} from "./agata-course-reports.js";

type Status = "success" | "empty" | "partial" | "unavailable" | "stale";
type Row = Record<string, unknown>;
const title = (value: string | null) =>
  value ? redactAiText(value, 240) : null;
function localDate(value: string | null, timezone: string) {
  return value ? DateTime.fromISO(value, { zone: timezone }).toISODate() : null;
}
function ageStatus(date: string | null, hours: number): Status {
  const age = date ? Date.now() - Date.parse(date) : Number.NaN;
  return Number.isFinite(age) && age >= -300000 && age < hours * 3600000
    ? "success"
    : "stale";
}

async function readData(
  store: LifeOSStore,
  user: TelegramUserRecord,
  op: Operation,
  when: DateTime,
  explicitDate: boolean,
  readCourseReports?: CourseReportReader,
) {
  const owner = user.userId,
    zone = user.timezone,
    date = when.toISODate()!;
  const readReports = readCourseReports ?? ((id: string) => ownerCourseReports(id, user.telegramUserId));
  const personal = await readPersonal(store, owner, op, when, readReports);
  if (personal) return personal;
  if (op === "course_reports") {
    const reports = projectCourseReportList(await readReports(owner));
    return result(
      "LifeOS · Moodle course reports",
      reports.items,
      reports.status,
      reports.syncedAt,
      "Статус и оценки взяты из итоговой ведомости Moodle. Время синхронизации указано для каждого предмета.",
      { coverage: reports.coverage },
    );
  }
  if (op === "workouts") {
    const history = await store.getWorkoutHistory(owner);
    return result(
      "LifeOS · completed workouts",
      history.map((w) => ({
        title: title(w.title),
        starts_at: w.startedAt,
        ends_at: w.endedAt,
        completed_sets: w.completedSets,
        total_sets: w.totalSets,
        volume_kg: w.volumeKg,
      })),
      "success",
      null,
      "Показаны последние завершённые тренировки, до 50. Время последней правки записи неизвестно.",
    );
  }
  if (op === "day") {
    const [{ plan, events, reminders }, sources] = await Promise.all([
      loadPlanningData(store, user, date),
      store.listExternalSources(owner),
    ]);
    const external = sources.filter((s) =>
      ["personal_ics", "google_calendar", "moodle_ics"].includes(s.sourceKey),
    );
    const partial =
      !external.length ||
      external.some(
        (s) =>
          s.status !== "connected" || ageStatus(s.lastSyncAt, 24) !== "success",
      ) ||
      plan.warnings.length > 0;
    const rows = [
      ...events.map((e) => ({
        kind: "stored_event",
        title: title(e.title),
        starts_at: e.startsAt,
        ends_at: e.endsAt,
      })),
      ...reminders.map((r) => ({
        kind: "reminder",
        title: title(r.title),
        at: r.remindAt,
      })),
      ...plan.blocks.map((b) => ({
        kind: "suggested_task_block",
        title: title(b.title),
        starts_at: b.startsAt,
        ends_at: b.endsAt,
        estimated: b.estimated,
      })),
    ];
    return result(
      "LifeOS · daily planner",
      rows,
      partial ? "partial" : "success",
      null,
      "Блоки задач предложены планировщиком. Проверь подтверждённые пары в расписании. Свободное время учитывает сохранённые события.",
      {
        date,
        timezone: zone,
        warnings: plan.warnings.slice(0, 8),
        feeds: external.map((s) => ({
          name: s.sourceKey,
          state: s.status,
          last_sync: s.lastSyncAt,
        })),
      },
    );
  }
  if (op === "deadlines" || op === "grades") {
    const work = await store.getLmsWork(owner, zone);
    const selected = work.items.filter((i) =>
      op === "grades"
        ? i.score !== null || i.percentage !== null || i.category === "graded"
        : (!explicitDate || localDate(i.dueAt, zone) === date) &&
          i.category !== "graded",
    );
    const rows: Row[] = selected.map((i) => ({
      title: title(i.title),
      course: title(i.courseTitle),
      kind: i.kind,
      state: i.submissionStatus,
      due_at: i.dueAt,
      source: i.source,
      ...(op === "grades"
        ? { score: i.score, maximum: i.maxScore, percent: i.percentage }
        : {}),
    }));
    let incomplete = work.truncated;
    if (op === "deadlines") {
      const snapshot = await store.getPlanningSnapshot(owner, {
        startsAt: when.toUTC().toISO()!,
        endsAt: when.plus({ days: 1 }).toUTC().toISO()!,
        historyStartsAt: when.toUTC().toISO()!,
        historyEndsAt: when.toUTC().toISO()!,
      });
      incomplete ||= snapshot.truncated;
      const courses = new Map(snapshot.courses.map((c) => [c.id, c.title]));
      for (const item of snapshot.assessments) {
        const due = item.due_at ?? item.syllabus_due_at;
        if (!explicitDate || localDate(due, zone) === date)
          rows.push({
            title: title(item.title),
            course: title(courses.get(item.study_course_id) ?? null),
            due_at: due,
            source: "assessment_items",
            state: "pending",
          });
      }
      for (const item of snapshot.tasks.filter((t) =>
        ["study", "education", "academic", "coursework", "university"].includes(
          t.domain.toLowerCase(),
        ),
      ))
        if (!explicitDate || localDate(item.due_at, zone) === date)
          rows.push({
            title: title(item.title),
            due_at: item.due_at,
            scheduled_for: item.scheduled_for,
            source: "tasks",
            state: "open",
          });
    }
    if (op === "grades") {
      // The LMS work view may omit text grades and records from other active sources.
      const records = await store.listAcademicRecords(owner);
      for (const r of records.filter(
        (r) => r.valueText || r.score !== null || r.percentage !== null,
      )) {
        const record = {
          title: title(r.title),
          course: title(r.courseTitle),
          kind: r.recordType,
          value: title(r.valueText),
          score: r.score,
          maximum: r.maxScore,
          percent: r.percentage,
          source: "academic_records",
          updated_at: r.updatedAt,
        };
        const matching = rows.filter(
          (i) =>
            i.source !== "academic_records" &&
            !i.record_source &&
            i.title === record.title &&
            i.course === record.course &&
            i.score === record.score &&
            i.maximum === record.maximum &&
            i.percent === record.percent,
        );
        if (matching.length === 1)
          Object.assign(matching[0], {
            value: record.value,
            updated_at: r.updatedAt,
            record_source: record.source,
          });
        else rows.push(record);
      }
    }
    if (op === "deadlines" && !explicitDate) {
      const now = Date.now();
      const order = (row: Row) => {
        const due = typeof row.due_at === "string" ? Date.parse(row.due_at) : NaN;
        if (!Number.isFinite(due) || ["submitted","graded","done","completed"].includes(String(row.state))) return [2, 0];
        return due >= now ? [0, due] : [1, -due];
      };
      rows.sort((a,b) => {
        const left = order(a), right = order(b);
        return left[0]-right[0] || left[1]-right[1];
      });
    }
    const status = !work.lastSyncSuccessAt
      ? rows.length
        ? "partial"
        : "unavailable"
      : work.stale
        ? "stale"
        : incomplete || work.warnings.length
          ? "partial"
          : "success";
    return result(
      "LifeOS · LMS and academic records",
      rows,
      status,
      work.lastSyncSuccessAt,
      "Полнота данных зависит от последней успешной синхронизации LMS. Для части заданий статус сдачи может быть неизвестен.",
      {
        date: explicitDate ? date : null,
        timezone: zone,
        ...(op === "grades"
          ? {
              summary: {
                available_records: rows.length,
                courses: new Set(rows.map((row) => row.course).filter(Boolean))
                  .size,
                numeric_scores: rows.filter(
                  (row) => typeof row.score === "number",
                ).length,
              },
            }
          : {}),
        warnings: work.warnings,
        unsupported: work.unsupportedFeatures,
        truncated: incomplete,
      },
    );
  }
  if (!store.academicConcierge)
    return result(
      "LifeOS · academic concierge",
      [],
      "unavailable",
      null,
      "Академический источник недоступен.",
    );
  const academic = await store.academicConcierge.overview(owner);
  const verification = academic.scheduleVerification;
  if (op === "sources") {
    const external = await store.listExternalSources(owner);
    return result(
      "LifeOS · source registry",
      [
        {
          source: "weekly_schedule",
          state: verification.current
            ? "verified"
            : verification.verifiedAt
              ? "stale"
              : "unavailable",
          updated_at: verification.verifiedAt,
        },
        {
          source: "LMS",
          state: academic.lms.state,
          stale: academic.lms.stale,
          updated_at: academic.lms.lastSuccessfulSyncAt,
        },
        ...academic.sources.map((s) => ({
          source: title(s.label),
          kind: s.kind,
          updated_at: s.verifiedAt,
        })),
        ...external.map((s) => ({
          source: title(s.displayName),
          kind: title(s.sourceType),
          state: s.status,
          updated_at: s.lastSyncAt,
          freshness: ageStatus(s.lastSyncAt, 24),
        })),
      ],
      academic.truncated ? "partial" : "success",
    );
  }
  if (op === "calendar") {
    const rows = academic.events.map((e) => ({
      kind: e.kind,
      title: title(e.title),
      status: e.status,
      starts_on: e.startsOn,
      ends_on: e.endsOn,
      starts_at: e.startsAt,
      ends_at: e.endsAt,
      course: title(e.courseCode),
      period: e.periodType,
      timezone: e.timezone,
      updated_at: e.updatedAt,
      source: title(
        academic.sources.find((s) => s.key === e.sourceKey)?.label ?? null,
      ),
    }));
    return result(
      "LifeOS · academic calendar",
      rows,
      academic.truncated
        ? "partial"
        : !academic.sources.some((s) => s.kind === "official_calendar") &&
            !rows.length
          ? "unavailable"
          : "success",
      null,
      "У каждого события указаны время обновления записи и статус подтверждения.",
    );
  }
  // Concierge class occurrences omit earlier hours of today. Use the complete weekly
  // schedule and official teaching/holiday periods to answer whole-day questions.
  const { courses } = await store.getTmaStudySummary(owner, academic.timezone);
  const weekday = when.setLocale("en").weekdayLong?.toLowerCase();
  const periods = academic.events.filter(
    (e) =>
      e.status === "confirmed" &&
      e.startsOn &&
      e.endsOn &&
      e.startsOn <= date &&
      date <= e.endsOn,
  );
  const holiday = periods.some((e) => e.kind === "holiday");
  const teaching = periods.some(
    (e) => e.kind === "calendar_period" && e.periodType === "teaching",
  );
  const verified =
    !verification.changed &&
    !!verification.validFrom &&
    !!verification.validThrough &&
    verification.validFrom <= date &&
    date <= verification.validThrough;
  const activeCourses = courses.filter(
    (c) =>
      (!c.startsOn || c.startsOn <= date) && (!c.endsOn || date <= c.endsOn),
  );
  const rows = holiday
    ? []
    : activeCourses
        .flatMap((c) =>
          c.schedules
            .filter((s) => s.dayOfWeek.toLowerCase() === weekday)
            .map((s) => ({
              title: title(c.title),
              starts_at: date + "T" + s.startTime,
              ends_at: date + "T" + s.endTime,
              room: title(s.room),
              session: title(s.sessionType),
            })),
        )
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const hasTimetable = activeCourses.some((c) => c.schedules.length);
  const status = academic.truncated
    ? "partial"
    : holiday
      ? "success"
      : !hasTimetable
        ? "unavailable"
        : !verified
          ? verification.verifiedAt
            ? "stale"
            : "partial"
          : !teaching
            ? "partial"
            : "success";
  return result(
    "LifeOS · weekly timetable and academic calendar",
    rows,
    status,
    verification.verifiedAt,
    holiday
      ? "В календаре подтверждён выходной."
      : !verified || !teaching
        ? "Пары взяты из недельного шаблона. На выбранную дату они не подтверждены."
        : "Недельное расписание и учебный период подтверждены.",
    {
      date,
      timezone: academic.timezone,
      confirmed_holiday: holiday,
      verified,
      teaching_period: teaching,
      truncated: academic.truncated,
    },
  );
}

export async function handleAgataRead(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  store: LifeOSStore | undefined,
  grantFile: string | undefined,
  write: (response: ServerResponse, status: number, body: unknown) => void,
  readCourseReports?: CourseReportReader,
  readBody?: (request: IncomingMessage, limit: number) => Promise<unknown>,
) {
  if (!url.pathname.startsWith("/api/agata/v1/")) return false;
  response.setHeader("Cache-Control", "no-store");
  const fail = (status: number, error: string) => {
    write(response, status, { error });
    return true;
  };
  const op = url.pathname.slice("/api/agata/v1/".length);
  if (!isTaskWrite(op) && !isOperation(op)) return fail(404, "unknown_operation");
  const method = isTaskWrite(op) ? "POST" : "GET";
  if (request.method !== method) {
    response.setHeader("Allow", method);
    return fail(405, "method_not_allowed");
  }
  const auth = await authorizeAgata(
    grantFile,
    request.headersDistinct.authorization?.length === 1
      ? request.headers.authorization
      : undefined,
    op,
  );
  if (auth.error)
    return fail(
      auth.error,
      auth.error === 401 ? "invalid_grant" : "scope_denied",
    );
  const dates = url.searchParams.getAll("date");
  if (
    [...url.searchParams.keys()].some((k) => k !== "date") ||
    dates.length > 1 ||
    (dates.length && !["day", "schedule", "deadlines"].includes(op))
  )
    return fail(400, "invalid_parameters");
  if (!store) return fail(503, "data_store_unavailable");
  try {
    const user = await store.resolveUserById(auth.userId);
    if (!user || user.status !== "active" || user.userId !== auth.userId)
      return fail(403, "profile_inactive");
    if (op === "task_complete" || op === "task_reschedule") {
      if (!store.dailyLife || !readBody) return fail(503, "tasks_unavailable");
      if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") return fail(415, "invalid_content_type");
      let ref: string, expected: string, date: string | undefined;
      try {
        const fields = ["ref", "expectedUpdatedAt", ...(op === "task_reschedule" ? ["date"] : [])];
        const body = dailyLifeObject(await readBody(request, 4096), fields);
        if (typeof body.ref !== "string" || !/^[0-9a-f]{64}$/.test(body.ref)) return fail(400, "invalid_task");
        ref = body.ref;
        expected = dailyLifeTimestamp(body.expectedUpdatedAt);
        if (op === "task_reschedule") date = dailyLifeDate(body.date);
      } catch {
        return fail(400, "invalid_task");
      }
      const {tasks} = await store.dailyLife.tasks(auth.userId);
      const current = tasks.find(t => taskRef(auth.userId, t.id) === ref);
      if (!current || current.status === "cancelled") return fail(409, "task_changed");
      const oldTime = current.dueAt ? DateTime.fromISO(current.dueAt, {zone: user.timezone}) : null;
      let saved = current;
      const alreadyApplied = date ? current.status !== "done" && oldTime?.toISODate() === date : current.status === "done";
      if (!alreadyApplied) {
        if (current.status === "done" || expected !== current.updatedAt) return fail(409, "task_changed");
        const due = date && DateTime.fromISO(date, {zone: user.timezone}).set({
          hour: oldTime?.hour ?? 23, minute: oldTime?.minute ?? 59, second: oldTime?.second ?? 0,
          millisecond: oldTime?.millisecond ?? 0,
        }).toUTC().toISO();
        if (date && !due) return fail(503, "profile_timezone_unavailable");
        try {
          saved = await store.dailyLife.manageTask(auth.userId, current.id, null, date ? {dueAt: due} : {status: "done"}, expected);
        } catch (error) {
          if (error instanceof DailyLifeConflictError) return fail(409, "task_changed");
          throw error;
        }
      }
      write(response, 200, {data: {version: 1, operation: op, status: "success", source: "LifeOS",
        retrieved_at: new Date().toISOString(), updated_at: saved.updatedAt, detail: "",
        data: {items: [{title: title(saved.title), state: saved.status, due_at: saved.dueAt}]}}});
      return true;
    }
    if (op === "task_create") {
      if (!store.dailyLife || !readBody) return fail(503, "tasks_unavailable");
      if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") return fail(415, "invalid_content_type");
      let input;
      try {
        const body = dailyLifeObject(await readBody(request, 4096), ["requestId", "title"]);
        if (typeof body.requestId !== "string" || !/^agata:[A-Za-z0-9_-]{1,86}$/.test(body.requestId))
          return fail(400, "invalid_request_id");
        input = parseTaskMutation(body, false);
      } catch {
        return fail(400, "invalid_task");
      }
      const saved = await store.dailyLife.manageTask(auth.userId, null, input.requestId, input.patch, null);
      write(response, 200, {data: {version: 1, operation: op, status: "success", source: "LifeOS",
        retrieved_at: new Date().toISOString(), updated_at: saved.updatedAt, detail: "",
        data: {items: [{ title: title(saved.title), state: saved.status }]}}});
      return true;
    }
    const today = DateTime.now().setZone(user.timezone).startOf("day");
    if (!today.isValid) return fail(503, "profile_timezone_unavailable");
    const day = dates.length
      ? DateTime.fromISO(dates[0], { zone: user.timezone }).startOf("day")
      : today;
    if (
      !day.isValid ||
      (dates.length && dates[0] !== day.toISODate()) ||
      Math.abs(day.diff(today, "days").days) > 366
    )
      return fail(400, "invalid_date");
    const result = await readData(
      store,
      user,
      op,
      day,
      !!dates.length,
      readCourseReports,
    );
    write(response, 200, {
      data: {
        version: 1,
        operation: op,
        retrieved_at: new Date().toISOString(),
        ...result,
      },
    });
  } catch {
    return fail(503, "data_source_unavailable");
  }
  return true;
}
