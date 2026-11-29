import { ecosystemWorkItems } from "./ecosystem-plan.js";
import { DateTime } from "luxon";
import {
  buildStudyPlan,
  formatStudyPlanBriefing,
  studyWorkFingerprint,
  DEFAULT_DAILY_LIFE_PREFERENCES,
  MAX_STUDY_PLANNER_HORIZON_DAYS,
  type StudyPlannerCommitment,
  type StudyPlannerWorkItem,
  type StudyPlannerState,
  type StudyPlannerMutation,
  type AcademicOverview,
} from "@lifeos/core";
import {
  StudyPlannerConflictError,
  type LifeOSStore,
  type TelegramUserRecord,
} from "@lifeos/db";

function dayInterval(date: string, timezone: string) {
  const day = DateTime.fromISO(date, { zone: timezone }).startOf("day");
  if (!day.isValid) throw new Error("Invalid planner timezone");
  return {
    startsAt: day.toUTC().toISO()!,
    endsAt: day.plus({ days: 1 }).toUTC().toISO()!,
  };
}
function sameWork(a: StudyPlannerWorkItem, b: StudyPlannerWorkItem): boolean {
  const normalize = (s: string | null | undefined) =>
    (s ?? "").trim().toLocaleLowerCase("ru").replace(/\s+/gu, " ");
  const sameCourse =
    (a.courseId && b.courseId && a.courseId === b.courseId) ||
    (a.courseTitle &&
      b.courseTitle &&
      normalize(a.courseTitle) === normalize(b.courseTitle));
  const sameSource = a.sourceRef && b.sourceRef && a.sourceRef === b.sourceRef;
  const sameDeadline =
    a.dueAt === b.dueAt ||
    (a.dueAt && b.dueAt && Date.parse(a.dueAt) === Date.parse(b.dueAt));
  return Boolean(
    (sameCourse || sameSource) &&
    normalize(a.title) === normalize(b.title) &&
    sameDeadline,
  );
}

