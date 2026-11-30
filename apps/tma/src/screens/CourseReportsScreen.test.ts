import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CourseReport } from "../api/course-reports";
import { telegramStudyLaunch } from "../lib/study-launch";
import { CourseReportView, ReportListView } from "./CourseReportsScreen";
import { StudyScreen } from "./StudyScreen";

const mocks = vi.hoisted(() => ({ reports: vi.fn(), study: vi.fn() }));
vi.mock("../api/study", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/study")>()),
  useStudyQuery: mocks.study,
}));
vi.mock("../api/course-reports", () => ({ useCourseReports: mocks.reports }));
vi.mock("../telegram", () => ({ telegram: { initData: "" } }));

const syncedAt = "2026-11-19T06:00:00Z";
const source = { syncedAt, coverage: "partial" as const };
const course: CourseReport = {
  moodleCourseId: "2278",
  title: "Сети",
  status: "reported",
  examEndsAt: syncedAt,
  final: 0,
  total: 75,
  registers: { final: { value: 0, max: 100 }, total: { value: 75, max: 100 } },
  works: [
    {
      key: "lab",
      title: "Лабораторная",
      value: 8,
      max: 10,
      graded_at: "2026-11-19T02:00:00Z",
      first_seen_at: syncedAt,
      history_truncated: true,
      history: [
        {
          kind: "observed",
          at: syncedAt,
          before: { value: 0, max: 10 },
          after: { value: 8, max: 10 },
        },
      ],
    },
    { key: "draft", title: "Черновик", value: null, tracked_at: syncedAt },
  ],
};
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Telegram study launches", () => {
  it.each([
    ["?tgWebAppStartParam=reports", "", "study", null],
    ["#tgWebAppStartParam=report_2278", "", "study", "2278"],
    ["?startapp=report_7", "", "study", "7"],
    ["?startapp=reports", "start_param=lms", "lms", null],
  ])("resolves %s", (location, data, screen, id) => {
    const result = telegramStudyLaunch(
      new URL("https://lifeos.example/" + location),
      data!,
    );
    expect(result?.searchParams.get("screen")).toBe(screen);
    expect(result?.searchParams.get("studyTab")).toBe(
      screen === "study" ? "reports" : null,
    );
    expect(result?.searchParams.get("moodleCourseId")).toBe(id);
  });
  it.each(["report_..%2Fadmin", "report_0", "anything"])(
    "ignores invalid start value %s",
    (value) => {
      expect(
        telegramStudyLaunch(
          new URL("https://lifeos.example/?startapp=" + value),
          "",
        ),
      ).toBeNull();
    },
  );
  it("preserves an explicit destination after navigating within the app", () => {
    expect(
      telegramStudyLaunch(
        new URL(
          "https://lifeos.example/?screen=home#tgWebAppStartParam=reports",
        ),
        "",
      ),
    ).toBeNull();
  });
});

describe("course reports", () => {
  it("renders all registers, ungraded work, actual/observed dates and real zero values", () => {
    const html = renderToStaticMarkup(
      createElement(CourseReportView, { course, source }),
    );
    for (const label of [
      "RegMid",
      "RegEnd",
      "RegTerm",
      "Final",
      "Total",
      "Черновик",
      "Нет балла",
      "0 / 100",
      "0 / 10 → 8 / 10",
      "Выставлено в Moodle · 19.11.2026, 07:00",
      "Впервые замечено LifeOS · 19.11.2026, 11:00",
      "Более ранние записи",
      "Получена часть ведомости",
      "Отчёт отправлен в Telegram",
    ]) {
      expect(html).toContain(label);
    }
  });
  it("prefers the subject's own timestamp and coverage, including an unknown timestamp", () => {
    const html = renderToStaticMarkup(
      createElement(CourseReportView, {
        course: { ...course, syncedAt: null, coverage: "complete" },
        source,
      }),
    );
    expect(html).toContain("Время синхронизации Moodle неизвестно");
    expect(html).not.toContain("Получена часть ведомости");
  });
  it("does not imply an unavailable gradebook is empty", () => {
    const html = renderToStaticMarkup(
      createElement(ReportListView, {
        courses: [],
        source: { syncedAt: null, coverage: "unknown" },
        onSelect: vi.fn(),
      }),
    );
    expect(html).toContain("Ведомость с оценками пока недоступна");
    expect(html).toContain("Время синхронизации Moodle неизвестно");
  });
  it("keeps an embedded calculator active when a report link remains in the URL", () => {
    vi.stubGlobal("window", {
      location: { search: "?studyTab=reports&moodleCourseId=2278" },
    });
    const initial = { timezone: "Asia/Almaty", courses: [], records: [] };
    mocks.study.mockReturnValue({ data: initial, isLoading: false });
    const client = new QueryClient();
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(StudyScreen, {
          onOpenLms: vi.fn(),
          embeddedCalculator: {
            initial,
            courseId: "math",
            onCourseChange: vi.fn(),
          },
        }),
      ),
    );
    expect(mocks.study).toHaveBeenCalledWith({
      initialData: initial,
      refreshOnOpen: true,
    });
    expect(mocks.reports).not.toHaveBeenCalled();
    expect(html).toContain("Курсы пока не добавлены");
    expect(html).not.toContain("Итоги по предметам");
    client.clear();
  });
  it.each([
    ["2278", "2278"],
    ["..%2Fwrong", null],
  ])(
    "enters the study report %s without the general study query",
    (input, id) => {
      vi.stubGlobal("window", {
        location: {
          search: "?screen=study&studyTab=reports&moodleCourseId=" + input,
        },
      });
      mocks.reports.mockReturnValue({
        data: id ? { ...source, course } : { ...source, courses: [course] },
      });
      const html = renderToStaticMarkup(
        createElement(StudyScreen, { onOpenLms: vi.fn() }),
      );
      expect(mocks.reports).toHaveBeenCalledWith(id);
      expect(html).toContain(id ? "К предметам" : "К оценкам");
      expect(html).toContain("Сети");
    },
  );
});
