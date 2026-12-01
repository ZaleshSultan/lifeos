import { createHash, randomUUID } from "node:crypto";
import { optionalEnv, type EnvSource } from "@lifeos/core";
import type { CreatorResearchStore } from "@lifeos/db";
import {
  CREATOR_RESEARCH_CREDITS,
  creatorCapabilities,
  type CreatorResearchInput,
  type CreatorResearchResult,
} from "../../../packages/core/src/creator.js";
import { runVidiqResearch, VidiqMcpError } from "./vidiq-mcp.js";

const statusByCode = {
  vidiq_not_configured: 503,
  daily_limit: 429,
  research_in_progress: 409,
  research_storage_unavailable: 503,
  profile_inactive: 403,
  provider_auth: 502,
  provider_quota: 429,
  provider_rate_limit: 429,
  provider_timeout: 504,
  provider_unavailable: 502,
  provider_format: 502,
  tool_unavailable: 503,
} as const;
export class CreatorResearchError extends Error {
  constructor(readonly code: keyof typeof statusByCode) {
    super(code);
  }
  get status() {
    return statusByCode[this.code];
  }
}
export type CreatorResearchService = ReturnType<
  typeof createCreatorResearchService
>;

export function createCreatorResearchService({
  env = process.env,
  store,
  run = runVidiqResearch,
}: {
  env?: EnvSource;
  store?: CreatorResearchStore;
  run?: typeof runVidiqResearch;
} = {}) {
  const key = optionalEnv(env, "VIDIQ_API_KEY");
  const owner = optionalEnv(env, "VIDIQ_OWNER_USER_ID")?.toLowerCase();
  const limit = optionalEnv(env, "VIDIQ_DAILY_CREDIT_LIMIT") ?? "0";
  // Malformed configuration fails closed for this optional integration only.
  const dailyLimit =
    /^(0|[1-9][0-9]{0,3})$/.test(limit) && Number(limit) <= 1000
      ? Number(limit)
      : 0;
  const configured = (userId: string) =>
    Boolean(
      key &&
      !/[\r\n]/.test(key) &&
      key.length <= 4096 &&
      owner &&
      /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner) &&
      userId.toLowerCase() === owner,
    );
  const storageFailure = () => {
    throw new CreatorResearchError("research_storage_unavailable");
  };
  return {
    capabilities(userId: string) {
      return configured(userId)
        ? creatorCapabilities({
            state: "configured",
            creditsPerRequest: CREATOR_RESEARCH_CREDITS,
            dailyLimit,
          })
        : creatorCapabilities();
    },
    async research(
      userId: string,
      input: CreatorResearchInput,
    ): Promise<CreatorResearchResult> {
      if (!key || !configured(userId))
        throw new CreatorResearchError("vidiq_not_configured");
      if (!store)
        throw new CreatorResearchError("research_storage_unavailable");
      const requestId = randomUUID();
      const cacheKey = createHash("sha256")
        .update(
          JSON.stringify([
            "vidiq-public-v1",
            input.kind,
            input.query.toLowerCase(),
          ]),
        )
        .digest("hex");
      const reservation = await store
        .reserve(userId, requestId, cacheKey, dailyLimit)
        .catch(storageFailure);
      const base = { ...input, source: "vidiq_public" as const };
      switch (reservation.state) {
        case "cached":
          return {
            ...base,
            cached: true,
            items: reservation.items,
            creditsUsed: 0,
            fetchedAt: reservation.fetchedAt,
            expiresAt: reservation.expiresAt,
          };
        case "limited":
          throw new CreatorResearchError("daily_limit");
        case "busy":
          throw new CreatorResearchError("research_in_progress");
        case "inactive":
          throw new CreatorResearchError("profile_inactive");
      }
      let output: Awaited<ReturnType<typeof run>>;
      try {
        output = await run(key, input.kind, input.query);
      } catch (error) {
        const known = error instanceof VidiqMcpError;
        // A failed/ambiguous paid request can still be billed. Never replay it automatically.
        const credits = known
          ? (error.creditsUsed ?? (error.mayHaveSpent ? null : 0))
          : null;
        await store
          .finish(userId, requestId, credits, null)
          .catch(storageFailure);
        throw new CreatorResearchError(
          known ? error.code : "provider_unavailable",
        );
      }
      const times = await store
        .finish(userId, requestId, output.creditsUsed, output.items)
        .catch(storageFailure);
      return { ...base, ...times, cached: false, ...output };
    },
  };
}
