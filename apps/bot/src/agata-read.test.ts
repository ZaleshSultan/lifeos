import { randomBytes } from "node:crypto";
import { mkdtemp, unlink, writeFile, rmdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DateTime } from "luxon";
import type { LifeOSStore } from "@lifeos/db";
import { afterEach, describe, it, expect, vi } from "vitest";
import { createBotServer } from "./server.js";
import { operations, tokenHash } from "./agata-grant.js";
import { ownerCourseReports, projectCourseReportList } from "./agata-course-reports.js";

const owner = "11111111-1111-4111-8111-111111111111";
const zone = "Asia/Qyzylorda";
const today = DateTime.now().setZone(zone);
const date = today.toISODate()!;
const original = "fixture source title";
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "agata-boundary-")),
    file = join(dir, "grant");
  const token = "agata1_" + randomBytes(32).toString("base64url");
  const grant = {
    version: 1,
    userId: owner,
    scopes: [...operations],
    tokenSha256: tokenHash(token).toString("hex"),
    expiresAt: today.plus({ days: 1 }).toISO(),
  };
  await writeFile(file, JSON.stringify(grant));
  const verified = {
    validFrom: date,
    validThrough: date,
    current: true,
    changed: false,
    verifiedAt: today.toISO(),
  };
  const academic = {
    timezone: zone,
    sources: [
      {
        key: "ref",
        label: original,
        kind: "official_calendar",
        verifiedAt: today.toISO(),
      },
    ],
    events: [
      {
        sourceKey: "ref",
        title: "term",
        kind: "calendar_period",
        status: "confirmed",
        periodType: "teaching",
        startsOn: date,
        endsOn: date,
      },
    ],
    scheduleVerification: verified,
    lms: {
      configured: true,
      state: "connected",
      stale: false,
      lastSuccessfulSyncAt: today.toISO(),
    },
    truncated: false,
  };
  const work = {
    lastSyncSuccessAt: today.toISO(),
    truncated: false,
    stale: false,
    warnings: [],
    unsupportedFeatures: [],
    items: [
      {
        title: "grade",
        courseTitle: "class",
        category: "graded",
        score: 0,
        maxScore: 70,
        percentage: 0,
        submissionStatus: "graded",
        source: "moodle",
      },
    ],
  };
  const account = { userId: owner, status: "active", timezone: zone };
  const reports = {
    coverage: "complete",
    syncedAt: today.toISO(),
    courses: [
      {
        moodleCourseId: "sensitive-moodle-id",
        title: "Numerical methods",
        status: "ready",
        final: 0 as number | null,
        total: 82.25,
        syncedAt: today.toISO() as string | null,
        coverage: "complete",
        works: [{ key: "sensitive-work", history: ["sensitive-history"] }],
      },
    ],
  };
  const readCourseReports = vi.fn(async (_owner: string) => reports);
  const courses = [
    {
      id: "sensitive-id",
      title: "French",
      startsOn: null,
      endsOn: null,
      schedules: [
        {
          dayOfWeek: today.setLocale("en").weekdayLong!.toLowerCase(),
          startTime: "08:30",
          endTime: "09:30",
          room: "A",
          sessionType: "class",
        },
      ],
    },
  ];
  const store = {
    dailyLife: {
      tasks: vi.fn(async () => ({tasks: [
        {id: "sensitive-task-id", title: "pending task", status: "inbox", notes: "sensitive-notes", dueAt: null, updatedAt: today.toISO()},
        {id: "sensitive-done-id", title: "sensitive-completed-task", status: "done"}], truncated: false})),
      manageTask: vi.fn(async (_owner, _id, _request, patch) => ({title: patch.title, status: "inbox", updatedAt: today.toISO()})),
    },
    listAgataExpenses: vi.fn(async () => [{amount: 2.5, currency: "USD"}, {amount: 1.5, currency: "USD"}, {amount: 300, currency: "KZT"}]),
    resolveUserById: vi.fn(async (_owner: string) => account),
    getTmaStudySummary: vi.fn(async (_owner: string) => ({
      courses,
      records: [],
    })),
    academicConcierge: { overview: vi.fn(async (_owner: string) => academic) },
    getLmsWork: vi.fn(async (_owner: string) => work),
    listAcademicRecords: vi.fn(async (_owner: string) => []),
    getWorkoutHistory: vi.fn(async (_owner: string) => []),
    listExternalSources: vi.fn(async (_owner: string) => [
      {
        sourceKey: "google_calendar",
        sourceType: "calendar",
        displayName: "calendar",
        status: "connected",
        lastSyncAt: today.toISO(),
        configJson: "sensitive-configuration",
      },
    ]),
    getPlanningSnapshot: vi.fn(async (_owner: string) => ({
      tasks: [],
      events: [],
      reminders: [],
      projects: [],
      courses: [],
      schedules: [],
      assessments: [],
      history: [],
      truncated: false,
      historyTruncated: false,
    })),
    resolveCurrentMode: vi.fn(async (_owner: string) => ({ mode: "normal" })),
  };
  const server = createBotServer({
    readCourseReports,
    store: store as unknown as LifeOSStore,
    config: { agataGrantFile: file },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base =
    "http://127.0.0.1:" +
    (server.address() as AddressInfo).port +
    "/api/agata/v1/";
  const fetchOp = (path: string, init: RequestInit = {}) =>
    fetch(base + path, {
      headers: { authorization: "Bearer " + token },
      ...init,
    });
  cleanups.push(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await unlink(file).catch(() => {});
    await rmdir(dir);
  });
  return {
    fetchOp,
    account,
    store,
    verified,
    grant,
    file,
    token,
    work,
    courses,
    reports,
    readCourseReports,
  };
}

