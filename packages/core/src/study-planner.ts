import { buildDailyPlan, type PlannerEvent } from "./planner.js";

export type StudyPlannerWorkKind =
  | "assignment"
  | "reading"
  | "exam_preparation"
  | "task";

export interface StudyPlannerWorkItem {
  id: string;
  title: string;
  kind: StudyPlannerWorkKind;
  courseId?: string | null;
  courseTitle?: string | null;
  dueAt: string | null;
  classStartsAt?: string | null;
  estimatedMinutes: number | null;
  completedMinutes: number;
  status: "open" | "done" | "cancelled";
  source: string;
  sourceRef?: string | null;
}

export interface StudyPlannerSettings {
  horizonDays: number;
  dayStartHour: number;
  dayEndHour: number;
  maxStudyMinutesPerDay: number;
  blockMinutes: number;
  breakMinutes: number;
  transitionMinutes: number;
  deadlineBufferMinutes: number;
}

export const MAX_STUDY_PLANNER_HORIZON_DAYS = 14;
export const MAX_STUDY_PLANNER_WARNINGS = 1000;

export const DEFAULT_STUDY_PLANNER_SETTINGS: Readonly<StudyPlannerSettings> = {
  horizonDays: MAX_STUDY_PLANNER_HORIZON_DAYS,
  dayStartHour: 9,
  dayEndHour: 21,
  maxStudyMinutesPerDay: 180,
  blockMinutes: 45,
  breakMinutes: 10,
  transitionMinutes: 15,
  deadlineBufferMinutes: 30,
};

/** Unknown remaining effort is a provisional next step, never an observed duration. */
export const DEFAULT_STUDY_WORK_MINUTES = 30;

export interface StudyPlannerCommitment extends PlannerEvent {
  kind: string;
}

export interface StudyPlanBlock {
  id: string;
  workItemId: string;
  kind: StudyPlannerWorkKind;
  courseId: string | null;
  courseTitle: string | null;
  title: string;
  startsAt: string;
  endsAt: string;
  minutes: number;
  estimated: boolean;
  reason: string;
}

export interface StudyPlanDay {
  date: string;
  commitments: StudyPlannerCommitment[];
  blocks: StudyPlanBlock[];
  /** Free wall-clock minutes after fixed commitments and travel/transition buffers. */
  availableMinutes: number;
  plannedMinutes: number;
}

export interface StudyPlannerWorkStatus {
  workItemId: string;
  title: string;
  kind: StudyPlannerWorkKind;
  courseTitle: string | null;
  /** Actual earliest deadline/class time, before applying the preparation buffer. */
  deadlineAt: string | null;
  /** Remaining effort before allocating this plan; planned work is not completion. */
  remainingMinutes: number;
  plannedMinutes: number;
  unplannedMinutes: number;
  estimated: boolean;
  status:
    | "planned"
    | "partial"
    | "unplanned"
    | "done"
    | "cancelled"
    | "no_remaining"
    | "invalid";
  reason: string | null;
}

export interface StudyPlan {
  date: string;
  timezone: string;
  generatedAt: string;
  /** Inclusive final local date. */
  horizonEnd: string;
  settings: StudyPlannerSettings;
  days: StudyPlanDay[];
  work: StudyPlannerWorkStatus[];
  unplanned: StudyPlannerWorkStatus[];
  warnings: string[];
}

export interface StudyPlanInput {
  date: string;
  timezone: string;
  now: string;
  workItems: StudyPlannerWorkItem[];
  commitments: StudyPlannerCommitment[];
  settings?: Partial<StudyPlannerSettings>;
  warnings?: string[];
}

export class StudyPlannerInputError extends Error {
  constructor(message = "Проверь настройки и исходные данные плана.") {
    super(message);
    this.name = "StudyPlannerInputError";
  }
}

