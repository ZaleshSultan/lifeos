// Run after building apps/web: pnpm exec tsx scripts/test-creator-web-browser.mjs
// Only persistence and the remote vidIQ HTTP responses are fixtures.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createBotServer } from "../apps/bot/src/server.ts";
import {
  createWebSessionToken,
  hashWebToken,
} from "../apps/bot/src/web-session.ts";
import { createCreatorResearchService } from "../apps/bot/src/creator-research.ts";
import { runVidiqResearch } from "../apps/bot/src/vidiq-mcp.ts";
import {
  emptyIdealHumanDay,
  IdealHumanConflictError,
} from "../packages/core/src/ideal-human.ts";

const { chromium } = await import(
  process.env.LIFEOS_PLAYWRIGHT_MODULE || "playwright"
);
const owner = randomUUID(),
  visitor = randomUUID();
const date = "2026-11-03";
const previous = "Архивный кадр, сохранённый до исследования";
const notes = "Личные заметки из дневника";
const example = "Публичный пример для локального теста";
const idea = "Снять подготовку к утренней тренировке";
const owners = new Map();
const sessions = new Map();
for (const [index, userId] of [owner, visitor].entries()) {
  const token = createWebSessionToken();
  owners.set(userId, {
    token,
    profile: {
      userId,
      telegramUserId: index + 1,
      displayName: "Тест",
      status: "active",
      role: "user",
      timezone: "UTC",
      username: null,
    },
  });
  sessions.set(hashWebToken(token), userId);
}
let savedDay = {
  ...emptyIdealHumanDay(date),
  storyboard: previous,
  notes,
  revision: 1,
};
let saves = 0,
  paidCalls = 0;
const store = {
  resolveWebSession: async (hash) => sessions.get(hash) ?? null,
  resolveUserById: async (id) => owners.get(id)?.profile ?? null,
  getUserObsidianSettings: async () => null,
  getObsidianSyncStatus: async () => ({ counts: {} }),
  getSafeUserOAuthConnection: async () => null,
  getIdealHumanDays: async (id) => (id === owner ? [savedDay] : []),
  saveIdealHumanDay: async (id, day, expected) => {
    assert.equal(id, owner);
    assert.equal(day.date, date);
    if (expected !== savedDay.revision) throw new IdealHumanConflictError();
    saves++;
    savedDay = { ...day, revision: expected + 1 };
    return savedDay;
  },
};
const reservations = new Map(),
  cache = new Map();
