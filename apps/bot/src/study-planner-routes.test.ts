import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  emptyStudyPlannerState,
  DEFAULT_DAILY_LIFE_PREFERENCES,
} from "@lifeos/core";
import type { LifeOSStore } from "@lifeos/db";
import { StudyPlannerConflictError } from "@lifeos/db";
import { createBotServer } from "./server.js";
const servers: ReturnType<typeof createBotServer>[] = [];
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});
function headers() {
  const p = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: 30, first_name: "Test" }),
  });
  const content = [...p]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData")
    .update("planner-test")
    .digest();
  p.set("hash", createHmac("sha256", secret).update(content).digest("hex"));
  return {
    "x-telegram-init-data": p.toString(),
    "content-type": "application/json",
  };
}
async function fixture() {
  let state = emptyStudyPlannerState();
  let credential: { owner: string; hash: string; expiresAt: string } | null =
    null;
  const user = {
    userId: "owner",
    telegramUserId: 30,
    status: "active",
    role: "user",
    timezone: "Asia/Qyzylorda",
  };
  const load = vi.fn(async (owner: string) => {
    expect(owner).toBe("owner");
    return structuredClone(state);
  });
  const store = {
    resolveTelegramUser: async () => user,
    resolveUserById: async (id: string) => (id === "owner" ? user : null),
    studyPlanner: {
      load,
      assignments: async () => ({ items: [], truncated: false }),
      save: async (owner: string, next: typeof state, revision: number) => {
        expect(owner).toBe("owner");
        if (revision !== state.revision) throw new StudyPlannerConflictError();
        state = { ...next, revision: revision + 1 };
        return state;
      },
      issueCredential: async (
        owner: string,
        hash: string,
        expiresAt: string,
      ) => {
        credential = { owner, hash, expiresAt };
      },
      resolveCredential: async (hash: string, now: string) =>
        credential?.hash === hash && credential.expiresAt > now
          ? credential.owner
          : null,
      revokeCredential: async (owner: string) => {
        if (credential?.owner === owner) credential = null;
      },
    },
    getTmaStudySummary: async () => ({
      courses: [],
      records: [],
      timezone: user.timezone,
    }),
    getPlanningSnapshot: async () => ({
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
    }),
    academicConcierge: {
      overview: async () => ({
        events: [],
        classes: [],
        assignments: [],
        timezone: user.timezone,
        lms: { stale: false },
        scheduleVerification: { current: false },
        truncated: false,
      }),
    },
    dailyLife: { preferences: async () => DEFAULT_DAILY_LIFE_PREFERENCES },
  } as unknown as LifeOSStore;
  const server = createBotServer({
    store,
    config: { telegramBotToken: "planner-test" },
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    user,
    load,
    credential: () => credential,
  };
}
describe("study planner trust boundaries", () => {
  it("requires existing signed auth before loading private state", async () => {
    const f = await fixture();
    expect((await fetch(f.base + "/api/tma/study/planner")).status).toBe(401);
    expect(f.load).not.toHaveBeenCalled();
    const r = await fetch(f.base + "/api/tma/study/planner", {
      headers: headers(),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json()).data.state.revision).toBe(0);
  });
  it("persists settings with CAS and rejects wrong owners/unknown keys", async () => {
    const f = await fixture(),
      path = f.base + "/api/tma/study/planner";
    const mutation = {
      action: "settings",
      expectedRevision: 0,
      settings: { maxStudyMinutesPerDay: 120 },
    };
    const put = (body: unknown) =>
      fetch(path, {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify(body),
      });
    expect((await put({ ...mutation, userId: "another" })).status).toBe(400);
    expect((await put(mutation)).status).toBe(200);
    expect((await put(mutation)).status).toBe(409);
    expect(
      (await fetch(path + "?userId=another", { headers: headers() })).status,
    ).toBe(400);
  });
  it("issues only a scoped random token, reads once authorized, and enforces 401/403/revoked401", async () => {
    const f = await fixture(),
      readPath = f.base + "/api/integrations/agata/study-plan",
      connection = f.base + "/api/tma/study/planner/connection";
    expect((await fetch(readPath, { headers: headers() })).status).toBe(401);
    const issued = await fetch(connection, {
      method: "POST",
      headers: headers(),
      body: "{}",
    });
    const { data } = await issued.json();
    expect(data.scope).toBe("study_plan:read");
    expect(data.token).toMatch(/^lsp_[A-Za-z0-9_-]{43}$/u);
    expect(f.credential()?.hash).not.toContain(data.token);
    const auth = { Authorization: "Bearer " + data.token };
    const success = await fetch(readPath, { headers: auth });
    expect(success.status).toBe(200);
    const projection = (await success.json()).data;
    expect(projection.state).toBeUndefined();
    expect(projection.userId).toBeUndefined();
    expect(
      (await fetch(readPath, { headers: auth, method: "POST" })).status,
    ).toBe(405);
    expect(
      (await fetch(readPath + "?userId=another", { headers: auth })).status,
    ).toBe(400);
    f.user.status = "blocked";
    expect((await fetch(readPath, { headers: auth })).status).toBe(403);
    f.user.status = "active";
    expect(
      (await fetch(connection, { method: "DELETE", headers: headers() }))
        .status,
    ).toBe(200);
    expect((await fetch(readPath, { headers: auth })).status).toBe(401);
  });
});