export function resolveStudyPlannerSettings(
  input: Partial<StudyPlannerSettings> = {},
): StudyPlannerSettings {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new StudyPlannerInputError();
  if (
    Object.keys(input).some(
      (key) =>
        !Object.prototype.hasOwnProperty.call(
          DEFAULT_STUDY_PLANNER_SETTINGS,
          key,
        ),
    )
  )
    throw new StudyPlannerInputError("Неизвестная настройка планировщика.");
  const settings = { ...DEFAULT_STUDY_PLANNER_SETTINGS, ...input };
  const bounds: Record<keyof StudyPlannerSettings, [number, number]> = {
    horizonDays: [1, MAX_STUDY_PLANNER_HORIZON_DAYS],
    dayStartHour: [0, 23],
    dayEndHour: [1, 24],
    maxStudyMinutesPerDay: [0, 720],
    blockMinutes: [15, 120],
    breakMinutes: [0, 60],
    transitionMinutes: [0, 120],
    deadlineBufferMinutes: [0, 1440],
  };
  for (const key of Object.keys(bounds) as Array<keyof StudyPlannerSettings>) {
    const [min, max] = bounds[key];
    if (
      !Number.isInteger(settings[key]) ||
      settings[key] < min ||
      settings[key] > max
    )
      throw new StudyPlannerInputError(`Недопустимая настройка: ${key}.`);
  }
  if (settings.dayStartHour >= settings.dayEndHour)
    throw new StudyPlannerInputError("Конец дня должен быть позже начала.");
  return settings;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const WORK_KINDS = new Set([
  "assignment",
  "reading",
  "exam_preparation",
  "task",
]);

function clean(value: string, max = 500): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function validDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !value.startsWith("0000-") &&
    Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value
  );
}

function instant(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    ) ||
    !validDate(value.slice(0, 10))
  )
    return NaN;
  return Date.parse(value);
}

function addDate(date: string, days: number): string {
  return new Date(Date.parse(date + "T00:00:00Z") + days * DAY)
    .toISOString()
    .slice(0, 10);
}

function localDateFormatter(timezone: string): (value: number) => string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (value) => {
    const parts = formatter.formatToParts(value);
    const get = (key: string) => parts.find((part) => part.type === key)!.value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  };
}