const researchStore = {
  async reserve(id, requestId, cacheKey, budget) {
    assert.equal(id, owner);
    assert.equal(budget, 5);
    if (cache.has(cacheKey)) return { state: "cached", ...cache.get(cacheKey) };
    if (paidCalls) return { state: "limited" };
    reservations.set(requestId, cacheKey);
    return { state: "reserved" };
  },
  async finish(id, requestId, creditsUsed, items) {
    assert.equal(id, owner);
    assert.equal(creditsUsed, 5);
    assert.ok(reservations.has(requestId));
    const times = {
      fetchedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    cache.set(reservations.get(requestId), { items, ...times });
    reservations.delete(requestId);
    return times;
  },
};
const fakeKey = "synthetic-browser-fixture";
async function provider(url, init) {
  assert.equal(url, "https://mcp.vidiq.com/mcp");
  assert.equal(
    new Headers(init.headers).get("authorization"),
    "Bearer " + fakeKey,
  );
  const { id, method, params } = JSON.parse(init.body);
  let result;
  switch (method) {
    case "initialize":
      result = { protocolVersion: "2025-06-18", capabilities: { tools: {} } };
      break;
    case "notifications/initialized":
      return new Response(null, { status: 202 });
    case "tools/list":
      result = {
        tools: [
          {
            name: "vidiq_outliers",
            description: "Cost: 5 credit(s) per call.",
          },
        ],
      };
      break;
    case "tools/call":
      assert.deepEqual(params, {
        name: "vidiq_outliers",
        arguments: { keyword: "тренировка", sort: "breakoutScore", limit: 6 },
      });
      paidCalls++;
      result = {
        structuredContent: {
          videos: [
            { videoTitle: example, videoId: "abcdefghijk", breakoutScore: 2 },
          ],
          _credits: { used: 5 },
        },
      };
      break;
    default:
      throw Error("Unexpected MCP call");
  }
  return Response.json({ jsonrpc: "2.0", id, result });
}
let service = createCreatorResearchService({
  env: {
    VIDIQ_OWNER_USER_ID: owner,
    VIDIQ_API_KEY: fakeKey,
    VIDIQ_DAILY_CREDIT_LIMIT: "5",
  },
  store: researchStore,
  run: (key, kind, topic) => runVidiqResearch(key, kind, topic, provider),
});
const bot = createBotServer({
  store,
  config: { allowUnsafeTmaDevAuth: false },
  creatorResearch: {
    capabilities: (id) => service.capabilities(id),
    research: (id, input) => service.research(id, input),
  },
});
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
const botPort = await listen(bot);
const temp = createServer();
const webPort = await listen(temp);
await new Promise((resolve) => temp.close(resolve));
const origin = `http://127.0.0.1:${webPort}`;
const webDir = fileURLToPath(new URL("../apps/web/", import.meta.url));
const requireWeb = createRequire(
  new URL("../apps/web/package.json", import.meta.url),
);
const next = spawn(
  process.execPath,
  [
    requireWeb.resolve("next/dist/bin/next"),
    "start",
    "--hostname",
    "127.0.0.1",
    "--port",
    String(webPort),
  ],
  {
    cwd: webDir,
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      LIFEOS_API_BASE_URL: `http://127.0.0.1:${botPort}`,
      LIFEOS_WEB_APP_URL: origin + "/web",
    },
  },
);
let browser;
try {
  let ready = false;
  for (let trial = 0; trial < 100; trial++) {
    if (next.exitCode !== null)
      throw Error("Next exited before serving the built Web app");
    try {
      ready = (
        await fetch(origin + "/web/access", {
          signal: AbortSignal.timeout(2000),
        })
      ).ok;
    } catch {}
    if (ready) break;
    await delay(200);
  }
  assert.ok(ready, "Next did not become ready");
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.LIFEOS_CHROMIUM_EXECUTABLE || undefined,
  });
  async function openWorkspace(id) {
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: "lifeos_web_session",
        value: owners.get(id).token,
        url: origin,
        httpOnly: true,
      },
    ]);
    // Keep browser traffic local, including optional dashboard links and asset requests.
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    const page = await context.newPage();
    await page.goto(origin + "/web/creator");
    await page.getByRole("heading", { name: "Creator", exact: true }).waitFor();
    return page;
  }
  const page = await openWorkspace(owner);
  await page.getByText(previous, { exact: true }).waitFor();
  await page.getByLabel("Вид исследования").selectOption("ideas");
  await page.getByLabel("Тема или ниша").fill("тренировка");
  assert.equal(paidCalls, 0);
  const search = page.getByRole("button", { name: /Искать в vidIQ/ });
  const bridgeResult = () =>
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/web/api/bridge/creator/research") &&
        r.request().method() === "POST",
    );
  for (const cached of [false, true]) {
    const response = bridgeResult();
    await search.click();
    const actual = await response;
    assert.equal(actual.status(), 200);
    const { data } = await actual.json();
    assert.equal(data.cached, cached);
    assert.equal(data.creditsUsed, cached ? 0 : 5);
    assert.equal(paidCalls, 1);
    await page.getByRole("heading", { name: example }).waitFor();
  }
  await page.getByText(/Из кеша LifeOS/).waitFor();
  await page.getByRole("button", { name: "Взять в план" }).click();
  await page.getByLabel("Замысел для съёмки").fill(idea);
  await page.getByLabel("День съёмки").selectOption(date);
  assert.equal(saves, 0);
  const save = page.waitForResponse(
    (r) =>
      r.url().endsWith("/web/api/bridge/ideal-human/days") &&
      r.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Сохранить в раскадровку" }).click();
  assert.equal((await save).status(), 200);
  assert.ok(savedDay.storyboard.startsWith(previous));
  assert.ok(
    savedDay.storyboard.includes(idea) && savedDay.storyboard.includes(example),
  );
  assert.equal(savedDay.notes, notes);
  assert.equal(savedDay.revision, 2);
  await page.reload();
  await page.getByText(savedDay.storyboard, { exact: true }).waitFor();
  assert.equal(saves, 1);
  console.log(
    "PASS Web owner: real session, MCP research, cache, editable storyboard save, revision and reload",
  );

  async function verifyDisabled(id) {
    const restricted = await openWorkspace(id);
    await restricted
      .getByText(/для этого профиля LifeOS vidIQ пока не настроен/i)
      .waitFor();
    assert.equal(
      await restricted.getByRole("button", { name: /Искать в vidIQ/ }).count(),
      0,
    );
    if (id !== owner)
      assert.equal(
        await restricted
          .getByText(savedDay.storyboard, { exact: true })
          .count(),
        0,
      );
    const result = await restricted.evaluate(async () => {
      const response = await fetch("/web/api/bridge/creator/research", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "ideas", query: "тренировка" }),
      });
      return { status: response.status, error: (await response.json()).error };
    });
    assert.deepEqual(result, { status: 503, error: "vidiq_not_configured" });
    assert.equal(paidCalls, 1);
    await restricted.context().close();
  }
  await verifyDisabled(visitor);
  service = createCreatorResearchService({ env: {}, store: researchStore });
  await verifyDisabled(owner);
  console.log(
    "PASS Web access: other profile and missing server key cannot spend credits or access cached research",
  );
} finally {
  await browser?.close();
  if (next.exitCode === null && next.signalCode === null) {
    const exit = once(next, "exit");
    next.kill();
    await exit;
  }
  await new Promise((resolve) => {
    bot.close(resolve);
    bot.closeAllConnections();
  });
}
