import type { SupabaseClient } from "@supabase/supabase-js";
import type { CreatorResearchItem } from "../../core/src/creator.js";
import type { Database, Json } from "./types.js";

interface CacheTimestamps {
  fetchedAt: string;
  expiresAt: string;
}
type Reservation =
  | { state: "reserved" | "limited" | "busy" | "inactive" }
  | ({ state: "cached"; items: CreatorResearchItem[] } & CacheTimestamps);

export interface CreatorResearchStore {
  reserve(
    userId: string,
    requestId: string,
    cacheKey: string,
    dailyLimit: number,
  ): Promise<Reservation>;
  finish(
    userId: string,
    requestId: string,
    credits: number | null,
    items: CreatorResearchItem[] | null,
  ): Promise<CacheTimestamps>;
}

// New service-role RPCs are isolated from the generated schema, as in ai-budget-store.
interface ResearchRpc {
  rpc(
    name: string,
    args: Record<string, Json>,
  ): {
    abortSignal(
      signal: AbortSignal,
    ): PromiseLike<{ data: unknown; error: unknown }>;
  };
}
function timestamps(data: Record<string, unknown>): CacheTimestamps {
  if (
    typeof data.fetchedAt !== "string" ||
    !Number.isFinite(Date.parse(data.fetchedAt)) ||
    typeof data.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(data.expiresAt))
  ) {
    throw new Error("Invalid research cache timestamp");
  }
  return { fetchedAt: data.fetchedAt, expiresAt: data.expiresAt };
}
export function createCreatorResearchStore(
  client: SupabaseClient<Database>,
): CreatorResearchStore {
  const rpc = client as unknown as ResearchRpc;
  async function invoke(name: string, args: Record<string, Json>) {
    const { data, error } = await rpc
      .rpc(name, args)
      .abortSignal(AbortSignal.timeout(3_000));
    if (error || !data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Research storage unavailable");
    }
    return data as Record<string, unknown>;
  }
  return {
    async reserve(userId, requestId, cacheKey, dailyLimit) {
      const data = await invoke("reserve_creator_research", {
        p_user_id: userId,
        p_request_id: requestId,
        p_cache_key: cacheKey,
        p_daily_limit: dailyLimit,
      });
      switch (data.state) {
        case "limited":
        case "busy":
        case "reserved":
        case "inactive":
          return { state: data.state };
        case "cached":
          if (Array.isArray(data.items)) {
            return {
              state: "cached",
              ...timestamps(data),
              items: data.items as CreatorResearchItem[],
            };
          }
      }
      throw new Error("Invalid research reservation");
    },
    async finish(userId, requestId, credits, items) {
      const data = await invoke("finish_creator_research", {
        p_user_id: userId,
        p_request_id: requestId,
        p_credits: credits,
        p_items: items as unknown as Json,
      });
      return timestamps(data);
    },
  };
}