function clock(value: string, timezone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

function dateLabel(date: string): string {
  return `${date.slice(8, 10)}.${date.slice(5, 7)}`;
}

function boundedWarnings(warnings: string[]): string[] {
  const unique = [...new Set(warnings.filter(Boolean))];
  if (unique.length <= MAX_STUDY_PLANNER_WARNINGS) return unique;
  // Source and calendar warnings enter before per-work details, so preserve
  // that order. Work reports keep their own reasons even when this list fills.
  const shown = MAX_STUDY_PLANNER_WARNINGS - 1;
  return [
    ...unique.slice(0, shown),
    `Не показано ещё ${unique.length - shown} предупреждений из ${unique.length}: достигнут лимит обзора. Причины по работам сохранены в списке работ; проверь все ограничения в LifeOS.`,
  ];
}

type Candidate = {
  item: StudyPlannerWorkItem;
  report: StudyPlannerWorkStatus;
  deadline: number | null;
  cutoff: number;
};

type DatedCommitment = {
  event: StudyPlannerCommitment;
  firstDate: string;
  lastDate: string;
  start: number;
};

/**
 * One deterministic allocation across the entire horizon. Completed minutes are
 * observations; allocated minutes are proposals and never count as completion.
 * Earlier deadlines claim capacity first. Long work is split without duplicating
 * effort across days. This function performs no writes and sends no messages.
 */
export function buildStudyPlan(input: StudyPlanInput): StudyPlan {
  const settings = resolveStudyPlannerSettings(input.settings);
  const now = instant(input.now);
  if (!validDate(input.date) || !Number.isFinite(now))
    throw new StudyPlannerInputError(
      "Нужны корректные дата и время с часовым поясом.",
    );
  let dateOf: (value: number) => string;
  try {
    if (typeof input.timezone !== "string" || !input.timezone.trim())
      throw new Error();
    dateOf = localDateFormatter(input.timezone);
    dateOf(now);
  } catch {
    throw new StudyPlannerInputError("Некорректный часовой пояс.");
  }
  if (
    !Array.isArray(input.workItems) ||
    input.workItems.length > 500 ||
    !Array.isArray(input.commitments) ||
    input.commitments.length > 2000
  )
    throw new StudyPlannerInputError("Слишком много записей для одного плана.");
  const warnings = (input.warnings ?? []).map((value) => clean(value, 700));
  const ids = new Set<string>();
  let availabilityUnverified = false;
  const commitments: StudyPlannerCommitment[] = [];
  for (const commitment of input.commitments) {
    if (!commitment.id || ids.has(commitment.id))
      throw new StudyPlannerInputError(
        "События должны иметь уникальные идентификаторы.",
      );
    ids.add(commitment.id);
    const start = instant(commitment.startsAt),
      end = instant(commitment.endsAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      availabilityUnverified = true;
      warnings.push(
        `У события «${clean(commitment.title)}» нет корректного начала и конца. Свободное время не подтверждено; автоматические блоки не назначены.`,
      );
      continue;
    }
    commitments.push({
      ...commitment,
      title: clean(commitment.title),
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(end).toISOString(),
    });
  }
  commitments.sort(
    (a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id),
  );
  const datedCommitments: DatedCommitment[] = commitments.map((event) => ({
    event,
    firstDate: dateOf(instant(event.startsAt)),
    lastDate: dateOf(instant(event.endsAt) - 1),
    start: instant(event.startsAt),
  }));
  const buffered = commitments.map((event) => ({
    ...event,
    startsAt: new Date(
      instant(event.startsAt) - settings.transitionMinutes * MINUTE,
    ).toISOString(),
    endsAt: new Date(
      instant(event.endsAt) + settings.transitionMinutes * MINUTE,
    ).toISOString(),
  }));
  const days: StudyPlanDay[] = [];
  const slots: Array<Array<{ start: number; end: number }>> = [];
  for (let offset = 0; offset < settings.horizonDays; offset += 1) {
    const date = addDate(input.date, offset);
    const base = buildDailyPlan({
      date,
      timezone: input.timezone,
      now: input.now,
      mode: "trimester",
      tasks: [],
      events: buffered,
      dayStartHour: settings.dayStartHour,
      dayEndHour: settings.dayEndHour,
    });
    const dayCommitments = datedCommitments
      .filter((entry) => entry.firstDate <= date && entry.lastDate >= date)
      .map((entry) => entry.event);
    let previousEnd = -Infinity;
    for (const event of dayCommitments) {
      const start = instant(event.startsAt),
        end = instant(event.endsAt);
      if (start < previousEnd) {
        warnings.push(
          `${dateLabel(date)}: фиксированные события пересекаются; пересечение не считается свободным временем.`,
        );
        break;
      }
      previousEnd = Math.max(previousEnd, end);
    }
    const free = availabilityUnverified
      ? []
      : base.freeSlots
          .map((slot) => ({
            start: Math.ceil(instant(slot.startsAt) / MINUTE) * MINUTE,
            end: instant(slot.endsAt),
          }))
          .filter((slot) => slot.start < slot.end);
    slots.push(free);
    days.push({
      date,
      commitments: dayCommitments,
      blocks: [],
      availableMinutes: free.reduce(
        (sum, slot) => sum + Math.floor((slot.end - slot.start) / MINUTE),
        0,
      ),
      plannedMinutes: 0,
    });
  }

  ids.clear();
  const candidates: Candidate[] = [];
  const reports: StudyPlannerWorkStatus[] = [];
  for (const item of input.workItems) {
    if (
      !item.id ||
      ids.has(item.id) ||
      typeof item.title !== "string" ||
      !clean(item.title) ||
      !WORK_KINDS.has(item.kind) ||
      !["open", "done", "cancelled"].includes(item.status)
    )
      throw new StudyPlannerInputError(
        "Проверь идентификатор, название и статус работы.",
      );
    ids.add(item.id);
    const report: StudyPlannerWorkStatus = {
      workItemId: item.id,
      title: clean(item.title),
      kind: item.kind,
      courseTitle: item.courseTitle ? clean(item.courseTitle) : null,
      deadlineAt: null,
      remainingMinutes: 0,
      plannedMinutes: 0,
      unplannedMinutes: 0,
      estimated: item.estimatedMinutes === null,
      status: "unplanned",
      reason: null,
    };
    reports.push(report);
    if (item.status !== "open") {
      report.status = item.status;
      continue;
    }
    const invalid = (reason: string) => {
      report.status = "invalid";
      report.reason = reason;
      warnings.push(`«${report.title}»: ${reason}`);
    };
    if (
      !Number.isSafeInteger(item.completedMinutes) ||
      item.completedMinutes < 0 ||
      (item.estimatedMinutes !== null &&
        (!Number.isSafeInteger(item.estimatedMinutes) ||
          item.estimatedMinutes <= 0))
    ) {
      invalid("Некорректная оценка времени или прогресс; блоки не назначены.");
      continue;
    }
    report.remainingMinutes =
      item.estimatedMinutes === null
        ? DEFAULT_STUDY_WORK_MINUTES
        : Math.max(0, item.estimatedMinutes - item.completedMinutes);
    report.unplannedMinutes = report.remainingMinutes;
    if (report.remainingMinutes === 0) {
      report.status = "no_remaining";
      report.reason =
        "Оценённое время уже отработано; проверь готовность работы и отметь завершение отдельно.";
      warnings.push(`«${report.title}»: ${report.reason}`);
      continue;
    }
    const dates = [item.dueAt, item.classStartsAt].filter(
      (value): value is string => value !== null && value !== undefined,
    );
    if (dates.some((value) => !Number.isFinite(instant(value)))) {
      invalid(
        "Некорректный срок или время пары; исправь дату, чтобы назначить подготовку.",
      );
      continue;
    }
    const deadline = dates.length ? Math.min(...dates.map(instant)) : null;
    report.deadlineAt =
      deadline === null ? null : new Date(deadline).toISOString();
    if (deadline === null)
      warnings.push(
        `«${report.title}»: срок не указан; время предложено без выдуманного дедлайна.`,
      );
    if (item.kind === "reading" && !item.classStartsAt)
      warnings.push(
        `«${report.title}»: время пары не указано; подготовку до конкретного занятия подтвердить нельзя.`,
      );
    if (report.estimated)
      warnings.push(
        `«${report.title}»: остаток времени неизвестен; предварительно выделено до ${DEFAULT_STUDY_WORK_MINUTES} мин. Уточни оценку.`,
      );
    const cutoff =
      deadline === null
        ? Infinity
        : deadline - settings.deadlineBufferMinutes * MINUTE;
    if (cutoff <= now) {
      report.reason =
        deadline! <= now
          ? "Срок уже прошёл; работа не перенесена молча на время после дедлайна."
          : "До срока не осталось окна с установленным запасом времени.";
      warnings.push(`«${report.title}»: ${report.reason}`);
      continue;
    }
    candidates.push({ item, report, deadline, cutoff });
  }
  const kindRank = { exam_preparation: 0, assignment: 1, reading: 2, task: 3 };
  candidates.sort(
    (a, b) =>
      (a.deadline ?? Infinity) - (b.deadline ?? Infinity) ||
      kindRank[a.item.kind] - kindRank[b.item.kind] ||
      a.item.id.localeCompare(b.item.id),
  );
  const nextStart = days.map(() => -Infinity);
  for (const candidate of candidates) {
    const { item, report, cutoff } = candidate;
    let remaining = report.remainingMinutes;
    for (let index = 0; index < days.length && remaining > 0; index += 1) {
      const day = days[index];
      for (const slot of slots[index]) {
        while (
          remaining > 0 &&
          day.plannedMinutes < settings.maxStudyMinutesPerDay
        ) {
          slot.start = Math.max(slot.start, nextStart[index]);
          const end = Math.min(slot.end, cutoff);
          const minutes = Math.min(
            remaining,
            settings.blockMinutes,
            settings.maxStudyMinutesPerDay - day.plannedMinutes,
            Math.floor((end - slot.start) / MINUTE),
          );
          // Avoid tiny fragments, except the final short remainder of an item.
          if (minutes < Math.min(15, remaining)) break;
          const startsAt = new Date(slot.start).toISOString();
          const endsAt = new Date(slot.start + minutes * MINUTE).toISOString();
          day.blocks.push({
            id: `${item.id}:${startsAt}`,
            workItemId: item.id,
            kind: item.kind,
            courseId: item.courseId ?? null,
            courseTitle: report.courseTitle,
            title: report.title,
            startsAt,
            endsAt,
            minutes,
            estimated: report.estimated,
            reason: blockReason(
              candidate,
              day.date,
              datedCommitments,
              input.timezone,
              settings,
              dateOf,
            ),
          });
          day.plannedMinutes += minutes;
          report.plannedMinutes += minutes;
          remaining -= minutes;
          slot.start += (minutes + settings.breakMinutes) * MINUTE;
          nextStart[index] = slot.start;
        }
      }
    }
    report.unplannedMinutes = remaining;
    report.status =
      remaining === 0
        ? "planned"
        : report.plannedMinutes > 0
          ? "partial"
          : "unplanned";
    if (remaining > 0) {
      report.reason = availabilityUnverified
        ? "Занятость не подтверждена; автоматическое размещение остановлено."
        : `Не помещается ${remaining} мин до срока или конца горизонта с текущими событиями, перерывами и дневным лимитом.`;
      warnings.push(`«${report.title}»: ${report.reason}`);
    }
  }
  for (const day of days)
    day.blocks.sort(
      (a, b) =>
        a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id),
    );
  return {
    date: input.date,
    timezone: input.timezone,
    generatedAt: new Date(now).toISOString(),
    horizonEnd: days[days.length - 1].date,
    settings,
    days,
    work: reports,
    unplanned: reports.filter(
      (report) => report.unplannedMinutes > 0 || report.status === "invalid",
    ),
    warnings: boundedWarnings(warnings),
  };
}

