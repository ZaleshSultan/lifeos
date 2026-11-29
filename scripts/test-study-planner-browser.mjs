// Staged assets and invented owner data only. No production requests or Telegram sends.
// Run: LIFEOS_TMA_DIST=/tmp/staged pnpm exec tsx scripts/test-study-planner-browser.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import {
  buildStudyPlan,
  formatStudyPlanBriefing,
} from "../packages/core/src/study-planner.ts";
import {
  emptyStudyPlannerState,
  parseStudyPlannerMutation,
} from "../packages/core/src/study-planner-state.ts";
import { DEFAULT_DAILY_LIFE_PREFERENCES } from "../packages/core/src/daily-life.ts";

if (!process.env.LIFEOS_TMA_DIST)
  throw new Error("Set LIFEOS_TMA_DIST to an isolated staged build.");
const root = resolve(process.env.LIFEOS_TMA_DIST);
const artifacts = resolve(
  process.env.LIFEOS_BROWSER_ARTIFACTS || "/tmp/lifeos-study-planner-browser",
);
await mkdir(artifacts, { recursive: true });
const playwright = await import(
  process.env.LIFEOS_PLAYWRIGHT_MODULE || "playwright"
);
const chromium = playwright.chromium ?? playwright.default?.chromium;
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, "http://fixture").pathname;
    if (pathname === "/favicon.ico") {
      response.writeHead(204);
      return response.end();
    }
    const file = resolve(
      root,
      pathname.replace(/^\/tma\/?/, "") || "index.html",
    );
    if (!file.startsWith(root + sep)) throw new Error("invalid_path");
    const data = await readFile(file);
    response.writeHead(200, {
      "content-type":
        { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[
          extname(file)
        ] || "application/octet-stream",
    });
    response.end(data);
  } catch {
    response.writeHead(404);
    response.end("missing");
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.LIFEOS_CHROMIUM_EXECUTABLE || undefined,
  args: ["--no-sandbox", "--renderer-process-limit=1"],
});
const errors = [],
  forbidden = [],
  passed = [],
  viewports = [320, 390, 1280];
