import { describe, expect, it, vi } from "vitest";
import type { CreatorResearchStore } from "@lifeos/db";
import { createCreatorResearchService } from "./creator-research.js";
import { VidiqMcpError } from "./vidiq-mcp.js";

const owner = "00000000-0000-4000-8000-000000000001";
const env = {
  VIDIQ_OWNER_USER_ID: owner,
  VIDIQ_API_KEY: "test-only-fixture",
  VIDIQ_DAILY_CREDIT_LIMIT: "10",
};
const input = { kind: "keywords" as const, query: "Спортивный дневник" };
const times = {
  fetchedAt: "2026-01-01T00:00:00Z",
  expiresAt: "2026-01-01T06:00:00Z",
};
function setup() {
  const store = {
    reserve: vi
      .fn<CreatorResearchStore["reserve"]>()
      .mockResolvedValue({ state: "reserved" }),
    finish: vi.fn<CreatorResearchStore["finish"]>().mockResolvedValue(times),
  };
  const run = vi
    .fn()
    .mockResolvedValue({ items: [{ title: "Fixture" }], creditsUsed: 5 });
  return {
    store,
    run,
    service: createCreatorResearchService({ env, store, run }),
  };
}
describe("owner-scoped vidIQ research", () => {
  it("does no I/O for capabilities and conceals the key and owner settings from other profiles", async () => {
    const { service, run, store } = setup();
    const capabilities = service.capabilities(owner);
    expect(capabilities.vidiq).toEqual({
      state: "configured",
      creditsPerRequest: 5,
      dailyLimit: 10,
    });
    expect(JSON.stringify(capabilities)).not.toContain(env.VIDIQ_API_KEY);
    expect(capabilities.youtube.metrics).toBeNull();
    expect(service.capabilities("other").vidiq).toMatchObject({
      state: "not_configured",
      dailyLimit: 0,
    });
    await expect(service.research("other", input)).rejects.toMatchObject({
      code: "vidiq_not_configured",
    });
    await expect(
      createCreatorResearchService({ env: {}, store, run }).research(
        owner,
        input,
      ),
    ).rejects.toMatchObject({ code: "vidiq_not_configured" });
    expect(store.reserve).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
  it("reserves before provider use and stores only the normalized public items and receipt", async () => {
    const { service, run, store } = setup();
    const result = await service.research(owner, input);
    const [reservedOwner, requestId, hashedKey, limit] =
      store.reserve.mock.calls[0];
    expect([reservedOwner, limit, hashedKey.length]).toEqual([owner, 10, 64]);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      env.VIDIQ_API_KEY,
      input.kind,
      input.query,
    );
    expect(store.finish).toHaveBeenCalledExactlyOnceWith(
      owner,
      requestId,
      5,
      result.items,
    );
    expect(result).toMatchObject({
      ...times,
      ...input,
      source: "vidiq_public",
      cached: false,
      creditsUsed: 5,
    });
  });
  it("reuses the cached timestamp and returns no new charge even at a zero limit", async () => {
    const { run, store } = setup();
    store.reserve.mockResolvedValue({ state: "cached", items: [], ...times });
    for (const limit of ["0", "", "-5", "5credits", "1001", "1e3"]) {
      const service = createCreatorResearchService({
        env: { ...env, VIDIQ_DAILY_CREDIT_LIMIT: limit },
        store,
        run,
      });
      expect(service.capabilities(owner).vidiq.dailyLimit).toBe(0);
      expect(await service.research(owner, input)).toMatchObject({
        cached: true,
        items: [],
        ...times,
        creditsUsed: 0,
      });
    }
    expect(run).not.toHaveBeenCalled();
    expect(store.finish).not.toHaveBeenCalled();
  });
  it("never spends credits when storage, quota, active owner or a lease cannot be confirmed", async () => {
    const { service, run, store } = setup();
    for (const [state, code] of [
      ["limited", "daily_limit"],
      ["busy", "research_in_progress"],
      ["inactive", "profile_inactive"],
    ] as const) {
      store.reserve.mockResolvedValueOnce({ state });
      await expect(service.research(owner, input)).rejects.toMatchObject({
        code,
      });
    }
    store.reserve.mockRejectedValueOnce(
      new Error("private database internals"),
    );
    await expect(service.research(owner, input)).rejects.toThrow(
      "research_storage_unavailable",
    );
    expect(run).not.toHaveBeenCalled();
  });
  it("releases only a proven unspent reservation and never automatically retries ambiguous calls", async () => {
    const { service, run, store } = setup();
    run.mockRejectedValueOnce(new VidiqMcpError("tool_unavailable", false));
    await expect(service.research(owner, input)).rejects.toMatchObject({
      code: "tool_unavailable",
    });
    expect(store.finish.mock.lastCall?.slice(2)).toEqual([0, null]);
    run.mockRejectedValueOnce(new VidiqMcpError("provider_timeout", true));
    await expect(service.research(owner, input)).rejects.toMatchObject({
      code: "provider_timeout",
    });
    expect(store.finish.mock.lastCall?.slice(2)).toEqual([null, null]);
    run.mockRejectedValueOnce(new Error("raw secret from upstream"));
    await expect(service.research(owner, input)).rejects.toThrow(
      "provider_unavailable",
    );
    expect(store.finish.mock.lastCall?.slice(2)).toEqual([null, null]);
    expect(run).toHaveBeenCalledTimes(3);
  });
  it("preserves a missing credit receipt and fails closed when saving the successful result fails", async () => {
    const { service, store, run } = setup();
    run.mockResolvedValue({ items: [], creditsUsed: null });
    expect((await service.research(owner, input)).creditsUsed).toBeNull();
    expect(store.finish.mock.lastCall?.slice(2)).toEqual([null, []]);
    store.finish.mockRejectedValueOnce(
      new Error("database failed after charge"),
    );
    await expect(service.research(owner, input)).rejects.toThrow(
      "research_storage_unavailable",
    );
    expect(run).toHaveBeenCalledTimes(2);
  });
  it("settles an explicitly reported charge even if the research itself failed", async () => {
    const { service, store, run } = setup();
    for (const charged of [0, 5, 7]) {
      run.mockRejectedValueOnce(
        new VidiqMcpError("provider_unavailable", true, charged),
      );
      await expect(service.research(owner, input)).rejects.toMatchObject({
        code: "provider_unavailable",
      });
      expect(store.finish.mock.lastCall?.slice(2)).toEqual([charged, null]);
    }
  });
});
