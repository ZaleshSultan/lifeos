import { defaultScholarshipConfig } from "../../../../../../packages/core/src/scholarship.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DELETE, GET, POST, PUT } from "./route";
const context = (path: string) => ({
  params: Promise.resolve({ path: path.split("/") }),
});
const origin = "https://lifeos.fixture.invalid";
const fetchMock = vi.fn();
function request(
  path: string,
  method = "GET",
  options: {
    cookie?: string;
    origin?: string;
    body?: string;
    headers?: Record<string, string>;
  } = {},
) {
  return new NextRequest(`${origin}/web/api/bridge/${path}`, {
    method,
    headers: {
      ...(options.cookie
        ? { cookie: `lifeos_web_session=${options.cookie}` }
        : {}),
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
    body: options.body,
  });
}
beforeEach(() => {
  vi.stubEnv("LIFEOS_API_BASE_URL", "http://127.0.0.1:9999");
  vi.stubEnv("NEXT_PUBLIC_WEB_APP_URL", `${origin}/web`);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("private same-origin web bridge", () => {
  it("keeps recognized creator error codes without forwarding diagnostics", async () => {
    const path = "creator/research";
    for (const [code, expected] of [
      ["provider_auth", "provider_auth"],
      ["upstream_internal_error", "backend_unavailable"],
    ]) {
      fetchMock.mockResolvedValueOnce(Response.json({ error: code, message: "private details" }, { status: 502 }));
      const result = await POST(request(path, "POST", {
        cookie: "owner-fixture", origin, body: JSON.stringify({ kind: "ideas", query: "training" }),
      }), context(path));
      expect(result.status).toBe(502);
      expect(await result.json()).toEqual({ error: expected });
    }
  });
  it("reads and generates only the authenticated owner's monthly report", async () => {
    const path = "monthly-review";
    const cookie = "owner-fixture";
    const response = () => Response.json({ data: { latest: null } });
    fetchMock.mockImplementation(response);
    expect((await GET(request(path, "GET", { cookie }), context(path))).status).toBe(200);
    expect((await POST(request(path, "POST", {
      cookie, origin, headers: { "content-type": "application/json" },
    }), context(path))).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe("http://127.0.0.1:9999/api/tma/monthly-review");
      expect(init.headers.authorization).toBe("Bearer " + cookie);
    }
    expect((await GET(request(path + "?date=2026-11-03", "GET", { cookie }), context(path))).status).toBe(400);
    expect((await POST(request(path, "POST", { cookie, origin, body: '{"userId":"other"}' }), context(path))).status).toBe(400);
    expect((await POST(request(path, "POST", { cookie, origin: "https://other.invalid", body: "{}" }), context(path))).status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects absent sessions, arbitrary resource access, and forged mutation origins", async () => {
    expect(
      (await GET(request("ideal-human/days"), context("ideal-human/days")))
        .status,
    ).toBe(401);
    expect(
      (
        await POST(
          request("lms/session", "POST", {
            cookie: "fixture-session",
            origin,
            body: "{}",
          }),
          context("lms/session"),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await PUT(
          request("ideal-human/days", "PUT", {
            cookie: "fixture-session",
            origin: "https://sibling.fixture.invalid",
            body: "{}",
          }),
          context("ideal-human/days"),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await PUT(
          request("ideal-human/days", "PUT", {
            cookie: "fixture-session",
            body: "{}",
          }),
          context("ideal-human/days"),
        )
      ).status,
    ).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("uses only the caller cookie for backend identity and keeps private data uncached", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [{ date: "2026-11-03", notes: "fixture-owned" }] }),
    );
    const response = await GET(
      request("ideal-human/days", "GET", {
        cookie: "owner-A",
        headers: {
          authorization: "Bearer owner-B",
          "x-telegram-init-data": "forged",
        },
      }),
      context("ideal-human/days"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:9999/api/tma/ideal-human/days",
      expect.objectContaining({
        headers: {
          authorization: "Bearer owner-A",
          "content-type": "application/json",
        },
        cache: "no-store",
        redirect: "error",
      }),
    );
    expect(JSON.stringify(await response.json())).not.toContain("owner-A");
  });
  it("preserves conflict status while stripping unsafe backend diagnostics", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: "ideal_human_conflict", message: "private-diagnostic" },
        { status: 409 },
      ),
    );
    const response = await PUT(
      request("ideal-human/days", "PUT", {
        cookie: "owner-A",
        origin,
        body: '{"day":{},"expectedRevision":0}',
      }),
      context("ideal-human/days"),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "ideal_human_conflict" });
    fetchMock.mockRejectedValueOnce(new Error("private-provider-credential"));
    const unavailable = await GET(
      request("health", "GET", { cookie: "owner-A" }),
      context("health"),
    );
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain("private-provider");
  });
  it("rejects malformed, oversized, non-JSON and identity-bearing requests before forwarding", async () => {
    for (const [body, headers, status] of [
      ["{", {}, 400],
      ["x".repeat(1_048_577), {}, 413],
      ["{}", { "content-type": "text/plain" }, 415],
    ] as const) {
      expect(
        (
          await POST(
            request("tasks", "POST", {
              cookie: "owner-A",
              origin,
              body,
              headers,
            }),
            context("tasks"),
          )
        ).status,
      ).toBe(status);
    }
    expect(
      (
        await GET(
          request("tasks?user_id=other", "GET", { cookie: "owner-A" }),
          context("tasks"),
        )
      ).status,
    ).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("forwards independent sessions without reusing another user's authorization", async () => {
    fetchMock.mockImplementation(async (_url, options) =>
      Response.json({
        data: {
          owner: options.headers.authorization.endsWith("A") ? "A" : "B",
        },
      }),
    );
    const a = await GET(
      request("tasks", "GET", { cookie: "owner-A" }),
      context("tasks"),
    );
    const b = await GET(
      request("tasks", "GET", { cookie: "owner-B" }),
      context("tasks"),
    );
    expect((await a.json()).data.owner).toBe("A");
    expect((await b.json()).data.owner).toBe("B");
  });
  it("propagates client cancellation to a pending external meal analysis", async () => {
    const controller = new AbortController();
    const incoming = new NextRequest(
      `${origin}/web/api/bridge/nutrition/analyze`,
      {
        method: "POST",
        signal: controller.signal,
        headers: {
          cookie: "lifeos_web_session=owner-A",
          origin,
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    let started: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => (started = resolve));
    fetchMock.mockImplementationOnce(async (_url, options) => {
      started();
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          "abort",
          () => reject(new Error("cancelled")),
          { once: true },
        );
      });
    });
    const pending = POST(incoming, context("nutrition/analyze"));
    await ready;
    controller.abort();
    const response = await pending;
    expect(response.status).toBe(503);
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await response.json()).toEqual({ error: "backend_unavailable" });
  });

  it("forwards explicit bounded capture deletion confirmation while preserving reminder DELETE behavior", async () => {
    const resource = "captures/00000000-0000-4000-8000-000000000001";
    const body = JSON.stringify({ expectedRevision: 3, confirmed: true });
    fetchMock.mockResolvedValueOnce(Response.json({ data: { deleted: true } }));
    const response = await DELETE(
      request(resource, "DELETE", { cookie: "owner-A", origin, body }),
      context(resource),
    );
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      `http://127.0.0.1:9999/api/tma/${resource}`,
      expect.objectContaining({
        method: "DELETE",
        body,
        redirect: "error",
        headers: {
          authorization: "Bearer owner-A",
          "content-type": "application/json",
        },
      }),
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const reminder = "reminders/reminder-1";
    expect(
      (
        await DELETE(
          request(reminder, "DELETE", { cookie: "owner-A", origin }),
          context(reminder),
        )
      ).status,
    ).toBe(204);
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
  });

  it("rejects capture DELETE CSRF, malformed/oversized bodies and private search queries before forwarding", async () => {
    const resource = "captures/00000000-0000-4000-8000-000000000001";
    for (const [body, suppliedOrigin, headers, expected] of [
      [
        '{"expectedRevision":3,"confirmed":true}',
        "https://sibling.fixture.invalid",
        {},
        403,
      ],
      ["{", origin, {}, 400],
      ["{}", origin, { "content-type": "text/plain" }, 415],
      ["x".repeat(1_048_577), origin, {}, 413],
    ] as const) {
      const response = await DELETE(
        request(resource, "DELETE", {
          cookie: "owner-A",
          origin: suppliedOrigin,
          body,
          headers,
        }),
        context(resource),
      );
      expect(response.status).toBe(expected);
    }
    expect(
      (
        await POST(
          request("captures/search?query=private-thought", "POST", {
            cookie: "owner-A",
            origin,
            body: "{}",
          }),
          context("captures/search"),
        )
      ).status,
    ).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it("validates a study plan before forwarding and returns a concurrent owner's edit conflict unchanged", async () => {
  const path = "study/courses/00000000-0000-4000-8000-000000000001/scholarship";
  const put = (payload: unknown) =>
    PUT(
      request(path, "PUT", {
        cookie: "fixture-session",
        origin,
        body: JSON.stringify(payload),
      }),
      context(path),
    );
  expect((await put({ config: {} })).status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
  const config = defaultScholarshipConfig();
  fetchMock.mockResolvedValue(
    Response.json({ error: "study_calculator_conflict" }, { status: 409 }),
  );
  const response = await put({ config, expectedConfig: null });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "study_calculator_conflict" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