function blockReason(
  candidate: Candidate,
  date: string,
  commitments: DatedCommitment[],
  timezone: string,
  settings: StudyPlannerSettings,
  dateOf: (value: number) => string,
): string {
  const { item, deadline } = candidate;
  const target = deadline === null ? null : dateOf(deadline);
  const reference =
    deadline === null
      ? "Срок не указан; ближайшее подходящее свободное окно."
      : `${item.kind === "reading" && item.classStartsAt && instant(item.classStartsAt) === deadline ? "Подготовка к паре" : "Подготовка к сроку"} ${dateLabel(target!)} ${clock(new Date(deadline).toISOString(), timezone)}${settings.deadlineBufferMinutes ? `, запас ${settings.deadlineBufferMinutes} мин` : ""}.`;
  if (!target || target <= date) return reference;
  const future = commitments
    .filter(
      (entry) =>
        entry.lastDate > date &&
        entry.firstDate <= target &&
        entry.start < deadline!,
    )
    .sort(
      (a, b) =>
        Number(/class|lecture|seminar/.test(a.event.kind)) -
          Number(/class|lecture|seminar/.test(b.event.kind)) ||
        a.start - b.start,
    );
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const entry of future) {
    const label = `${dateLabel(entry.firstDate)} — ${clean(entry.event.title, 70)}`;
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
    if (labels.length === 2) break;
  }
  return (
    reference +
    (labels.length
      ? ` Делаем заранее: ${labels.join("; ")} занимают время в следующие дни.`
      : " Начинаем заранее, пока есть свободное окно.")
  );
}

