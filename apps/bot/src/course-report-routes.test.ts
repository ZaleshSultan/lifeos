import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { courseReportResponse } from "./course-report-routes.js";

it("reads the same owner-bound report, with missing marks, a real zero, and dated changes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lifeos-tma-report-"));
  const file = join(dir, "view.json");
  const user = {
    userId: "owner",
    telegramUserId: 30,
    status: "active",
  } as const;
  const base = "https://example.test/api/tma/study/course-reports";
  const get = (
    path = "",
    identity: Parameters<typeof courseReportResponse>[2] = user,
  ) => courseReportResponse("GET", new URL(base + path), identity, file);
  try {
    expect((await get()).body).toEqual({
      data: { syncedAt: null, coverage: "unknown", courses: [] },
    });
    const date = "2026-11-21T00:00:00Z";
    const change = {
      kind: "observed",
      at: date,
      before: { value: 7, max: 10 },
      after: { value: 8, max: 10 },
    };
    const row = {
      moodleCourseId: "22",
      title: "Math",
      status: "awaiting_grades",
      coverage: "partial",
      syncedAt: date,
      final: null,
      total: 0,
      examEndsAt: date,
      registers: { final: null, total: { value: 0, max: 100 } },
      works: [
        {
          key: "moodle:22:3",
          title: "Lab",
          value: 8,
          max: 10,
          history: [change],
          rawPrivate: "secret",
        },
      ],
    };
    await writeFile(
      file,
      JSON.stringify({
        owner: user.userId,
        chat: "30",
        syncedAt: date,
        coverage: "partial",
        courses: [row],
      }),
    );
    const list = await get();
    expect(list.body).toMatchObject({
      data: { courses: [{ final: null, total: 0, coverage: "partial" }] },
    });
    expect(JSON.stringify(list.body)).not.toContain("works");
    const detail = await get("/22");
    expect(detail.body).toMatchObject({
      data: {
        course: {
          works: [{ history: [change] }],
          registers: { final: null, total: { value: 0 } },
        },
      },
    });
    expect(JSON.stringify(detail.body)).not.toContain("secret");
    for (const wrong of [
      { ...user, userId: "other" },
      { ...user, telegramUserId: 20 },
    ]) {
      expect((await get("", wrong)).body).toMatchObject({
        data: { courses: [] },
      });
      expect((await get("/22", wrong)).status).toBe(404);
    }
    expect((await get("/23")).status).toBe(404);
    expect((await get("/22?user=owner")).status).toBe(400);
    expect(
      (await courseReportResponse("POST", new URL(base), user, file)).status,
    ).toBe(405);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