try {
  for (const width of viewports) {
    const state = emptyStudyPlannerState();
    state.settings.horizonDays = 4;
    const preferences = {
      ...DEFAULT_DAILY_LIFE_PREFERENCES,
      eveningEnabled: true,
      includeFilming: false,
    };
    let conflictNext = false;
    let submittedItem;
    const workspace = () => {
      const plan = buildStudyPlan({
        date: "2026-11-28",
        now: "2026-11-28T03:00:00Z",
        timezone: "Asia/Qyzylorda",
        settings: state.settings,
        workItems: state.items,
        commitments: state.commitments,
      });
      return {
        version: 1,
        ...plan,
        status: "ready",
        briefing: formatStudyPlanBriefing(plan, plan.date),
        workItems: state.items,
        state,
        courses: [{ id: "fixture-course", title: "Synthetic Systems" }],
        notifications: {
          enabled: preferences.morningEnabled,
          morningTime: preferences.morningTime,
          quietStart: preferences.quietStart,
          quietEnd: preferences.quietEnd,
        },
      };
    };
    const context = await browser.newContext({
      viewport: { width, height: 950 },
      timezoneId: "Asia/Tokyo",
      isMobile: width < 1000,
      hasTouch: width < 1000,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.pathname.startsWith("/api/tma/")) {
        const resource = url.pathname.slice("/api/tma/".length),
          method = request.method();
        const answer = (data, status = 200) =>
          route.fulfill({
            status,
            contentType: "application/json",
            body: JSON.stringify(status === 200 ? { data } : data),
          });
        if (resource === "session")
          return answer({
            state: "active",
            telegramUserId: 12345,
            displayName: "Invented study owner",
            profile: { role: "user", status: "active" },
            integrations: {
              telegram: { connected: true },
              google: { connected: false },
              obsidian: { connected: false },
              health: { connected: false },
            },
          });
        if (resource === "study")
          return answer({
            timezone: "Asia/Qyzylorda",
            courses: [
              {
                id: "fixture-course",
                code: "SYN",
                title: "Synthetic Systems",
                startsOn: null,
                endsOn: null,
                externalCourseKey: null,
                calculator: null,
                schedules: [],
              },
            ],
            records: [],
          });
        if (resource === "study/planner" && method === "GET")
          return answer(workspace());
        if (resource === "study/planner" && method === "PUT") {
          const input = parseStudyPlannerMutation(
            JSON.parse(request.postData()),
          );
          if (conflictNext) {
            conflictNext = false;
            state.revision++;
            return answer({ error: "study_planner_conflict" }, 409);
          }
          assert.equal(input.expectedRevision, state.revision);
          if (input.action === "upsert_item") {
            submittedItem = input.item;
            state.items = [
              ...state.items.filter((item) => item.id !== input.item.id),
              input.item,
            ];
          } else if (input.action === "complete_item") {
            const item = state.items.find((i) => i.id === input.id);
            assert.ok(item);
            if (input.done !== undefined)
              item.status = input.done ? "done" : "open";
            if (input.completedMinutes !== undefined)
              item.completedMinutes = input.completedMinutes;
          } else if (input.action === "upsert_commitment")
            state.commitments.push(input.commitment);
          else if (input.action === "remove_commitment")
            state.commitments = state.commitments.filter(
              (item) => item.id !== input.id,
            );
          else if (input.action === "settings") state.settings = input.settings;
          else if (input.action === "import_items")
            state.items.push(...input.items);
          state.revision++;
          return answer(workspace());
        }
        if (resource === "daily-life/preferences") {
          if (method === "PUT")
            Object.assign(preferences, JSON.parse(request.postData()), {
              revision: preferences.revision + 1,
            });
          return answer(preferences);
        }
        if (resource === "study/planner/connection" && method === "POST")
          return answer({
            token: "invented-fixture-token",
            expiresAt: "2026-12-28T03:00:00Z",
          });
        if (resource === "study/planner/connection" && method === "DELETE")
          return route.fulfill({ status: 204 });
        forbidden.push(resource);
        return route.abort();
      }
      if (url.origin === origin) return route.continue();
      forbidden.push(url.origin + url.pathname);
      return route.abort();
    });
    await page.goto(origin + "/tma/?screen=study&studyTab=planner");
    await page
      .getByRole("heading", { name: "План подготовки", exact: true })
      .last()
      .waitFor();
    await page.getByText("Пока нет материалов.", { exact: false }).waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      true,
      `page overflow at ${width}`,
    );
    passed.push(`empty state and no overflow at ${width}`);

    await page
      .getByText("Добавить чтение или задание", { exact: true })
      .click();
    await page
      .getByLabel("Что сделать", { exact: true })
      .fill("Read the synapse chapter");
    await page
      .getByRole("combobox", { name: "Предмет", exact: true })
      .selectOption("fixture-course");
    await page
      .getByLabel("Ссылка, глава или страницы")
      .fill("Textbook chapter 3, pages 20–35");
    await page
      .getByLabel("К какой паре", { exact: true })
      .fill("2026-11-28T11:00");
    await page.getByLabel("Примерно минут на всё").fill("45");
    conflictNext = true;
    await page
      .getByRole("button", { name: "Сохранить в план", exact: true })
      .click();
    await page
      .getByText("План изменился в другой сессии.", { exact: false })
      .waitFor();
    assert.equal(
      await page.getByLabel("Что сделать", { exact: true }).inputValue(),
      "Read the synapse chapter",
    );
    await page
      .getByRole("button", { name: "Сохранить в план", exact: true })
      .click();
    await page
      .getByText("Материал добавлен в учебный план.", { exact: true })
      .waitFor();
    assert.equal(submittedItem.classStartsAt, "2026-11-28T06:00:00.000Z");
    assert.equal(state.items.length, 1);
    passed.push(
      `reading save uses owner timezone and 409 keeps draft at ${width}`,
    );
    await page
      .getByRole("button", { name: "Подготовка готова", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Вернуть в план", exact: true })
      .waitFor();
    assert.equal(state.items[0].status, "done");
    passed.push(`reading completion is persisted at ${width}`);

    await page.getByText("Зал и личные планы", { exact: true }).click();
    await page.getByLabel("Событие", { exact: true }).fill("Fixture gym");
    await page.getByLabel("Начало", { exact: true }).fill("2026-11-28T18:00");
    await page
      .getByLabel("Окончание", { exact: true })
      .fill("2026-11-28T19:30");
    await page
      .getByRole("button", { name: "Учесть занятое время", exact: true })
      .click();
    await page.getByText("Время события учтено.", { exact: false }).waitFor();
    assert.equal(state.commitments[0].startsAt, "2026-11-28T13:00:00.000Z");
    passed.push(`gym constraint save at ${width}`);

    await page.getByText("Утренний план в Telegram", { exact: true }).click();
    await page.getByLabel("Присылать утреннюю сводку", { exact: true }).check();
    await page
      .getByRole("button", { name: "Сохранить уведомления", exact: true })
      .click();
    await page
      .getByText("Утренние сообщения настроены.", { exact: true })
      .waitFor();
    assert.equal(preferences.morningEnabled, true);
    assert.equal(preferences.eveningEnabled, true);
    assert.equal(preferences.includeFilming, false);
    passed.push(
      `morning notification save preserves other preferences at ${width}`,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      true,
    );
    await page.screenshot({
      path: resolve(artifacts, `planner-${width}.png`),
      fullPage: true,
    });
    await context.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(forbidden, []);
  console.log(
    `Study planner browser: ${passed.length} scenarios passed; invented fixtures only.`,
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await writeFile(
    resolve(artifacts, "report.json"),
    JSON.stringify(
      {
        passed,
        errors,
        forbidden,
        viewports,
        scope: "invented fixtures",
        productionVerified: false,
        telegramSends: 0,
      },
      null,
      2,
    ),
  );
}
