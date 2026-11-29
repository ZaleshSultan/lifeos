import { useContext } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  StudyPlan,
  StudyPlannerCommitment,
  StudyPlannerSettings,
  StudyPlannerWorkItem,
} from "../../../../packages/core/src/study-planner.js";
import { DraftOwnerContext } from "../lib/session-draft";
import { request } from "./client";

export interface StudyPlannerWorkspace {
  version: 1;
  generatedAt: string;
  timezone: string;
  date: string;
  status: "ready" | "partial";
  warnings: string[];
  briefing: string;
  days: StudyPlan["days"];
  workItems: StudyPlannerWorkItem[];
  state: {
    revision: number;
    settings: StudyPlannerSettings;
    items: StudyPlannerWorkItem[];
    commitments: StudyPlannerCommitment[];
  };
  courses: Array<{ id: string; title: string }>;
  notifications: {
    enabled: boolean;
    morningTime: string;
    quietStart: string;
    quietEnd: string;
  };
}

export type StudyPlannerAction =
  | { action: "settings"; settings: StudyPlannerSettings }
  | { action: "upsert_item"; item: StudyPlannerWorkItem }
  | { action: "import_items"; items: StudyPlannerWorkItem[] }
  | { action: "upsert_commitment"; commitment: StudyPlannerCommitment }
  | { action: "remove_commitment"; id: string }
  | {
      action: "estimate_item";
      id: string;
      estimatedMinutes: number | null;
    }
  | {
      action: "complete_item";
      id: string;
      completedMinutes?: number;
      done?: boolean;
    };

export const studyPlannerQueryKey = ["study-planner"] as const;

export function useStudyPlanner(initialData?: StudyPlannerWorkspace) {
  const owner = useContext(DraftOwnerContext);
  return useQuery({
    queryKey: [...studyPlannerQueryKey, owner],
    queryFn: ({ signal }) =>
      request<StudyPlannerWorkspace>("/api/tma/study/planner", { signal }),
    initialData,
    staleTime: 30_000,
    refetchOnMount: "always",
  });
}

export function useSaveStudyPlanner() {
  const owner = useContext(DraftOwnerContext);
  const cache = useQueryClient();
  const key = [...studyPlannerQueryKey, owner];
  return useMutation({
    mutationFn: (input: StudyPlannerAction & { expectedRevision: number }) =>
      request<StudyPlannerWorkspace>("/api/tma/study/planner", {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    retry: false,
    onMutate: () => cache.cancelQueries({ queryKey: key }),
    async onSuccess(workspace) {
      // An older in-flight read must not replace the just-saved revision.
      await cache.cancelQueries({ queryKey: key });
      cache.setQueryData(key, workspace);
      await cache.invalidateQueries({ queryKey: ["daily-life", owner] });
    },
  });
}
