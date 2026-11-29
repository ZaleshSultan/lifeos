import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DAILY_LIFE_PREFERENCES } from "../../../../../packages/core/src/daily-life.js";
import { DEFAULT_STUDY_PLANNER_SETTINGS } from "../../../../../packages/core/src/study-planner.js";
import type { StudyPlannerWorkspace } from "../../api/study-planner";
import { DraftOwnerContext, draftStorageKey } from "../../lib/session-draft";
import { StudyPlanner } from "./StudyPlanner";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../../telegram", () => ({ telegram: {} }));
vi.mock("../../api/study-planner", () => ({
  studyPlannerQueryKey: ["study-planner"],
  useStudyPlanner: mocks.query,
  useSaveStudyPlanner: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("../../api/daily-life", () => ({
  useDailyPreferences: () => ({
    data: { ...DEFAULT_DAILY_LIFE_PREFERENCES },
    refetch: vi.fn(),
  }),
  dailyLifeRequest: vi.fn(),
}));

function workspace(): StudyPlannerWorkspace {
  return {
    version: 1,
    generatedAt: "2026-11-28T03:00:00Z",
    timezone: "Asia/Qyzylorda",
    date: "2026-11-28",
    status: "partial",
    briefing: "Сегодня прочитай главу перед парой. Завтра хакатон.",
    warnings: ["Данные LMS требуют обновления."],
    days: [
      {
        date: "2026-11-28",
        availableMinutes: 180,
        plannedMinutes: 45,
        commitments: [
          {
            id: "gym",
            title: "Зал",
            kind: "gym",
            startsAt: "2026-11-28T13:00:00Z",
            endsAt: "2026-11-28T14:30:00Z",
          },
        ],
        blocks: [
          {
            id: "block",
            workItemId: "reading",
            kind: "reading",
            courseId: "course",
            courseTitle: "Neuroscience",
            title: "Глава 3",
            startsAt: "2026-11-28T04:00:00Z",
            endsAt: "2026-11-28T04:45:00Z",
            minutes: 45,
            estimated: true,
            reason: "Подготовка до пары; завтра день занят.",
          },
        ],
      },
    ],
    workItems: [
      {
        id: "reading",
        title: "Глава 3",
        kind: "reading",
        courseId: "course",
        courseTitle: "Neuroscience",
        dueAt: null,
        classStartsAt: "2026-11-28T06:00:00Z",
        estimatedMinutes: null,
        completedMinutes: 0,
        status: "open",
        source: "syllabus",
        sourceRef: "Учебник, стр. 20–35",
      },
    ],
    state: {
      revision: 1,
      settings: { ...DEFAULT_STUDY_PLANNER_SETTINGS },
      items: [],
      commitments: [],
    },
    courses: [{ id: "course", title: "Neuroscience" }],
    notifications: {
      enabled: false,
      morningTime: "08:00",
      quietStart: "22:00",
      quietEnd: "07:00",
    },
  };
}
function render(data: StudyPlannerWorkspace | undefined, isError = false) {
  mocks.query.mockReturnValue({
    data,
    isLoading: false,
    isError,
    error: isError ? new Error("private-database-error") : null,
    refetch: vi.fn(),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  try {
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          DraftOwnerContext.Provider,
          { value: 42 },
          createElement(StudyPlanner),
        ),
      ),
    );
  } finally {
    client.clear();
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("shared study planner", () => {
  it("shows local times, fixed gym, assigned materials, estimated effort and reasons", () => {
    const html = render(workspace());
    expect(html).toContain("09:00–09:45");
    expect(html).toContain("18:00–19:30");
    expect(html).toContain("Глава 3");
    expect(html).toContain("Учебник, стр. 20–35");
    expect(html).toContain("время оценочное");
    expect(html).toContain("Подготовка до пары; завтра день занят.");
    expect(html).toContain("Данные LMS требуют обновления.");
    expect(html).toContain("работу в LMS нужно отправить отдельно");
    expect(html).not.toContain('checked=""');
  });
  it("renders an honest unavailable state without provider diagnostics or invented classes", () => {
    const html = render(undefined, true);
    expect(html).toContain("Не удалось загрузить учебный план");
    expect(html).not.toContain("private-database-error");
    expect(html).not.toContain("Глава 3");
    expect(html).not.toContain("Пары сегодня");
  });
  it("marks empty plans and escapes syllabus source text", () => {
    const data = workspace();
    data.days[0].commitments = [];
    data.days[0].blocks = [];
    data.workItems[0].sourceRef = '<img src=x onerror="alert(1)">';
    const html = render(data);
    expect(html).toContain(
      "На этот день нет записанных событий и учебных блоков.",
    );
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img");
  });

  it("offers total-effort estimates for source items while retaining the manual editor", () => {
    const data = workspace();
    const manual = {
      ...data.workItems[0],
      id: "manual-reading",
      source: "manual",
    };
    data.state.items = [manual];
    data.workItems = [
      manual,
      {
        ...manual,
        id: "lms:assignment",
        title: "LMS assignment",
        source: "lms",
        completedMinutes: 45,
        estimatedMinutes: null,
      },
      {
        ...manual,
        id: "assessment:exam",
        title: "Imported exam",
        source: "assessment",
        estimatedMinutes: 180,
      },
      { ...manual, id: "task:essay", title: "Essay", source: "task" },
    ];
    const html = render(data);
    expect(html.match(/Всего на подготовку, мин/gu)).toHaveLength(3);
    expect(html).not.toContain('name="estimatedMinutes:manual-reading"');
    expect(html).toContain(">Изменить</button>");
    const unknown = html.match(
      /<input[^>]*name="estimatedMinutes:lms:assignment"[^>]*>/u,
    )?.[0];
    expect(unknown).toContain('min="45"');
    expect(unknown).toContain('max="10080"');
    expect(unknown).toContain('value=""');
    expect(unknown).not.toContain("required");
    expect(
      html.match(
        /<input[^>]*name="estimatedMinutes:assessment:exam"[^>]*>/u,
      )?.[0],
    ).toContain('value="180"');
    expect(html).toContain(
      "Оценка для плана LifeOS включает уже потраченное время",
    );
    expect(html).toContain("длительность пока неизвестна");
  });

  it.each(["240", ""])(
    "restores the owner-scoped unsaved effort %j even after the source estimate changes",
    (unsaved) => {
      const data = workspace();
      data.workItems = [
        {
          ...data.workItems[0],
          id: "lms:assignment",
          source: "lms",
          estimatedMinutes: 120,
        },
      ];
      const stored = {
        work: {
          id: "",
          title: "",
          kind: "reading",
          courseId: "",
          due: "",
          lesson: "",
          minutes: "",
          sourceRef: "",
        },
        commitment: { id: "", title: "", kind: "gym", start: "", end: "" },
        settings: null,
        importText: "",
        estimates: { "lms:assignment": unsaved },
      };
      const getItem = vi.fn((key: string) =>
        key === draftStorageKey(42, "study-planner")
          ? JSON.stringify(stored)
          : null,
      );
      vi.stubGlobal("window", { sessionStorage: { getItem } });
      for (const revision of [1, 2]) {
        data.state.revision = revision;
        data.workItems[0].estimatedMinutes = revision === 1 ? 120 : 180;
        const html = render(data);
        const input = html.match(
          /<input[^>]*name="estimatedMinutes:lms:assignment"[^>]*>/u,
        )?.[0];
        expect(input).toContain(`value="${unsaved}"`);
        expect(html).toContain("Отменить изменение");
      }
      expect(getItem).toHaveBeenCalledWith(
        draftStorageKey(42, "study-planner"),
      );
    },
  );
});