/** Bounded deterministic text for the existing morning/evening delivery path. */
export function formatStudyPlanBriefing(plan: StudyPlan, date: string): string {
  const day = plan.days.find((entry) => entry.date === date);
  if (!day) return "На выбранную дату учебного плана нет.";
  const dateOf = localDateFormatter(plan.timezone);
  const lines = [
    `Учебный план · ${dateLabel(date)} · ${plan.timezone}`,
    `Подготовка: ${day.plannedMinutes} мин; дневной лимит ${plan.settings.maxStudyMinutesPerDay} мин.`,
  ];
  // Capacity and source uncertainty precede optional detail, including in a
  // compact digest. Never leave an apparently complete plan after truncation.
  if (plan.unplanned.length) {
    const missing = plan.unplanned.reduce(
      (sum, work) => sum + work.unplannedMinutes,
      0,
    );
    lines.push(
      `Не размещено: ${plan.unplanned.length} работ${missing ? `, ${missing} мин` : ""}. ${clean(plan.unplanned[0].reason ?? "Проверь сроки и нагрузку.", 180)}`,
    );
  }
  const importantWarnings = plan.warnings.filter(
    (warning) =>
      !plan.unplanned.some(
        (work) => work.reason && warning.includes(work.reason),
      ),
  );
  if (importantWarnings.length > 2)
    lines.push(
      `Дополнительных предупреждений: ${importantWarnings.length}; показаны первые 2, остальные — в LifeOS.`,
    );
  lines.push(
    ...importantWarnings
      .slice(0, 2)
      .map((warning) => `⚠ ${clean(warning, 180)}`),
  );
  if (day.commitments.length) {
    lines.push("Фиксированные дела:");
    for (const event of day.commitments.slice(0, 3))
      lines.push(
        `• ${clock(event.startsAt, plan.timezone)}–${clock(event.endsAt, plan.timezone)} ${clean(event.title, 80)}`,
      );
    if (day.commitments.length > 3)
      lines.push(`Ещё событий: ${day.commitments.length - 3}.`);
  }
  if (!day.blocks.length)
    lines.push("Учебные блоки на этот день не назначены.");
  for (const block of day.blocks.slice(0, 4))
    lines.push(
      `• ${clock(block.startsAt, plan.timezone)}–${clock(block.endsAt, plan.timezone)} ${block.courseTitle ? clean(block.courseTitle, 40) + ": " : ""}${clean(block.title, 80)}${block.estimated ? " (предварительная оценка)" : ""}`,
    );
  if (day.blocks.length > 4)
    lines.push(`Ещё блоков: ${day.blocks.length - 4}. Полный план — в LifeOS.`);
  const early = day.blocks.find((block) =>
    block.reason.includes("Делаем заранее:"),
  );
  if (early) lines.push(clean(early.reason, 290));
  const deadlines = plan.work
    .filter(
      (work) =>
        work.deadlineAt &&
        !["done", "cancelled", "no_remaining", "invalid"].includes(
          work.status,
        ) &&
        dateOf(instant(work.deadlineAt)) >= date &&
        dateOf(instant(work.deadlineAt)) <= addDate(date, 2),
    )
    .sort((a, b) => a.deadlineAt!.localeCompare(b.deadlineAt!));
  if (deadlines.length) {
    lines.push("Ближайшие сроки:");
    for (const work of deadlines.slice(0, 2))
      lines.push(
        `• ${dateLabel(dateOf(instant(work.deadlineAt!)))} ${clock(work.deadlineAt!, plan.timezone)} — ${clean(work.title, 80)}`,
      );
    if (deadlines.length > 2)
      lines.push(`Ещё ближайших сроков: ${deadlines.length - 2}.`);
  }
  const footer = "Время блоков — план; выполнение отмечается отдельно.";
  const omitted =
    "Сокращённый обзор. Полный план и все ограничения — в LifeOS.";
  const fits = (text: string) =>
    text.length <= 1900 && new TextEncoder().encode(text).length <= 4500;
  let result = "";
  let truncated = false;
  for (const line of lines) {
    const next = result + (result ? "\n" : "") + line;
    // Reserve both footers so a multibyte title cannot hide a truncation marker.
    if (!fits(next + "\n" + omitted + "\n" + footer)) {
      truncated = true;
      break;
    }
    result = next;
  }
  return result + (truncated ? "\n" + omitted : "") + "\n" + footer;
}
