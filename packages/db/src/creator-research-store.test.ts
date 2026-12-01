import { describe, expect, it, vi } from "vitest";
import { createCreatorResearchStore } from "./creator-research-store.js";

const owner = "00000000-0000-4000-8000-000000000001";
const request = "00000000-0000-4000-8000-000000000002";
const key = "a".repeat(64);
const times = {
  fetchedAt: "2026-01-01T00:00:00Z",
  expiresAt: "2026-01-01T06:00:00Z",
};
function setup(data: unknown, error: unknown = null) {
  const abortSignal = vi.fn().mockResolvedValue({ data, error });
  const rpc = vi.fn().mockReturnValue({ abortSignal });
  return {
    store: createCreatorResearchStore({ rpc } as never),
    rpc,
    abortSignal,
  };
}
describe("creator research RPC binding", () => {
  it("passes the authenticated owner and reads the original cache timestamps", async () => {
    const cached = { state: "cached", ...times, items: [{ title: "Fixture" }] };
    const { store, rpc, abortSignal } = setup(cached);
    expect(await store.reserve(owner, request, key, 5)).toEqual(cached);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("reserve_creator_research", {
      p_user_id: owner,
      p_request_id: request,
      p_cache_key: key,
      p_daily_limit: 5,
    });
    expect(abortSignal).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
    );
  });
  it("keeps an unknown charge and an empty successful result distinct from a failed research attempt", async () => {
    const { store, rpc } = setup(times);
    for (const items of [[], null]) {
      expect(await store.finish(owner, request, null, items)).toEqual(times);
      expect(rpc.mock.lastCall).toEqual([
        "finish_creator_research",
        {
          p_user_id: owner,
          p_request_id: request,
          p_credits: null,
          p_items: items,
        },
      ]);
    }
  });
  it("rejects unexpected reservation states, malformed timestamps and provider diagnostics", async () => {
    for (const row of [
      null,
      { state: "typo" },
      {
        state: "cached",
        items: [],
        fetchedAt: "invalid",
        expiresAt: times.expiresAt,
      },
    ]) {
      const { store } = setup(row);
      await expect(store.reserve(owner, request, key, 5)).rejects.toThrow();
    }
    const { store } = setup(null, "private server diagnostics");
    await expect(store.reserve(owner, request, key, 5)).rejects.toThrow(
      "Research storage unavailable",
    );
  });
});