/** One authoritative projection for the UI, internal briefings and the narrow Agata API. */
export async function loadStudyPlannerWorkspace(
  store: LifeOSStore,
  user: TelegramUserRecord,
  now = new Date(),
  minimumHorizon = 1,
) {
  if (!store.studyPlanner) throw new Error("Study planner unavailable");
  const state = await store.studyPlanner.load(user.userId);
  const today = DateTime.fromJSDate(now, { zone: user.timezone }).startOf(
    "day",
  );
  if (!today.isValid) throw new Error("Invalid profile timezone");
  const date = today.toISODate()!;
  const planSettings = {
    ...state.settings,
    horizonDays: Math.max(
      state.settings.horizonDays,
      Math.min(MAX_STUDY_PLANNER_HORIZON_DAYS, minimumHorizon),
    ),
  };
  const end = today.plus({ days: planSettings.horizonDays });
  const results = await Promise.allSettled([
    store.getPlanningSnapshot(user.userId, {
      startsAt: today.toUTC().toISO()!,
      endsAt: end.toUTC().toISO()!,
      historyStartsAt: today.toUTC().toISO()!,
      historyEndsAt: now.toISOString(),
    }),
    store.getTmaStudySummary(user.userId, user.timezone),
    store.academicConcierge
      ? store.academicConcierge.overview(user.userId)
      : Promise.reject(new Error("Academic context unavailable")),
    store.studyPlanner.assignments(user.userId),
    store.dailyLife?.preferences(user.userId) ??
      Promise.resolve(DEFAULT_DAILY_LIFE_PREFERENCES),
    store.ecosystemPlannerSnapshots?.(user.userId).then(ecosystemWorkItems) ??
      Promise.resolve([]),
  ] as const);
  const warnings: string[] = [];
  const snapshot = results[0].status === "fulfilled" ? results[0].value : null;
  const study = results[1].status === "fulfilled" ? results[1].value : null;
  const academic: AcademicOverview | null =
    results[2].status === "fulfilled" ? results[2].value : null;
  const assignments =
    results[3].status === "fulfilled" ? results[3].value : null;
  const prefs =
    results[4].status === "fulfilled"
      ? results[4].value
      : DEFAULT_DAILY_LIFE_PREFERENCES;
  const commitments: StudyPlannerCommitment[] = state.commitments.map((c) => ({
    ...c,
    id: `manual:${c.id}`,
  }));
  const workItems: StudyPlannerWorkItem[] = state.items.map((item) => ({
    ...item,
  }));
  if (results[5].status === "fulfilled") workItems.push(...results[5].value);
  else
    warnings.push(
      "Рекомендации Ecosystem недоступны. Проверь подключение в учебном плане.",
    );
  const blockUnknownDay = (key: string, title: string, at: string) => {
    const local = DateTime.fromISO(at, { zone: user.timezone }).toISODate();
    commitments.push({
      id: key,
      title,
      kind: "unverified",
      ...(local && local >= date
        ? dayInterval(local, user.timezone)
        : { startsAt: today.toUTC().toISO()!, endsAt: end.toUTC().toISO()! }),
    });
  };
  if (
    !snapshot ||
    !study ||
    !academic ||
    snapshot.truncated ||
    academic.truncated
  ) {
    warnings.push(
      "Расписание или календарь недоступны либо неполны. Автоматические блоки приостановлены до обновления источников.",
    );
    commitments.push({
      id: "availability-unverified",
      title: "Свободное время не подтверждено",
      kind: "unverified",
      startsAt: today.toUTC().toISO()!,
      endsAt: end.toUTC().toISO()!,
    });
  }
  if (!assignments || assignments.truncated)
    warnings.push("Список заданий недоступен или неполон; проверь LMS.");
  if (!academic || academic.lms.stale)
    warnings.push(
      "Данные LMS устарели или не синхронизированы: проверь сроки и статус сдачи.",
    );
  if (results[4].status === "rejected")
    warnings.push(
      "Не удалось проверить настройки уведомлений; отправка не считается включённой.",
    );

  const submittedItems: StudyPlannerWorkItem[] = [];
  for (const item of assignments?.items ?? []) {
    const course = study?.courses.find((c) => c.title === item.courseTitle);
    const candidate: StudyPlannerWorkItem = {
      id: `lms:${item.id}`,
      title: item.title,
      kind: "assignment",
      courseId: course?.id ?? null,
      courseTitle: item.courseTitle,
      dueAt: item.dueAt,
      estimatedMinutes: null,
      completedMinutes: 0,
      status: "open",
      source: "lms",
      sourceRef: item.sourceRef,
    };
    if (item.submitted) {
      submittedItems.push(candidate);
      continue;
    }
    if (
      !workItems.some((saved) => sameWork(saved, candidate)) &&
      !submittedItems.some((saved) => sameWork(saved, candidate))
    )
      workItems.push(candidate);
    if (item.uncertain)
      warnings.push(
        `Статус сдачи «${item.title}» не подтверждён; проверь его перед подготовкой.`,
      );
  }
  for (const item of snapshot?.assessments ?? []) {
    if (item.isAggregate) continue;
    if (
      item.externalId &&
      assignments?.items.some(
        (assignment) => assignment.relatedGradeExternalId === item.externalId,
      )
    )
      continue;
    const course = study?.courses.find((c) => c.id === item.study_course_id);
    const candidate: StudyPlannerWorkItem = {
      id: `assessment:${item.id}`,
      title: item.title,
      kind: "assignment",
      courseId: item.study_course_id,
      courseTitle: course?.title ?? null,
      dueAt: item.due_at ?? item.syllabus_due_at,
      estimatedMinutes: null,
      completedMinutes: 0,
      status: "open",
      source: "syllabus_assessment",
    };
    if (
      !workItems.some((saved) => sameWork(saved, candidate)) &&
      !submittedItems.some((saved) => sameWork(saved, candidate))
    )
      workItems.push(candidate);
  }
  for (const task of snapshot?.tasks ?? []) {
    if (task.scheduled_for) {
      if (
        task.estimatedMinutes === null ||
        !Number.isFinite(Date.parse(task.scheduled_for))
      ) {
        blockUnknownDay(
          `task:${task.id}`,
          `Уточни длительность: ${task.title}`,
          task.scheduled_for,
        );
        warnings.push(
          `У события «${task.title}» не указана длительность; этот день не считается свободным.`,
        );
      } else
        commitments.push({
          id: `task:${task.id}`,
          title: task.title,
          kind: "scheduled_task",
          startsAt: task.scheduled_for,
          endsAt: new Date(
            Date.parse(task.scheduled_for) + task.estimatedMinutes * 60000,
          ).toISOString(),
        });
      continue;
    }
    const candidate: StudyPlannerWorkItem = {
      id: `task:${task.id}`,
      title: task.title,
      kind: "task",
      dueAt: task.due_at,
      estimatedMinutes: task.estimatedMinutes,
      completedMinutes: 0,
      status: "open",
      source: "task",
    };
    if (
      !workItems.some((saved) => sameWork(saved, candidate)) &&
      !submittedItems.some((saved) => sameWork(saved, candidate))
    )
      workItems.push(candidate);
  }
  for (const event of snapshot?.events ?? []) {
    if (
      ["task", "grade", "deadline"].includes(event.event_type) ||
      !event.starts_at
    )
      continue;
    if (
      event.ends_at &&
      Date.parse(event.ends_at) > Date.parse(event.starts_at)
    )
      commitments.push({
        id: `source:${event.id}`,
        title: event.title ?? "Событие календаря",
        kind: "calendar",
        startsAt: event.starts_at,
        endsAt: event.ends_at,
      });
    else {
      blockUnknownDay(
        `source:${event.id}`,
        `Уточни время: ${event.title ?? "событие"}`,
        event.starts_at,
      );
      warnings.push(
        `У события «${event.title ?? "без названия"}» неизвестно время окончания.`,
      );
    }
  }
  for (const event of academic?.events ?? []) {
    if (event.status !== "confirmed" || !event.startsAt) continue;
    if (event.endsAt)
      commitments.push({
        id: `academic:${event.id}`,
        title: event.title,
        kind: "exam",
        startsAt: event.startsAt,
        endsAt: event.endsAt,
      });
    else {
      blockUnknownDay(
        `academic:${event.id}`,
        `Уточни длительность: ${event.title}`,
        event.startsAt,
      );
      warnings.push(`У экзамена «${event.title}» неизвестна длительность.`);
    }
  }
  const weekdays = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
  ];
  let unverifiedClasses = false;
  for (let offset = 0; offset < planSettings.horizonDays; offset++) {
    const day = today.plus({ days: offset }),
      localDate = day.toISODate()!;
    const covers = (event: NonNullable<typeof academic>["events"][number]) =>
      event.status === "confirmed" &&
      !!event.startsOn &&
      !!event.endsOn &&
      event.startsOn <= localDate &&
      event.endsOn >= localDate;
    const teaching =
      academic?.events.some(
        (event) =>
          covers(event) &&
          event.kind === "calendar_period" &&
          event.periodType === "teaching",
      ) ?? false;
    const holiday =
      academic?.events.some(
        (event) => covers(event) && event.kind === "holiday",
      ) ?? false;
    const vacation =
      academic?.events.some(
        (event) =>
          covers(event) &&
          event.kind === "calendar_period" &&
          /^(vacation|break|holidays)$/iu.test(event.periodType ?? ""),
      ) ?? false;
    if (holiday || (vacation && !teaching)) continue;
    const verification = academic?.scheduleVerification;
    const verified =
      !!verification &&
      !verification.changed &&
      !!verification.verifiedAt &&
      !!verification.validFrom &&
      !!verification.validThrough &&
      verification.validFrom <= localDate &&
      verification.validThrough >= localDate &&
      teaching;
    const relevantCourses = (study?.courses ?? []).filter(
      (course) =>
        (!course.startsOn || course.startsOn <= localDate) &&
        (!course.endsOn || course.endsOn >= localDate),
    );
    if (
      !verified &&
      (relevantCourses.length > 0 || teaching || verification?.changed)
    ) {
      unverifiedClasses = true;
      commitments.push({
        id: `unverified-schedule:${localDate}`,
        title: "Подтверди актуальное расписание",
        kind: "unverified",
        ...dayInterval(localDate, user.timezone),
      });
    }
    for (const course of study?.courses ?? []) {
      if (
        (course.startsOn && course.startsOn > localDate) ||
        (course.endsOn && course.endsOn < localDate)
      )
        continue;
      for (const slot of course.schedules) {
        if (slot.dayOfWeek !== weekdays[day.weekday % 7]) continue;
        const starts = DateTime.fromISO(`${localDate}T${slot.startTime}`, {
          zone: academic?.timezone ?? user.timezone,
        });
        const ends = DateTime.fromISO(`${localDate}T${slot.endTime}`, {
          zone: academic?.timezone ?? user.timezone,
        });
        if (!starts.isValid || !ends.isValid || ends <= starts) {
          blockUnknownDay(
            `class:${slot.id}:${localDate}`,
            "Уточни время пары",
            day.toISO()!,
          );
          warnings.push("В расписании есть пара с неизвестной длительностью.");
          continue;
        }
        if (!verified) unverifiedClasses = true;
        commitments.push({
          id: `class:${slot.id}:${localDate}`,
          title: (verified ? "" : "Уточнить расписание: ") + course.title,
          kind: verified ? "class" : "class_unverified",
          startsAt: starts.toUTC().toISO()!,
          endsAt: ends.toUTC().toISO()!,
        });
      }
    }
  }
  if (unverifiedClasses)
    warnings.push(
      "Период расписания подтверждён не полностью. Автоматические блоки в непроверенные учебные дни приостановлены: подтверди расписание.",
    );
  if (!study?.courses.length && !academic?.scheduleVerification.current)
    warnings.push(
      "Нет подтверждённого университетского расписания; наличие свободного времени относительно пар не установлено.",
    );
  const prepared = workItems.map((item) => {
    const progress = state.progress[item.id];
    if (!progress || progress.fingerprint !== studyWorkFingerprint(item))
      return item;
    return {
      ...item,
      ...(progress.estimatedMinutes === undefined
        ? {}
        : { estimatedMinutes: progress.estimatedMinutes }),
      completedMinutes: progress.completedMinutes,
      status: progress.done ? ("done" as const) : item.status,
    };
  });
  if (prepared.length > 500)
    warnings.push(
      `Слишком много работ: показаны первые 500 из ${prepared.length}. Приоритеты неполны; уменьши список активных работ.`,
    );
  const bounded =
    prepared.length > 500
      ? [...prepared]
          .sort(
            (a, b) =>
              Number(a.status !== "open") - Number(b.status !== "open") ||
              (a.dueAt ?? "z").localeCompare(b.dueAt ?? "z"),
          )
          .slice(0, 500)
      : prepared;
  if (commitments.length > 2000)
    warnings.push(
      "Слишком много событий: автоматическое распределение приостановлено до уточнения календаря.",
    );
  const boundedCommitments =
    commitments.length > 2000
      ? [
          {
            id: "calendar-overflow",
            title: "Календарь превышает лимит",
            kind: "unverified",
            startsAt: today.toUTC().toISO()!,
            endsAt: end.toUTC().toISO()!,
          },
        ]
      : commitments;
  const plan = buildStudyPlan({
    date,
    timezone: user.timezone,
    now: now.toISOString(),
    workItems: bounded,
    commitments: boundedCommitments,
    settings: planSettings,
    warnings: [...new Set(warnings)],
  });
  return {
    version: 1 as const,
    ecosystemPlannerAvailable:
      !!store.ecosystemPlannerSnapshots && results[5].status === "fulfilled",
    ...plan,
    status: plan.warnings.length ? ("partial" as const) : ("ready" as const),
    briefing: formatStudyPlanBriefing(plan, date),
    workItems: bounded,
    state,
    courses: (study?.courses ?? []).map(({ id, title }) => ({ id, title })),
    notifications: {
      enabled: prefs.morningEnabled,
      morningTime: prefs.morningTime,
      quietStart: prefs.quietStart,
      quietEnd: prefs.quietEnd,
    },
  };
}
export type StudyPlannerWorkspace = Awaited<
  ReturnType<typeof loadStudyPlannerWorkspace>
