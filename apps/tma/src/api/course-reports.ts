import { useQuery } from "@tanstack/react-query";
import { useContext } from "react";
import { DraftOwnerContext } from "../lib/session-draft";
import { ApiError, request } from "./client";

export type ReportStatus =
  | "reported"
  | "ready"
  | "awaiting_exam"
  | "awaiting_grades"
  | "unconfirmed";
export type ReportSummary = Partial<ReportSource> & {
  moodleCourseId: string;
  title: string;
  status: ReportStatus;
  examEndsAt: string | null;
  final: number | null;
  total: number | null;
};
export type GradePoint = {
  value: number | string | null;
  max?: number | null;
  unit?: string | null;
};
export type GradeRecord = GradePoint & {
  graded_at?: string | null;
  first_seen_at?: string | null;
  changed_at?: string | null;
  tracked_at?: string | null;
  history?: {
    kind: "graded" | "observed";
    at: string;
    before?: GradePoint | null;
    after?: GradePoint | null;
  }[];
  history_truncated?: boolean;
};
export type Register = "regmid" | "regend" | "regterm" | "final" | "total";
export type CourseReport = ReportSummary & {
  works: (GradeRecord & { key: string; title: string })[];
  registers: Partial<Record<Register, GradeRecord | null>>;
};
export type ReportSource = {
  syncedAt: string | null;
  coverage: "partial" | "complete" | "unknown";
};

export function useCourseReports<Id extends string | null>(courseId: Id) {
  const owner = useContext(DraftOwnerContext);
  type Result = ReportSource &
    (Id extends string
      ? { course: CourseReport }
      : { courses: ReportSummary[] });
  const base = "/api/tma/study/course-reports";
  return useQuery({
    queryKey: ["course-reports", owner, courseId],
    enabled: owner !== null,
    queryFn: ({ signal }) =>
      request<Result>(
        courseId ? base + "/" + encodeURIComponent(courseId) : base,
        { signal },
      ),
    retry: (tries, error) =>
      !(error instanceof ApiError && [401, 403, 404].includes(error.status)) &&
      tries < 1,
  });
}
