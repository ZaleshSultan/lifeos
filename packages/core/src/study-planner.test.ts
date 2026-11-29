import { describe, expect, it } from "vitest";
import {
  buildStudyPlan,
  formatStudyPlanBriefing,
  MAX_STUDY_PLANNER_HORIZON_DAYS,
  MAX_STUDY_PLANNER_WARNINGS,
  resolveStudyPlannerSettings,
  StudyPlannerInputError,
  type StudyPlanInput,
  type StudyPlannerWorkItem,
} from "./study-planner.js";

const item = (
  patch: Partial<StudyPlannerWorkItem> = {},
): StudyPlannerWorkItem => ({
  id: "networks-assignment",
  title: "Подготовить лабораторную",
  kind: "assignment",
  courseId: "networks",
  courseTitle: "Computer Networks",
  dueAt: "2026-12-01T18:00:00+05:00",
  estimatedMinutes: 180,
  completedMinutes: 0,
  status: "open",
  source: "owner_provided",
  sourceRef: "syllabus.pdf, p. 7",
  ...patch,
});
const base: StudyPlanInput = {
  date: "2026-11-28",
  timezone: "Asia/Almaty",
  now: "2026-11-28T08:00:00+05:00",
  commitments: [],
  workItems: [],
  settings: { horizonDays: 4 },
};
const allBlocks = (plan: ReturnType<typeof buildStudyPlan>) =>
  plan.days.flatMap((day) => day.blocks);

