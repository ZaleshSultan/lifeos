import { DateTime } from "luxon";
import { createHash } from "node:crypto";
import { idealHumanStudyMinutes, idealHumanAdherence } from "@lifeos/core";
import type { LifeOSStore } from "@lifeos/db";
import type { Operation } from "./agata-grant.js";
import { projectCourseReportList, type CourseReportReader } from "./agata-course-reports.js";
import { redactAiText } from "./planning-context.js";

type Row = Record<string, unknown>;
type Status = "success" | "empty" | "partial" | "unavailable" | "stale";

export function readResult(
  source: string, items: Row[], status: Status = "success", updated: string | null = null,
  detail = "", context: Row = {},
) {
  const truncated = items.length > 80 || context.truncated === true;
  return {
    source, status: truncated && status !== "stale" ? "partial" as const :
      status === "success" && !items.length ? "empty" as const : status,
    updated_at: updated, detail, data: { ...context, items: items.slice(0, 80), truncated },
  };
}

const clean = (s: string) => redactAiText(s, 240);
export const taskRef = (owner: string, id: string) =>
  createHash("sha256").update(owner + "/" + id).digest("hex");
const unavailable = (source: string) => readResult(source, [], "unavailable", null, "Модуль данных недоступен.");

export async function readPersonal(store: LifeOSStore, owner: string, op: Operation, when: DateTime, reports: CourseReportReader) {
  const date = when.toISODate()!;
  switch (op) {
    case "tasks": {
      if (!store.dailyLife) return unavailable("LifeOS · задачи");
      const {tasks, truncated} = await store.dailyLife.tasks(owner);
      return readResult("LifeOS · открытые задачи", tasks.filter(t => !["done","cancelled"].includes(t.status))
        .map(t => ({ ref: taskRef(owner, t.id), title: clean(t.title), state: t.status, due_at: t.dueAt, updated_at: t.updatedAt })),
        "success", null, "", { truncated, date, timezone: when.zoneName });
    }
    case "projects": {
      const today = when.toUTC().toISO()!;
      const snapshot = await store.getPlanningSnapshot(owner, { startsAt: today,
        endsAt: when.plus({ days: 1 }).toUTC().toISO()!, historyStartsAt: today, historyEndsAt: today });
      return readResult("LifeOS · активные проекты", snapshot.projects.map(p => ({
        title: clean(p.name), due_at: p.due_on, state: "active" })),
        "success", null, "Отображаются активные проекты и сохранённые сроки.", { truncated: snapshot.truncated });
    }
    case "goals": {
      if (!store.listActiveFitnessGoals) return unavailable("LifeOS · цели фитнеса");
      const goals = await store.listActiveFitnessGoals(owner);
      return readResult("LifeOS · цели фитнеса", goals.map(g => ({ title: clean(g.title), due_at: g.target_on,
        value: g.target_value, unit: g.target_unit && clean(g.target_unit), updated_at: g.updated_at })));
    }
    case "finance": {
      if (!store.listAgataExpenses) return unavailable("LifeOS · финансы");
      const expenses = await store.listAgataExpenses(owner, when.startOf("month").toISODate()!, date);
      const sums = new Map<string, number>();
      for (const e of expenses.slice(0, 500)) sums.set(e.currency, (sums.get(e.currency) ?? 0) + e.amount);
      return readResult("LifeOS · подтверждённые расходы", [...sums].map(([unit, total]) => ({
        title: "Расходы с начала месяца", value: Math.round(total * 100) / 100, unit })),
        "success", null, "Суммы сгруппированы по валюте за выбранный месяц по сегодняшний день.", { date, truncated: expenses.length > 500 });
    }
    case "habits":
    case "progress":
    case "workout_plan": {
      if (!store.getIdealHumanDays) return unavailable("LifeOS · дневник");
      const days = await store.getIdealHumanDays(owner);
      if (op === "habits") {
        const saved = days.find(d => d.date === date);
        return readResult("LifeOS · план и привычки", (saved?.plan ?? []).flatMap(b => b.tasks.map(t =>
          ({ title: clean(t.title), state: t.completed === null ? "не отмечено" : t.completed ? "выполнено" : "не выполнено" }))),
          "success", null, "Отметки из сохранённого плана дня.", { date });
      }
      if (op === "progress") {
        return readResult("LifeOS · статистика дневника", days.filter(d => d.date <= date).sort((a,b) => b.date.localeCompare(a.date))
          .map(d => ({ title: d.date, study_minutes: idealHumanStudyMinutes(d), adherence: idealHumanAdherence(d) })),
          "success", null, "Дни без записей и отсутствующие измерения пропущены.");
      }
      const rows = days.filter(d => d.date >= date).sort((a,b) => a.date.localeCompare(b.date))
        .flatMap(d => d.plan.filter(b => b.kind === "gym").map(b => ({ title: clean(b.title),
          starts_at: b.time ? d.date + "T" + b.time : d.date, state: "по плану" })));
      const localNow = DateTime.now().setZone(when.zone).toFormat("HH:mm");
      return readResult("LifeOS · тренировки по плану", rows.filter(r => r.starts_at.length === 10 || r.starts_at >= date+"T"+localNow)
        .sort((a,b) => a.starts_at.localeCompare(b.starts_at)), "success", null,
        "Только сохранённые в плане блоки тренировок. Дата без времени означает, что час не задан.");
    }
    case "academic_results": {
      const records = await store.listAcademicRecords(owner);
      const rows: Row[] = records.filter(r => /\b(?:gpa|regterm|final|exam|scholarship)\b|экзамен|стипенди|регтерм/i.test(r.title+" "+r.recordType)
        && (r.valueText !== null || r.score !== null || r.percentage !== null)).map(r => ({
          title: clean(r.title), kind: clean(r.recordType), course: clean(r.courseTitle), value: r.valueText && clean(r.valueText),
          score: r.score, maximum: r.maxScore, percent: r.percentage, updated_at: r.updatedAt }));
      const view = await reports(owner);
      const projected = projectCourseReportList(view);
      const hasReportValues = view.courses.some(c => [c.regterm, c.final, c.total].some(v => v !== undefined && v !== null));
      for (const [index, c] of view.courses.entries()) {
        for (const [title, value] of [["Regterm", c.regterm], ["Final", c.final], ["Total", c.total]] as const) {
          if (title === "Total" && (!["reported","ready"].includes(c.status) ||
              projected.items[index].freshness !== "current" || projected.items[index].coverage !== "complete")) continue;
          if (value !== undefined && value !== null) rows.push({ title, kind: title.toLowerCase(), course: clean(c.title),
            value: typeof value === "string" ? clean(value) : value,
            updated_at: c.syncedAt === undefined ? view.syncedAt : c.syncedAt });
        }
        if (c.overviewGrade !== undefined && c.overviewSyncedAt) rows.push({
          title: "Оценка в обзоре Moodle", kind: "moodle_grade_overview", course: clean(c.title),
          value: c.overviewGrade, updated_at: c.overviewSyncedAt,
        });
      }
      const work = await store.getLmsWork(owner, when.zoneName!);
      const stale = work.stale || hasReportValues && projected.status === "stale";
      const incomplete = !work.lastSyncSuccessAt || projected.status !== "success" || work.truncated;
      const sync = [work.lastSyncSuccessAt, ...projected.items.map(c => c.synced_at)]
        .filter((v): v is string => !!v && Number.isFinite(Date.parse(v))).sort((a,b) => Date.parse(a)-Date.parse(b));
      return readResult("LifeOS · академические результаты", rows, stale ? "stale" : incomplete ? "partial" : "success",
        sync[0] ?? null, "GPA, Regterm и решение о стипендии отображаются только при наличии записанного результата. Отметки источников могут различаться.");
    }
    default: return null;
  }
}
