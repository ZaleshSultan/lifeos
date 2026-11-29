import { describe, expect, it } from "vitest";
import {
  emptyStudyPlannerState,
  parseStudyPlannerItem,
  parseStudyPlannerMutation,
  parseStudyPlannerState,
  studyWorkFingerprint,
} from "./study-planner-state.js";

const reading = {
  id: "reading-1",
  title: "Глава 2, страницы 10–15",
  kind: "reading",
  courseId: null,
  dueAt: null,
  classStartsAt: "2026-12-01T11:00:00+05:00",
  estimatedMinutes: 50,
  completedMinutes: 0,
  status: "open",
  source: "syllabus",
  sourceRef: "Syllabus.pdf, стр. 4",
};
describe("study planner saved input", () => {
  it("keeps class-linked readings and their original source without fabricating a deadline", () => {
    const item = parseStudyPlannerItem(reading);
    expect(item.dueAt).toBeNull();
    expect(item.classStartsAt).toBe("2026-12-01T06:00:00.000Z");
    expect(item.sourceRef).toBe("Syllabus.pdf, стр. 4");
  });
  it("rejects unzoned dates, spoofed source IDs, extra authority and invalid effort", () => {
    for (const patch of [
      { dueAt: "2026-12-01T11:00" },
      { id: "lms:another-owner" },
      { source: "lms" },
      { completedMinutes: 60 },
      { userId: "other" },
    ])
      expect(() => parseStudyPlannerItem({ ...reading, ...patch })).toThrow();
    expect(() =>
      parseStudyPlannerMutation({
        expectedRevision: 1,
        action: "complete_item",
        id: "lms:abc",
        userId: "other",
        done: true,
      }),
    ).toThrow();
  });
  it("requires an exact revision and rejects duplicate import identifiers", () => {
    expect(() =>
      parseStudyPlannerMutation({ action: "import_items", items: [reading] }),
    ).toThrow();
    expect(() =>
      parseStudyPlannerMutation({
        expectedRevision: 0,
        action: "import_items",
        items: [reading, reading],
      }),
    ).toThrow();
    expect(
      parseStudyPlannerMutation({
        expectedRevision: 2,
        action: "complete_item",
        id: "lms:abc",
        done: true,
      }),
    ).toEqual({
      expectedRevision: 2,
      action: "complete_item",
      id: "lms:abc",
      done: true,
    });
  });
  it("rejects corrupted stored state and does not silently erase it", () => {
    const { revision: _, ...state } = emptyStudyPlannerState();
    expect(parseStudyPlannerState(state, 1).revision).toBe(1);
    expect(() =>
      parseStudyPlannerState({ ...state, items: [reading, reading] }, 1),
    ).toThrow();
    expect(() =>
      parseStudyPlannerState(
        {
          ...state,
          progress: {
            entry: { completedMinutes: -1, done: true, fingerprint: "x" },
          },
        },
        1,
      ),
    ).toThrow();
  });
  it("validates effort overrides without treating an estimate as source identity", () => {
    const mutation = {
      expectedRevision: 1,
      action: "estimate_item",
      id: "lms:abc",
    };
    for (const estimatedMinutes of [0, -1, 10081, "60", undefined])
      expect(() =>
        parseStudyPlannerMutation({ ...mutation, estimatedMinutes }),
      ).toThrow();
    for (const estimatedMinutes of [null, 120])
      expect(
        parseStudyPlannerMutation({ ...mutation, estimatedMinutes }),
      ).toEqual({ ...mutation, estimatedMinutes });
    const item = parseStudyPlannerItem(reading);
    expect(studyWorkFingerprint(item)).toBe(
      studyWorkFingerprint({ ...item, estimatedMinutes: 120 }),
    );
    const { revision: _, ...state } = emptyStudyPlannerState();
    state.progress[item.id] = {
      completedMinutes: 30,
      done: false,
      estimatedMinutes: 120,
      fingerprint: studyWorkFingerprint(item),
    };
    expect(
      parseStudyPlannerState(state, 1).progress[item.id].estimatedMinutes,
    ).toBe(120);
  });
});
