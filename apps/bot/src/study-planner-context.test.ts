import { describe, expect, it, vi } from "vitest";
import {
  emptyStudyPlannerState,
  studyWorkFingerprint,
  type StudyPlannerState,
  type AcademicOverview,
} from "@lifeos/core";
import type {
  LifeOSStore,
  TelegramUserRecord,
  PlanningSnapshot,
} from "@lifeos/db";
import {
  applyStudyPlannerMutation,
  loadStudyPlannerWorkspace,
} from "./study-planner-context.js";
const user = {
  userId: "owner",
  status: "active",
  timezone: "Asia/Qyzylorda",
} as TelegramUserRecord;
const now = new Date("2026-11-30T03:00:00Z");
function fixture() {
  const state = { ...emptyStudyPlannerState(), revision: 1 };
  const snapshot: PlanningSnapshot = {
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
  };
  const academic = {
    events: [],
    classes: [],
    assignments: [],
    timezone: user.timezone,
    truncated: false,
    lms: { stale: false },
    scheduleVerification: {
      current: true,
      changed: false,
      verifiedAt: now.toISOString(),
      validFrom: "2026-11-30",
      validThrough: "2026-12-30",
    },
  } as unknown as AcademicOverview;
  const courses: Array<{
    id: string;
    title: string;
    startsOn: string;
    endsOn: string;
    schedules: Array<{
      id: string;
      dayOfWeek: string;
      startTime: string;
      endTime: string;
    }>;
  }> = [];
  const assignmentItems: Array<{
    id: string;
    title: string;
    dueAt: string | null;
    courseTitle: string | null;
    sourceRef: string | null;
    submitted: boolean;
    uncertain: boolean;
    relatedGradeExternalId?: string | null;
  }> = [];
  const save = vi.fn(async (_id: string, next: StudyPlannerState) => next);
  const store = {
    studyPlanner: {
      load: vi.fn(async () => structuredClone(state)),
      save,
      assignments: async () => ({ items: assignmentItems, truncated: false }),
    },
    getPlanningSnapshot: async () => snapshot,
    getTmaStudySummary: async () => ({
      courses,
      records: [],
      timezone: user.timezone,
    }),
    academicConcierge: { overview: async () => academic },
  } as unknown as LifeOSStore;
  return { store, state, snapshot, academic, courses, assignmentItems, save };
}
describe("study planner input assembly", () => {
  it("schedules the linked lesson and due review around fixed time without crediting progress", async () => {
    const f = fixture();
    f.state.commitments.push({
      id: "pinned",
      kind: "gym",
      title: "Gym",
      startsAt: now.toISOString(),
      endsAt: "2026-11-30T06:00:00Z",
    });
    f.assignmentItems.push({
      id: "soon",
      title: "Deadline",
      submitted: false,
      uncertain: false,
      courseTitle: null,
      sourceRef: null,
      dueAt: "2026-11-30T08:30:00Z",
    });
    const read = vi.fn(async () => [
      {
        receiver: "a2ef5fb6-b609-47cb-a9d7-66fed920203d",
        payload: {
          revision: 2,
          courseId: "neuro",
          nextLesson: { lessonId: "n1", title: "Neuron", plannedMinutes: 20 },
          dueCards: 3,
        },
      },
    ]);
    f.store.ecosystemPlannerSnapshots = read;
    const first = await loadStudyPlannerWorkspace(f.store, user, now);
    expect(read).toHaveBeenCalledWith(user.userId);
    expect(first.ecosystemPlannerAvailable).toBe(true);
    const work = first.workItems.filter((item) => item.source === "ecosystem");
    expect(
      work.map((item) => [
        item.estimatedMinutes,
        item.completedMinutes,
        item.status,
      ]),
    ).toEqual([
      [20, 0, "open"],
      [6, 0, "open"],
    ]);
    const blocks = first.days.flatMap((day) => day.blocks);
    const recommendations = blocks.filter((b) =>
      b.workItemId.startsWith("task:ecosystem:"),
    );
    expect(recommendations).toHaveLength(2);
    expect(
      recommendations.every(
        (b) => Date.parse(b.startsAt) >= Date.parse("2026-11-30T06:00:00Z"),
      ),
    ).toBe(true);
    expect(
      Date.parse(blocks.find((b) => b.title === "Deadline")!.endsAt),
    ).toBeLessThanOrEqual(Date.parse(recommendations[0].startsAt));
    expect((await loadStudyPlannerWorkspace(f.store, user, now)).days).toEqual(
      first.days,
    );
    const review = work.find((x) => x.id.includes(":review:"))!;
    f.state.progress[review.id] = {
      fingerprint: studyWorkFingerprint(review),
      done: true,
      completedMinutes: 0,
    };
    f.store.ecosystemPlannerSnapshots = async () =>
      (await read()).map((row) => ({
        ...row,
        payload: { ...row.payload, revision: 3, nextLesson: null },
      }));
    const sameReview = await loadStudyPlannerWorkspace(f.store, user, now);
    expect(sameReview.workItems.find((x) => x.id === review.id)?.status).toBe(
      "done",
    );
    expect(
      sameReview.days
        .flatMap((day) => day.blocks)
        .some((b) => b.workItemId === review.id),
    ).toBe(false);
    expect(f.save).not.toHaveBeenCalled();
    f.store.ecosystemPlannerSnapshots = async () => [];
    expect(
      (await loadStudyPlannerWorkspace(f.store, user, now)).workItems.some(
        (x) => x.source === "ecosystem",
      ),
    ).toBe(false);
    f.store.ecosystemPlannerSnapshots = async () => {
      throw new Error("fixture unavailable");
    };
    expect(
      (await loadStudyPlannerWorkspace(f.store, user, now))
        .ecosystemPlannerAvailable,
    ).toBe(false);
  });
  it("does not resurrect submitted work through grade-report assessments or invent register preparation", async () => {
    const f = fixture();
    f.assignmentItems.push({
      id: "submitted",
      title: "Assignment 1",
      courseTitle: "Networks",
      dueAt: "2026-12-02T18:00:00Z",
      sourceRef: null,
      submitted: true,
      uncertain: false,
      relatedGradeExternalId: "academic:moodle:1:2",
    });
    f.snapshot.assessments.push(
      {
        id: "grade",
        study_course_id: "course",
        title: "Assignment 1",
        due_at: null,
        syllabus_due_at: null,
        externalId: "academic:moodle:1:2",
      },
      {
        id: "total",
        study_course_id: "course",
        title: "Register Final",
        due_at: null,
        syllabus_due_at: null,
        isAggregate: true,
      },
    );
    expect(
      (await loadStudyPlannerWorkspace(f.store, user, now)).workItems,
    ).toEqual([]);
  });
  it("normalizes equivalent deadline offsets without merging unidentified courses", async () => {
    const f = fixture();
    f.state.items.push({
      id: "manual",
      title: "Assignment 1",
      kind: "assignment",
      courseTitle: "Networks",
      dueAt: "2026-12-02T23:00:00+05:00",
      source: "manual",
      status: "open",
      estimatedMinutes: 50,
      completedMinutes: 0,
    });
    f.assignmentItems.push(
      {
        id: "same",
        title: "Assignment 1",
        courseTitle: "Networks",
        dueAt: "2026-12-02T18:00:00Z",
        sourceRef: null,
        submitted: false,
        uncertain: false,
      },
      {
        id: "unknown",
        title: "Assignment 1",
        courseTitle: null,
        dueAt: "2026-12-02T18:00:00Z",
        sourceRef: null,
        submitted: false,
        uncertain: false,
      },
    );
    expect(
      (await loadStudyPlannerWorkspace(f.store, user, now)).workItems.map(
        (item) => item.id,
      ),
    ).toEqual(["manual", "lms:unknown"]);
  });
  it("preserves completed syllabus work on repeated import", async () => {
    const f = fixture();
    const item = {
      id: "reading",
      title: "Chapter 1",
      kind: "reading" as const,
      source: "syllabus",
      status: "done" as const,
      dueAt: null,
      estimatedMinutes: 50,
      completedMinutes: 50,
    };
    f.state.items.push(item);
    await applyStudyPlannerMutation(f.store, user, {
      expectedRevision: 1,
      action: "import_items",
      items: [{ ...item, status: "open", completedMinutes: 0 }],
    });
    expect(f.save.mock.calls[0][1].items[0]).toMatchObject({
      status: "done",
      completedMinutes: 50,
    });
  });
  it("reserves classes, gym and future event time and respects confirmed holidays", async () => {
    const f = fixture();
    f.courses.push({
      id: "course",
      title: "Networks",
      startsOn: "2026-11-30",
      endsOn: "2026-12-20",
      schedules: [
        {
          id: "slot",
          dayOfWeek: "monday",
          startTime: "10:00:00",
          endTime: "12:00:00",
        },
      ],
    });
    f.state.commitments.push({
      id: "gym",
      title: "Зал",
      kind: "gym",
      startsAt: "2026-11-30T18:00:00+05:00",
      endsAt: "2026-11-30T20:00:00+05:00",
    });
    f.academic.events.push({
      kind: "calendar_period",
      status: "confirmed",
      startsOn: "2026-11-30",
      endsOn: "2026-12-20",
      periodType: "teaching",
    } as AcademicOverview["events"][number]);
    const plan = await loadStudyPlannerWorkspace(f.store, user, now);
    expect(plan.days[0].commitments.map((c) => c.kind)).toEqual(
      expect.arrayContaining(["class", "gym"]),
    );
    f.academic.events.push({
      kind: "holiday",
      status: "confirmed",
      startsOn: "2026-11-30",
      endsOn: "2026-11-30",
    } as AcademicOverview["events"][number]);
    expect(
      (
        await loadStudyPlannerWorkspace(f.store, user, now)
      ).days[0].commitments.some((c) => c.kind === "class"),
    ).toBe(false);
  });
  it("uses stable LMS ids, excludes submitted work, and makes absent duration provisional", async () => {
    const f = fixture();
    f.assignmentItems.push(
      {
        id: "pending",
        title: "Assignment 1",
        courseTitle: "Networks",
        dueAt: "2026-12-02T18:00:00Z",
        sourceRef: null,
        submitted: false,
        uncertain: false,
      },
      {
        id: "submitted",
        title: "Assignment 2",
        courseTitle: "Networks",
        dueAt: "2026-12-02T18:00:00Z",
        sourceRef: null,
        submitted: true,
        uncertain: false,
      },
    );
    const plan = await loadStudyPlannerWorkspace(f.store, user, now);
    expect(plan.workItems.map((item) => item.id)).toEqual(["lms:pending"]);
    expect(plan.days.flatMap((day) => day.blocks)[0].estimated).toBe(true);
  });
  it("does not assert free time when a calendar source is unavailable or truncated", async () => {
    const f = fixture();
    f.snapshot.truncated = true;
    f.state.items.push({
      id: "read",
      title: "Read",
      kind: "reading",
      source: "manual",
      dueAt: "2026-12-05T18:00:00Z",
      estimatedMinutes: 50,
      completedMinutes: 0,
      status: "open",
    });
    const plan = await loadStudyPlannerWorkspace(f.store, user, now);
    expect(plan.days.flatMap((day) => day.blocks)).toEqual([]);
    expect(plan.status).toBe("partial");
  });
  it("checks course ownership and revision before persistence", async () => {
    const f = fixture();
    await expect(
      applyStudyPlannerMutation(f.store, user, {
        action: "settings",
        expectedRevision: 0,
        settings: f.state.settings,
      }),
    ).rejects.toThrow("conflict");
    await expect(
      applyStudyPlannerMutation(f.store, user, {
        action: "upsert_item",
        expectedRevision: 1,
        item: {
          id: "reading",
          courseId: "other",
          title: "Read",
          kind: "reading",
          source: "manual",
          dueAt: null,
          estimatedMinutes: 50,
          completedMinutes: 0,
          status: "open",
        },
      }),
    ).rejects.toThrow("unavailable");
    expect(f.save).not.toHaveBeenCalled();
  });
  it("recorded preparation completion is independent of LMS submission and revised source resets it", async () => {
    const f = fixture();
    f.assignmentItems.push({
      id: "pending",
      title: "A1",
      dueAt: "2026-12-03T18:00:00Z",
      courseTitle: null,
      sourceRef: null,
      submitted: false,
      uncertain: false,
    });
    const first = await loadStudyPlannerWorkspace(f.store, user, now),
      item = first.workItems[0];
    f.state.progress[item.id] = {
      completedMinutes: 0,
      done: true,
      fingerprint: studyWorkFingerprint(item),
    };
    expect(
      (await loadStudyPlannerWorkspace(f.store, user, now)).workItems[0].status,
    ).toBe("done");
    expect(f.assignmentItems[0].submitted).toBe(false);
    f.assignmentItems[0].dueAt = "2026-12-04T18:00:00Z";
    expect(
      (await loadStudyPlannerWorkspace(f.store, user, now)).workItems[0].status,
    ).toBe("open");
  });
  it("retains a source-task effort override across progress and completion without writing LMS", async () => {
    const f = fixture();
    f.assignmentItems.push({
      id: "pending",
      title: "A1",
      dueAt: "2026-12-03T18:00:00Z",
      courseTitle: null,
      sourceRef: null,
      submitted: false,
      uncertain: false,
    });
    f.save.mockImplementation(async (_id, next) => {
      Object.assign(f.state, structuredClone(next), {
        revision: f.state.revision + 1,
      });
      return f.state;
    });
    await applyStudyPlannerMutation(f.store, user, {
      expectedRevision: 1,
      action: "estimate_item",
      id: "lms:pending",
      estimatedMinutes: 120,
    });
    await applyStudyPlannerMutation(f.store, user, {
      expectedRevision: 2,
      action: "complete_item",
      id: "lms:pending",
      completedMinutes: 45,
    });
    let workspace = await loadStudyPlannerWorkspace(f.store, user, now);
    expect(workspace.workItems[0]).toMatchObject({
      estimatedMinutes: 120,
      completedMinutes: 45,
      status: "open",
    });
    expect(workspace.work[0].remainingMinutes).toBe(75);
    await expect(
      applyStudyPlannerMutation(f.store, user, {
        expectedRevision: 3,
        action: "estimate_item",
        id: "lms:pending",
        estimatedMinutes: 30,
      }),
    ).rejects.toThrow("unavailable");
    await applyStudyPlannerMutation(f.store, user, {
      expectedRevision: 3,
      action: "complete_item",
      id: "lms:pending",
      done: true,
    });
    workspace = await loadStudyPlannerWorkspace(f.store, user, now);
    expect(workspace.workItems[0]).toMatchObject({
      estimatedMinutes: 120,
      completedMinutes: 45,
      status: "done",
    });
    expect(f.assignmentItems[0].submitted).toBe(false);
    f.assignmentItems[0].dueAt = "2026-12-04T18:00:00Z";
    expect(
      (await loadStudyPlannerWorkspace(f.store, user, now)).workItems[0],
    ).toMatchObject({
      estimatedMinutes: null,
      completedMinutes: 0,
      status: "open",
    });
  });
});
