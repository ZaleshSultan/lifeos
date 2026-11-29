import type { SupabaseClient } from "@supabase/supabase-js";
import {
  emptyStudyPlannerState,
  parseStudyPlannerState,
  type StudyPlannerState,
} from "../../core/src/study-planner-state.js";
import type { Database, Json } from "./types.js";

export class StudyPlannerConflictError extends Error {
  constructor() {
    super("study_planner_conflict");
  }
}
export interface StudyPlannerStore {
  assignments(
    userId: string,
  ): Promise<{
    items: Array<{
      id: string;
      title: string;
      dueAt: string | null;
      courseTitle: string | null;
      sourceRef: string | null;
      submitted: boolean;
      uncertain: boolean;
      relatedGradeExternalId?: string | null;
    }>;
    truncated: boolean;
  }>;
  load(userId: string): Promise<StudyPlannerState>;
  save(
    userId: string,
    state: StudyPlannerState,
    expectedRevision: number,
  ): Promise<StudyPlannerState>;
  issueCredential(
    userId: string,
    tokenHash: string,
    expiresAt: string,
    now: string,
  ): Promise<void>;
  revokeCredential(userId: string, now: string): Promise<void>;
  resolveCredential(tokenHash: string, now: string): Promise<string | null>;
}
export function createStudyPlannerStore(
  client: SupabaseClient<Database>,
): StudyPlannerStore {
  return {
    async assignments(userId) {
      const { data, error } = await client
        .from("source_events")
        .select("id,title,due_at,source_url,raw_json,source_key,status")
        .eq("user_id", userId)
        .in("source_key", ["university_platform", "manual_study"])
        .eq("event_type", "task")
        .in("status", ["active", "completed", "done"])
        .order("due_at", { ascending: true, nullsFirst: false })
        .order("id")
        .limit(501);
      if (error) throw new Error("Study assignments unavailable");
      return {
        truncated: (data?.length ?? 0) > 500,
        items: (data ?? []).slice(0, 500).map((row) => {
          const raw =
            row.raw_json &&
            typeof row.raw_json === "object" &&
            !Array.isArray(row.raw_json)
              ? row.raw_json
              : {};
          const submission = raw.submission_status;
          return {
            id: row.id,
            title: row.title ?? "Учебное задание",
            dueAt: row.due_at,
            courseTitle:
              typeof raw.course_title === "string"
                ? raw.course_title.slice(0, 240)
                : null,
            sourceRef: row.source_url,
            submitted:
              ["submitted", "graded"].includes(String(submission)) ||
              typeof raw.score === "number" ||
              ["completed", "done"].includes(row.status),
            relatedGradeExternalId:
              typeof raw.related_grade_external_id === "string"
                ? raw.related_grade_external_id
                : null,
            uncertain:
              row.source_key !== "manual_study" &&
              !["not_submitted", "overdue", "submitted", "graded"].includes(
                String(submission),
              ),
          };
        }),
      };
    },
    async load(userId) {
      const { data, error } = await client
        .from("study_planner_states")
        .select("revision,state")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new Error("Study planner storage unavailable");
      if (!data) return emptyStudyPlannerState();
      try {
        return parseStudyPlannerState(data.state, data.revision);
      } catch {
        throw new Error("Invalid saved study planner state");
      }
    },
    async save(userId, state, expectedRevision) {
      const { revision: _, ...document } = parseStudyPlannerState(
        {
          settings: state.settings,
          items: state.items,
          commitments: state.commitments,
          progress: state.progress,
        },
        expectedRevision + 1,
      );
      const payload = {
        user_id: userId,
        state: document as unknown as Json,
        revision: expectedRevision + 1,
        updated_at: new Date().toISOString(),
      };
      const result =
        expectedRevision === 0
          ? await client
              .from("study_planner_states")
              .insert(payload)
              .select("state,revision")
              .single()
          : await client
              .from("study_planner_states")
              .update({
                state: payload.state,
                revision: payload.revision,
                updated_at: payload.updated_at,
              })
              .eq("user_id", userId)
              .eq("revision", expectedRevision)
              .select("state,revision")
              .maybeSingle();
      if (result.error?.code === "23505" || (!result.error && !result.data))
        throw new StudyPlannerConflictError();
      if (result.error || !result.data)
        throw new Error("Study planner save unavailable");
      return parseStudyPlannerState(result.data.state, result.data.revision);
    },
    async issueCredential(userId, tokenHash, expiresAt, now) {
      const { error } = await client
        .from("study_planner_credentials")
        .upsert(
          {
            user_id: userId,
            token_hash: tokenHash,
            scope: "study_plan:read",
            expires_at: expiresAt,
            revoked_at: null,
            created_at: now,
          },
          { onConflict: "user_id" },
        );
      if (error) throw new Error("Study planner connection unavailable");
    },
    async revokeCredential(userId, now) {
      const { error } = await client
        .from("study_planner_credentials")
        .update({ revoked_at: now })
        .eq("user_id", userId);
      if (error) throw new Error("Study planner connection unavailable");
    },
    async resolveCredential(tokenHash, now) {
      const { data, error } = await client
        .from("study_planner_credentials")
        .select("user_id")
        .eq("token_hash", tokenHash)
        .eq("scope", "study_plan:read")
        .is("revoked_at", null)
        .gt("expires_at", now)
        .maybeSingle();
      if (error) throw new Error("Study planner connection unavailable");
      return data?.user_id ?? null;
    },
  };
}