describe("adaptive study planning", () => {
  it("brings preparation forward before a two-day hackathon without colliding with classes or gym", () => {
    const input: StudyPlanInput = {
      ...base,
      workItems: [item({ dueAt: "2026-11-30T23:00:00+05:00" })],
      commitments: [
        {
          id: "classes",
          kind: "class",
          title: "Пары",
          startsAt: "2026-11-28T09:00:00+05:00",
          endsAt: "2026-11-28T12:00:00+05:00",
        },
        {
          id: "gym",
          kind: "gym",
          title: "Зал",
          startsAt: "2026-11-28T14:00:00+05:00",
          endsAt: "2026-11-28T15:30:00+05:00",
        },
        {
          id: "hackathon",
          kind: "hackathon",
          title: "Хакатон",
          startsAt: "2026-11-29T00:00:00+05:00",
          endsAt: "2026-12-01T00:00:00+05:00",
        },
      ],
    };
    const plan = buildStudyPlan(input);
    expect(plan).toEqual(buildStudyPlan(input));
    expect(plan.days[0].plannedMinutes).toBe(180);
    expect(plan.days[1].blocks).toEqual([]);
    expect(plan.days[2].blocks).toEqual([]);
    expect(plan.work[0]).toMatchObject({
      plannedMinutes: 180,
      unplannedMinutes: 0,
      status: "planned",
    });
    const blocks = allBlocks(plan);
    expect(blocks[0].startsAt).toBe("2026-11-28T07:15:00.000Z");
    for (const block of blocks) {
      expect(block.reason).toContain("Хакатон");
      for (const commitment of input.commitments) {
        const start = Date.parse(commitment.startsAt) - 15 * 60000;
        const end = Date.parse(commitment.endsAt) + 15 * 60000;
        expect(
          Date.parse(block.endsAt) <= start ||
            Date.parse(block.startsAt) >= end,
        ).toBe(true);
      }
    }
    const message = formatStudyPlanBriefing(plan, base.date);
    expect(message).toContain("Делаем заранее");
    expect(message).toContain("Хакатон");
    expect(message).toContain("Зал");
    expect(message).toContain("180 мин");
  });

  it("splits remaining effort across multiple days once, with daily caps and real breaks", () => {
    const plan = buildStudyPlan({
      ...base,
      settings: {
        horizonDays: 3,
        maxStudyMinutesPerDay: 120,
        blockMinutes: 45,
        breakMinutes: 10,
      },
      workItems: [
        item({
          estimatedMinutes: 350,
          completedMinutes: 50,
          dueAt: "2026-12-02T18:00:00+05:00",
        }),
      ],
    });
    expect(plan.days.map((day) => day.plannedMinutes)).toEqual([120, 120, 60]);
    expect(allBlocks(plan).reduce((sum, block) => sum + block.minutes, 0)).toBe(
      300,
    );
    expect(new Set(allBlocks(plan).map((block) => block.id)).size).toBe(
      allBlocks(plan).length,
    );
    expect(plan.work[0].remainingMinutes).toBe(300);
    for (const day of plan.days) {
      for (let index = 1; index < day.blocks.length; index += 1)
        expect(
          Date.parse(day.blocks[index].startsAt) -
            Date.parse(day.blocks[index - 1].endsAt),
        ).toBeGreaterThanOrEqual(10 * 60000);
    }
  });

  it("finishes reading before its class even when an assignment deadline is later", () => {
    const plan = buildStudyPlan({
      ...base,
      workItems: [
        item({ id: "later", estimatedMinutes: 120 }),
        item({
          id: "reading",
          kind: "reading",
          title: "Главы 2–3",
          estimatedMinutes: 60,
          classStartsAt: "2026-11-28T12:00:00+05:00",
        }),
      ],
      commitments: [
        {
          id: "seminar",
          kind: "class",
          title: "Семинар",
          startsAt: "2026-11-28T12:00:00+05:00",
          endsAt: "2026-11-28T14:00:00+05:00",
        },
      ],
    });
    const reading = allBlocks(plan).filter(
      (block) => block.workItemId === "reading",
    );
    expect(reading.reduce((sum, block) => sum + block.minutes, 0)).toBe(60);
    expect(
      reading.every(
        (block) =>
          Date.parse(block.endsAt) <= Date.parse("2026-11-28T11:30:00+05:00"),
      ),
    ).toBe(true);
    expect(plan.days[0].blocks[0].workItemId).toBe("reading");
    expect(reading[0].reason).toContain("Подготовка к паре");
    expect(
      plan.work.find((work) => work.workItemId === "reading")?.deadlineAt,
    ).toBe("2026-11-28T07:00:00.000Z");
  });

  it("omits completed/cancelled work and does not mistake elapsed estimates for completion", () => {
    const plan = buildStudyPlan({
      ...base,
      workItems: [
        item({ id: "done", status: "done" }),
        item({ id: "cancelled", status: "cancelled" }),
        item({ id: "at-estimate", estimatedMinutes: 60, completedMinutes: 60 }),
      ],
    });
    expect(allBlocks(plan)).toEqual([]);
    expect(plan.work.map((work) => work.status)).toEqual([
      "done",
      "cancelled",
      "no_remaining",
    ]);
    expect(plan.work[2].reason).toContain("отметь завершение отдельно");
    expect(plan.unplanned).toEqual([]);
  });

  it("reports overload instead of extending the study cap or moving work past its deadline", () => {
    const plan = buildStudyPlan({
      ...base,
      settings: { horizonDays: 2, maxStudyMinutesPerDay: 60 },
      workItems: [
        item({ estimatedMinutes: 200, dueAt: "2026-11-28T20:00:00+05:00" }),
      ],
    });
    expect(plan.days.map((day) => day.plannedMinutes)).toEqual([60, 0]);
    expect(plan.unplanned[0]).toMatchObject({
      plannedMinutes: 60,
      unplannedMinutes: 140,
      status: "partial",
    });
    expect(plan.unplanned[0].reason).toContain("140 мин");
    expect(formatStudyPlanBriefing(plan, base.date)).toContain(
      "Не размещено: 1 работ, 140 мин",
    );
  });

  it("rejects malformed/past deadlines without inventing a later date", () => {
    const plan = buildStudyPlan({
      ...base,
      workItems: [
        item({ id: "past", dueAt: "2026-11-27T18:00:00+05:00" }),
        item({ id: "bad", dueAt: "2026-02-30T18:00:00+05:00" }),
        item({ id: "local", dueAt: "2026-11-28T18:00:00" }),
        item({ id: "tight", dueAt: "2026-11-28T08:10:00+05:00" }),
      ],
    });
    expect(allBlocks(plan)).toEqual([]);
    expect(plan.work.map((work) => work.status)).toEqual([
      "unplanned",
      "invalid",
      "invalid",
      "unplanned",
    ]);
    expect(plan.work[0].reason).toContain("Срок уже прошёл");
    expect(plan.work[3].reason).toContain("запасом");
    expect(plan.unplanned).toHaveLength(4);
  });

  it("leaves missing due dates unknown and clearly labels provisional remaining effort", () => {
    const plan = buildStudyPlan({
      ...base,
      workItems: [
        item({
          kind: "reading",
          dueAt: null,
          estimatedMinutes: null,
          completedMinutes: 90,
        }),
      ],
    });
    expect(plan.work[0]).toMatchObject({
      deadlineAt: null,
      remainingMinutes: 30,
      plannedMinutes: 30,
      estimated: true,
    });
    expect(allBlocks(plan)[0]).toMatchObject({ estimated: true, minutes: 30 });
    expect(
      plan.warnings.some((warning) =>
        warning.includes("время пары не указано"),
      ),
    ).toBe(true);
    expect(
      plan.warnings.some((warning) =>
        warning.includes("остаток времени неизвестен"),
      ),
    ).toBe(true);
    expect(formatStudyPlanBriefing(plan, base.date)).toContain(
      "предварительная оценка",
    );
  });

  it("honors local date boundaries, excludes past instants and handles an overnight commitment", () => {
    const plan = buildStudyPlan({
      ...base,
      now: "2026-11-28T19:30:25Z", // Already 29 November, 00:30 in Kazakhstan.
      settings: {
        horizonDays: 3,
        dayStartHour: 0,
        dayEndHour: 3,
        transitionMinutes: 0,
        deadlineBufferMinutes: 0,
      },
      commitments: [
        {
          id: "overnight",
          kind: "personal",
          title: "Личные дела",
          startsAt: "2026-11-28T23:30:00+05:00",
          endsAt: "2026-11-29T01:00:00+05:00",
        },
      ],
      workItems: [item({ estimatedMinutes: 30 })],
    });
    expect(plan.days[0].blocks).toEqual([]);
    expect(plan.days[1].blocks[0].startsAt).toBe("2026-11-28T20:00:00.000Z");
    expect(plan.days[1].commitments[0].id).toBe("overnight");
    expect(
      allBlocks(plan).every(
        (block) =>
          Date.parse(block.startsAt) >= Date.parse("2026-11-28T19:30:25Z"),
      ),
    ).toBe(true);
  });

  it("does not offer availability when a fixed event has an unknown end", () => {
    const plan = buildStudyPlan({
      ...base,
      workItems: [item()],
      commitments: [
        {
          id: "incomplete",
          kind: "class",
          title: "Пара без конца",
          startsAt: "2026-11-28T10:00:00+05:00",
          endsAt: "",
        },
      ],
    });
    expect(allBlocks(plan)).toEqual([]);
    expect(plan.days.every((day) => day.availableMinutes === 0)).toBe(true);
    expect(plan.unplanned[0].reason).toContain("Занятость не подтверждена");
    expect(
      plan.warnings.some((warning) =>
        warning.includes("нет корректного начала и конца"),
      ),
    ).toBe(true);
  });

  it("handles the daylight-saving fold with the existing timezone-aware planner", () => {
    const plan = buildStudyPlan({
      ...base,
      date: "2026-11-01",
      timezone: "America/New_York",
      now: "2026-11-01T00:00:00-04:00",
      settings: {
        horizonDays: 1,
        dayStartHour: 1,
        dayEndHour: 3,
        maxStudyMinutesPerDay: 180,
        breakMinutes: 0,
      },
      workItems: [item({ estimatedMinutes: 180, dueAt: null })],
    });
    expect(plan.days[0].availableMinutes).toBe(180);
    expect(plan.days[0].plannedMinutes).toBe(180);
    expect(allBlocks(plan)[0].startsAt).toBe("2026-11-01T05:00:00.000Z");
    expect(allBlocks(plan).at(-1)?.endsAt).toBe("2026-11-01T08:00:00.000Z");
  });

  it("bounds settings, validates unique identities and permits an explicit zero study cap", () => {
    expect(resolveStudyPlannerSettings().horizonDays).toBe(
      MAX_STUDY_PLANNER_HORIZON_DAYS,
    );
    expect(MAX_STUDY_PLANNER_HORIZON_DAYS).toBe(14);
    for (const settings of [
      { horizonDays: 15 },
      { horizonDays: 0 },
      { blockMinutes: 0 },
      { dayStartHour: 21, dayEndHour: 9 },
      { breakMinutes: -1 },
      { transitionMinutes: NaN },
      { maxStudyMinutesPerDay: 721 },
    ])
      expect(() => resolveStudyPlannerSettings(settings)).toThrow(
        StudyPlannerInputError,
      );
    expect(() =>
      buildStudyPlan({ ...base, workItems: [item(), item()] }),
    ).toThrow(StudyPlannerInputError);
    const plan = buildStudyPlan({
      ...base,
      settings: { horizonDays: 1, maxStudyMinutesPerDay: 0 },
      workItems: [item()],
    });
    expect(allBlocks(plan)).toEqual([]);
    expect(plan.unplanned[0].unplannedMinutes).toBe(180);
  });

  it("bounds 500-item warning floods while retaining calendar uncertainty and every work report", () => {
    const sourceWarning =
      "Источник календаря не обновлён; свободное время требует проверки.";
    const plan = buildStudyPlan({
      ...base,
      settings: { horizonDays: 2 },
      warnings: [sourceWarning, sourceWarning],
      commitments: [
        {
          id: "unknown-class",
          kind: "class",
          title: "Пара без длительности",
          startsAt: "2026-11-28T10:00:00+05:00",
          endsAt: "",
        },
      ],
      workItems: Array.from({ length: 500 }, (_, index) =>
        item({
          id: `reading-${index}`,
          title: `Чтение ${index}`,
          kind: "reading",
          dueAt: null,
          estimatedMinutes: null,
        }),
      ),
    });
    expect(plan.warnings).toHaveLength(MAX_STUDY_PLANNER_WARNINGS);
    expect(new Set(plan.warnings).size).toBe(MAX_STUDY_PLANNER_WARNINGS);
    expect(plan.warnings[0]).toBe(sourceWarning);
    expect(plan.warnings[1]).toContain("Свободное время не подтверждено");
    // Four distinct warnings per reading + the two distinct source warnings.
    expect(plan.warnings.at(-1)).toContain(
      "Не показано ещё 1003 предупреждений из 2002",
    );
    expect(plan.work).toHaveLength(500);
    expect(plan.unplanned).toHaveLength(500);
    expect(
      plan.work.every(
        (work) =>
          work.reason?.includes("Занятость не подтверждена") &&
          work.unplannedMinutes === 30,
      ),
    ).toBe(true);
    expect(allBlocks(plan)).toEqual([]);
  });

  it("keeps the whole multibyte briefing inside the existing digest's atomic-line budget", () => {
    const plan = buildStudyPlan({
      ...base,
      settings: { horizonDays: 1, maxStudyMinutesPerDay: 360 },
      workItems: Array.from({ length: 10 }, (_, index) =>
        item({
          id: `long-${index}`,
          dueAt: "2026-11-29T18:00:00+05:00",
          title: "Длинное название задания 文".repeat(18),
          courseTitle: "Подробное название дисциплины 文".repeat(7),
          estimatedMinutes: 45,
        }),
      ),
      commitments: [
        ...Array.from({ length: 3 }, (_, index) => ({
          id: `personal-${index}`,
          kind: "personal",
          title: "Подробное название личного события 文".repeat(8),
          startsAt: `2026-11-28T0${index + 1}:00:00+05:00`,
          endsAt: `2026-11-28T0${index + 1}:30:00+05:00`,
        })),
        {
          id: "hackathon",
          kind: "event",
          title: "Хакатон и длинное название события 文".repeat(6),
          startsAt: "2026-11-29T09:00:00+05:00",
          endsAt: "2026-11-29T17:00:00+05:00",
        },
      ],
      warnings: Array.from(
        { length: 8 },
        (_, index) =>
          `Источник ${index} недоступен: ${"неподтверждённые данные 文".repeat(18)}`,
      ),
    });
    const text = formatStudyPlanBriefing(plan, base.date);
    expect(text.length).toBeLessThanOrEqual(1900);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(4500);
    expect(text).toContain("Не размещено");
    expect(text).toContain("Дополнительных предупреждений:");
    expect(text).toContain("остальные — в LifeOS");
    expect(text).toContain("Сокращённый обзор");
    expect(text).toContain("выполнение отмечается отдельно");
    const rendererPrefix =
      "Доброе утро · 28.11.2026 · Asia/Almaty\nУчебный план:\n";
    expect((rendererPrefix + text).length).toBeLessThan(3700);
    expect(new TextEncoder().encode(rendererPrefix + text).length).toBeLessThan(
      6800,
    );
  });
});