describe("owner-bound read API over actual HTTP with fixture data", () => {
  it("matches an independently dated Moodle overview by owner and course ID only", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agata-overview-"));
    const view = join(dir, "report-view.json"), overview = join(dir, "grade-overview.json");
    try {
      await writeFile(view, JSON.stringify({ owner, chat:"10", syncedAt:null, coverage:"partial", courses:[
        {moodleCourseId:"6",title:"A",status:"unconfirmed",final:null,total:0,registers:{regterm:{value:68}}},
        {moodleCourseId:"7",title:"A",status:"reported",final:"A",total:94},
      ]}));
      const stamp = new Date().toISOString();
      const data = {version:1, source:"moodle_grade_overview", owner, observedAt:stamp, grades:{"6":72,"7":0}};
      await writeFile(overview,JSON.stringify(data));
      const read = async () => projectCourseReportList(await ownerCourseReports(owner,10,view)).items;
      expect(await read()).toMatchObject([{total:0,overview_grade:72,overview_synced_at:stamp},{total:94,overview_grade:0}]);
      for (const invalid of [{...data, owner:"other"}, {...data, observedAt:"2000-01-01T00:00:00Z"},
                             {...data, source:"course_report"}]) {
        await writeFile(overview,JSON.stringify(invalid));
        expect((await read())[0]).not.toHaveProperty("overview_grade");
      }
    } finally {
      await unlink(overview).catch(() => {});
      await unlink(view).catch(() => {});
      await rmdir(dir);
    }
  });
  it("inherits only omitted subject metadata and keeps the freshness of different snapshots", () => {
    const now = Date.parse("2026-11-25T03:00:00Z");
    const base = { title: "Methods", status: "reported", final: 0, total: "A" };
    const list = {
      syncedAt: "2026-11-25T01:00:00Z",
      coverage: "complete",
      courses: [
        base,
        { ...base, syncedAt: null, coverage: null },
        { ...base, syncedAt: "2026-11-24T03:00:00Z", coverage: "partial" },
        { ...base, syncedAt: "2027-01-01T03:00:00Z" },
      ],
    };
    const { items, status } = projectCourseReportList(list, now);
    expect(status).toBe("partial");
    expect(items.map((i) => i.freshness)).toEqual([
      "current",
      "unknown",
      "stale",
      "unknown",
    ]);
    expect(items.map((i) => i.coverage)).toEqual([
      "complete",
      "unknown",
      "partial",
      "complete",
    ]);
    expect(items[0].synced_at).toBe(list.syncedAt);
    expect(items[1].synced_at).toBeNull();
    expect(items[0].total).toBe("A");
    expect(() =>
      projectCourseReportList(
        { ...list, courses: [{ ...base, status: "unrecognized" }] },
        now,
      ),
    ).toThrow();
  });
  it("only accepts its own grant and current profile, and immediately honors scope/expiry/revocation", async () => {
    const f = await fixture();
    expect(
      (
        await f.fetchOp("grades", {
          headers: {
            "x-telegram-init-data": "anything",
            cookie: "session=anything",
          },
        })
      ).status,
    ).toBe(401);
    expect((await f.fetchOp("schedule?user_id=someone")).status).toBe(400);
    expect((await f.fetchOp("schedule?date=2026-02-31")).status).toBe(400);
    expect((await f.fetchOp("grades", { method: "POST" })).status).toBe(405);
    expect((await f.fetchOp("write")).status).toBe(404);
    await writeFile(
      f.file,
      JSON.stringify({ ...f.grant, scopes: ["schedule"] }),
    );
    expect((await f.fetchOp("grades")).status).toBe(403);
    f.account.status = "blocked";
    expect((await f.fetchOp("schedule")).status).toBe(403);
    f.account.status = "active";
    await writeFile(
      f.file,
      JSON.stringify({ ...f.grant, expiresAt: "2000-01-01" }),
    );
    expect((await f.fetchOp("schedule")).status).toBe(401);
    expect(f.store.academicConcierge.overview).not.toHaveBeenCalled();
    await writeFile(f.file, JSON.stringify(f.grant));
    expect((await f.fetchOp("schedule")).status).toBe(200);
    await unlink(f.file);
    expect((await f.fetchOp("schedule")).status).toBe(401);
    expect(f.store.academicConcierge.overview).toHaveBeenCalledTimes(1);
  });
  it("covers every projection, filters internal IDs and uses the grant's owner", async () => {
    const f = await fixture();
    for (const op of operations) {
      const resp = await f.fetchOp(op);
      expect(resp.status).toBe(200);
      expect(resp.headers.get("cache-control")).toBe("no-store");
      const { data } = await resp.json();
      expect(data.operation).toBe(op);
      expect(data.version).toBe(1);
      expect(JSON.stringify(data)).not.toMatch(/sensitive-|11111111-1111/);
      if (op === "workouts") expect(data.status).toBe("empty");
      if (op === "schedule") {
        expect(data.data.items[0].title).toBe("French");
        expect(data.status).toBe("success");
      }
      if (op === "grades") expect(data.data.items[0].score).toBe(0);
      if (op === "tasks") expect(data.data.items.map((r: {title: string}) => r.title)).toEqual(["pending task"]);
      if (op === "finance") expect(data.data.items.map((r: {value: number}) => r.value)).toEqual([4, 300]);
    }
    for (const call of [
      f.store.resolveUserById,
      f.store.getTmaStudySummary,
      f.store.getLmsWork,
      f.store.getPlanningSnapshot,
      f.store.academicConcierge.overview,
      f.readCourseReports,
    ])
      for (const args of call.mock.calls) expect(args[0]).toBe(owner);
  });
  it("requires a separate write grant and limits creation to the owner's typed task", async () => {
    const f = await fixture();
    const create = (body: unknown) => f.fetchOp("task_create", {
      method: "POST", headers: {"authorization": "Bearer "+f.token, "content-type": "application/json"},
      body: JSON.stringify(body),
    });
    const payload = {title: "Synthetic task", requestId: "agata:tg-123"};
    expect((await create(payload)).status).toBe(403);
    await writeFile(f.file, JSON.stringify({...f.grant, scopes:["task_create"]}));
    expect((await f.fetchOp("task_create")).status).toBe(405);
    expect((await create({...payload, userId:"other"})).status).toBe(400);
    expect((await create(payload)).status).toBe(200);
    expect(f.store.dailyLife.manageTask).toHaveBeenCalledWith(owner, null, "agata:tg-123",
      {title:"Synthetic task",notes:"",dueAt:null},null);
    expect((await f.fetchOp("tasks")).status).toBe(403);
  });
  it("requires distinct completion and date grants, restricts the owner and conditionally updates the selected task", async () => {
    const f = await fixture();
    const write = (op: string, body: unknown) => f.fetchOp(op, {
      method: "POST", headers: {authorization: "Bearer " + f.token, "content-type": "application/json"},
      body: JSON.stringify(body),
    });
    const data = (await (await f.fetchOp("tasks")).json()).data.data;
    const task = data.items[0];
    expect(data.timezone).toBe(zone);
    expect(task.ref).toMatch(/^[a-f0-9]{64}$/);
    const target = {ref: task.ref, expectedUpdatedAt: task.updated_at};
    expect((await write("task_complete", target)).status).toBe(403);
    await writeFile(f.file, JSON.stringify({...f.grant, scopes:["task_complete"]}));
    expect((await write("task_reschedule", {...target, date})).status).toBe(403);
    expect((await write("task_complete", {...target, userId: owner})).status).toBe(400);
    expect((await write("task_complete", {...target, ref: "a".repeat(64)})).status).toBe(409);
    expect((await write("task_complete", {...target, expectedUpdatedAt: "2020-01-01T00:00:00Z"})).status).toBe(409);
    expect(f.store.dailyLife.manageTask).not.toHaveBeenCalled();
    expect((await write("task_complete", target)).status).toBe(200);
    expect(f.store.dailyLife.manageTask).toHaveBeenLastCalledWith(owner, "sensitive-task-id", null, {status: "done"}, task.updated_at);
    await writeFile(f.file, JSON.stringify({...f.grant, scopes:["task_reschedule"]}));
    expect((await write("task_reschedule", {...target, date: "2026-02-30"})).status).toBe(400);
    const newDate = today.plus({days: 1}).toISODate()!;
    expect((await write("task_reschedule", {...target, date: newDate})).status).toBe(200);
    const endOfDay = DateTime.fromISO(newDate, {zone}).set({hour:23, minute:59}).toUTC().toISO();
    expect(f.store.dailyLife.manageTask).toHaveBeenLastCalledWith(owner, "sensitive-task-id", null, {dueAt:endOfDay}, task.updated_at);
    f.store.dailyLife.tasks.mockResolvedValue({tasks: [{id: "sensitive-task-id", title: "pending task", status: "done"}], truncated: false});
    await writeFile(f.file, JSON.stringify({...f.grant, scopes:["task_complete"]}));
    const count = f.store.dailyLife.manageTask.mock.calls.length;
    expect((await write("task_complete", target)).status).toBe(200);
    expect(f.store.dailyLife.manageTask).toHaveBeenCalledTimes(count);
  });
  it("keeps the eighth scope independent, enforces the active owner and disallows report selection or writes", async () => {
    const f = await fixture();
    const read = () => f.fetchOp("course_reports");
    await writeFile(
      f.file,
      JSON.stringify({
        ...f.grant,
        scopes: operations.filter((op) => op !== "course_reports"),
      }),
    );
    expect((await read()).status).toBe(403);
    await writeFile(
      f.file,
      JSON.stringify({ ...f.grant, scopes: ["course_reports"] }),
    );
    expect((await f.fetchOp("grades")).status).toBe(403);
    expect((await f.fetchOp("course_reports?user_id=other")).status).toBe(400);
    expect((await f.fetchOp("course_reports?date=" + date)).status).toBe(400);
    expect((await f.fetchOp("course_reports/42")).status).toBe(404);
    expect((await f.fetchOp("course_reports", { method: "POST" })).status).toBe(
      405,
    );
    expect((await f.fetchOp("course_reports", { headers: {} })).status).toBe(
      401,
    );
    f.account.status = "blocked";
    expect((await read()).status).toBe(403);
    f.account.status = "active";
    f.account.userId = "22222222-2222-4222-8222-222222222222";
    expect((await read()).status).toBe(403);
    expect(f.readCourseReports).not.toHaveBeenCalled();
    f.account.userId = owner;
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { data } = await response.json();
    expect(data.data.items).toEqual([
      {
        course: "Numerical methods",
        report_status: "ready",
        final: 0,
        total: 82.25,
        synced_at: today.toISO(),
        freshness: "current",
        coverage: "complete",
      },
    ]);
    expect(f.readCourseReports).toHaveBeenCalledExactlyOnceWith(owner);
    expect(f.store.getLmsWork).not.toHaveBeenCalled();
    expect(f.store.listAcademicRecords).not.toHaveBeenCalled();
    await unlink(f.file);
    expect((await read()).status).toBe(401);
    expect(f.readCourseReports).toHaveBeenCalledTimes(1);
  });
  it("uses report sync/coverage for each subject, bounds the list and sanitizes source failures", async () => {
    const f = await fixture();
    const read = async () =>
      (await (await f.fetchOp("course_reports")).json()).data;
    const row = f.reports.courses[0];
    for (const state of [
      "reported",
      "awaiting_exam",
      "awaiting_grades",
      "unconfirmed",
    ]) {
      row.status = state;
      expect((await read()).data.items[0].report_status).toBe(state);
    }
    row.syncedAt = today.minus({ days: 3 }).toISO();
    row.final = null;
    let data = await read();
    expect(data.status).toBe("stale");
    expect(data.data.items[0]).toMatchObject({
      freshness: "stale",
      final: null,
    });
    row.syncedAt = null;
    expect((await read()).data.items[0].freshness).toBe("unknown");
    row.syncedAt = today.toISO();
    row.coverage = "partial";
    expect((await read()).status).toBe("partial");
    f.reports.courses.push(...Array.from({ length: 83 }, () => ({ ...row })));
    data = await read();
    expect(data.data.truncated).toBe(true);
    expect(data.data.items).toHaveLength(80);
    f.reports.courses.length = 0;
    expect((await read()).status).toBe("empty");
    f.reports.syncedAt = null;
    expect((await read()).status).toBe("unavailable");
    f.readCourseReports.mockRejectedValue(
      new Error("sensitive-internal-diagnostic"),
    );
    const unavailable = await f.fetchOp("course_reports");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({
      error: "data_source_unavailable",
    });
  });
  it("distinguishes verified empty, missing, stale, truncated and failed reads", async () => {
    const f = await fixture();
    f.courses[0].schedules[0].dayOfWeek = "other day";
    const read = async (op: string) =>
      (await (await f.fetchOp(op)).json()).data;
    expect((await read("schedule")).status).toBe("empty");
    f.verified.changed = true;
    expect((await read("schedule")).status).toBe("stale");
    f.courses.pop();
    expect((await read("schedule")).status).toBe("unavailable");
    f.work.truncated = true;
    expect((await read("grades")).status).toBe("partial");
    f.work.stale = true;
    expect((await read("grades")).status).toBe("stale");
    f.store.getLmsWork.mockRejectedValue(new Error("private raw error"));
    const result = await f.fetchOp("grades");
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ error: "data_source_unavailable" });
  });
});
