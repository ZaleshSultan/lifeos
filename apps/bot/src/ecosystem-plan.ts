import { createHash } from "node:crypto";
import type { StudyPlannerWorkItem } from "@lifeos/core";

export const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const identifier = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 120;
interface Snapshot {
  revision: number;
  courseId: string;
  nextLesson: {
    lessonId: string;
    title: string;
    plannedMinutes: number;
  } | null;
  dueCards: number;
}
export function validPlanSnapshot(input: unknown): input is Snapshot {
  if (
    !record(input) ||
    Object.keys(input).sort().join() !==
      "courseId,dueCards,nextLesson,revision" ||
    !identifier(input.courseId) ||
    !Number.isSafeInteger(input.revision) ||
    Number(input.revision) < 1 ||
    !Number.isInteger(input.dueCards) ||
    Number(input.dueCards) < 0 ||
    Number(input.dueCards) > 1000000
  )
    return false;
  const lesson = input.nextLesson;
  return (
    lesson === null ||
    (record(lesson) &&
      Object.keys(lesson).sort().join() === "lessonId,plannedMinutes,title" &&
      identifier(lesson.lessonId) &&
      typeof lesson.title === "string" &&
      !!lesson.title.trim() &&
      lesson.title.length <= 300 &&
      Number.isInteger(lesson.plannedMinutes) &&
      Number(lesson.plannedMinutes) > 0 &&
      Number(lesson.plannedMinutes) <= 1440)
  );
}

export function ecosystemWorkItems(rows: unknown): StudyPlannerWorkItem[] {
  if (!Array.isArray(rows))
    throw new Error("Invalid Ecosystem plan projection");
  const items: StudyPlannerWorkItem[] = [];
  for (const row of rows) {
    if (
      !record(row) ||
      typeof row.receiver !== "string" ||
      !uuidPattern.test(row.receiver) ||
      !validPlanSnapshot(row.payload)
    )
      throw new Error("Invalid Ecosystem plan projection");
    const { nextLesson, dueCards, courseId } = row.payload;
    const base = {
      source: "ecosystem",
      status: "open",
      kind: "task",
      dueAt: null,
      completedMinutes: 0,
      courseTitle: "Ecosystem",
    } as const;
    const cycle = row.reviewCycle ?? 0;
    if (typeof cycle !== "number" || !Number.isSafeInteger(cycle) || cycle < 0)
      throw new Error("Invalid Ecosystem review cycle");
    const prefix = "task:ecosystem:" + row.receiver + ":";
    if (nextLesson) {
      const lessonKey = createHash("sha256")
        .update(JSON.stringify([courseId, nextLesson.lessonId]))
        .digest("hex");
      items.push({
        ...base,
        id: prefix + "lesson:" + lessonKey,
        title: nextLesson.title,
        estimatedMinutes: nextLesson.plannedMinutes,
      });
    }
    if (dueCards > 0)
      items.push({
        ...base,
        id: prefix + "review:" + cycle,
        title: "Повторение карточек (" + dueCards + ")",
        estimatedMinutes: Math.min(30, Math.max(5, 2 * dueCards)),
      });
  }
  return items;
}