>;

export async function applyStudyPlannerMutation(
  store: LifeOSStore,
  user: TelegramUserRecord,
  mutation: StudyPlannerMutation,
): Promise<void> {
  if (!store.studyPlanner) throw new Error("Study planner unavailable");
  const state = await store.studyPlanner.load(user.userId);
  if (state.revision !== mutation.expectedRevision)
    throw new StudyPlannerConflictError();
  const next: StudyPlannerState = {
    ...state,
    items: state.items.map((item) => ({ ...item })),
    commitments: [...state.commitments],
    progress: { ...state.progress },
  };
  const putItems = async (items: StudyPlannerWorkItem[]) => {
    const summary = await store.getTmaStudySummary(user.userId, user.timezone);
    for (const item of items) {
      const course = item.courseId
        ? summary.courses.find((c) => c.id === item.courseId)
        : null;
      if (item.courseId && !course) throw new StudyPlannerOwnershipError();
      const value = { ...item, courseTitle: course?.title ?? item.courseTitle };
      const index = next.items.findIndex((saved) => saved.id === item.id);
      if (index >= 0 && mutation.action === "import_items") {
        const saved = next.items[index];
        if ((saved.courseId ?? null) !== (value.courseId ?? null))
          throw new StudyPlannerConflictError();
        value.status = saved.status;
        value.completedMinutes = saved.completedMinutes;
        value.estimatedMinutes =
          value.estimatedMinutes ?? saved.estimatedMinutes;
        if (
          value.estimatedMinutes !== null &&
          value.completedMinutes > value.estimatedMinutes
        )
          throw new StudyPlannerConflictError();
      }
      if (index < 0) next.items.push(value);
      else next.items[index] = value;
      delete next.progress[item.id];
    }
    if (next.items.length > 500) throw new StudyPlannerOwnershipError();
  };
  if (mutation.action === "settings") next.settings = mutation.settings;
  else if (mutation.action === "upsert_item") await putItems([mutation.item]);
  else if (mutation.action === "import_items") await putItems(mutation.items);
  else if (mutation.action === "upsert_commitment") {
    const index = next.commitments.findIndex(
      (c) => c.id === mutation.commitment.id,
    );
    if (index < 0) next.commitments.push(mutation.commitment);
    else next.commitments[index] = mutation.commitment;
    if (next.commitments.length > 300) throw new StudyPlannerOwnershipError();
  } else if (mutation.action === "remove_commitment")
    next.commitments = next.commitments.filter((c) => c.id !== mutation.id);
  else {
    const workspace = await loadStudyPlannerWorkspace(store, user);
    const item = workspace.workItems.find(
      (candidate) => candidate.id === mutation.id,
    );
    if (!item) throw new StudyPlannerOwnershipError();
    const completedMinutes =
      mutation.action === "complete_item"
        ? (mutation.completedMinutes ?? item.completedMinutes)
        : item.completedMinutes;
    const estimatedMinutes =
      mutation.action === "estimate_item"
        ? mutation.estimatedMinutes
        : item.estimatedMinutes;
    if (
      estimatedMinutes !== null &&
      completedMinutes > estimatedMinutes &&
      (mutation.action === "estimate_item" ||
        mutation.completedMinutes !== undefined)
    )
      throw new StudyPlannerOwnershipError();
    const own = next.items.find((candidate) => candidate.id === item.id);
    if (own) {
      own.completedMinutes = completedMinutes;
      own.estimatedMinutes = estimatedMinutes;
      if (mutation.action === "complete_item" && mutation.done !== undefined)
        own.status = mutation.done ? "done" : "open";
    } else
      next.progress[item.id] = {
        completedMinutes,
        estimatedMinutes,
        done:
          mutation.action === "complete_item"
            ? (mutation.done ?? item.status === "done")
            : item.status === "done",
        fingerprint: studyWorkFingerprint(item),
      };
    if (Object.keys(next.progress).length > 1000)
      throw new StudyPlannerOwnershipError();
  }
  await store.studyPlanner.save(user.userId, next, state.revision);
}
export class StudyPlannerOwnershipError extends Error {
  constructor() {
    super("study_planner_item_unavailable");
  }
}
