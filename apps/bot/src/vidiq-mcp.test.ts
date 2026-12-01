import { describe, expect, it, vi } from "vitest";
import { runVidiqResearch } from "./vidiq-mcp.js";
import type { CreatorResearchKind } from "../../../packages/core/src/creator.js";

const fixtureKey = "synthetic-unit-test-credential";
const price = "Cost: 5 credit(s) per call.";
const catalog = [
  "vidiq_trending_videos",
  "vidiq_keyword_research",
  "vidiq_similar_channels",
  "vidiq_outliers",
].map((name) => ({ name, description: price }));
type Rpc = { id?: number; method: string; params: Record<string, unknown> };
function reply(
  id: number | undefined,
  result: unknown,
  headers?: Record<string, string>,
) {
  return Response.json({ jsonrpc: "2.0", id, result }, { headers });
}
function transport(
  toolResult: unknown,
  override?: (rpc: Rpc) => Response | undefined,
) {
  const log: Rpc[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    expect(url).toBe("https://mcp.vidiq.com/mcp");
    expect(init?.redirect).toBe("error");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer " + fixtureKey);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    const request = JSON.parse(String(init?.body)) as Rpc;
    log.push(request);
    const overridden = override?.(request);
    if (overridden) return overridden;
    if (request.method === "initialize")
      return reply(
        request.id,
        { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
        { "mcp-session-id": "fixture-session" },
      );
    expect(headers.get("mcp-session-id")).toBe("fixture-session");
    expect(headers.get("mcp-protocol-version")).toBe("2025-06-18");
    switch (request.method) {
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return reply(request.id, { tools: catalog });
      case "tools/call":
        return reply(request.id, toolResult);
      default:
        throw new Error("Unexpected method");
    }
  };
  return { fetcher, log };
}

describe("server-side read-only vidIQ MCP", () => {
  it("negotiates, pages the catalog and consumes the matching SSE reply without waiting for EOF", async () => {
    const result = {
      structuredContent: {
        videos: [
          {
            videoTitle: "First cut",
            videoId: "abcdefghijk",
            channelTitle: "Studio",
            viewCount: 0,
            vph: null,
            recentVph: 30,
            retention: 99,
            url: "https://example.invalid/",
            privateAccount: "never public",
          },
        ],
        _credits: { used: 5 },
      },
    };
    const { fetcher, log } = transport(null, (req) => {
      if (req.method === "tools/list" && !req.params.cursor)
        return reply(req.id, {
          tools: [{ name: "vidiq_update_video" }],
          nextCursor: "page2",
        });
      if (req.method !== "tools/call") return;
      const text =
        ': ping\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n' +
        "data: " +
        JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) +
        "\r\n\r\n";
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(text.slice(0, 30)));
            controller.enqueue(new TextEncoder().encode(text.slice(30)));
          },
        }),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    });
    const actual = await runVidiqResearch(
      fixtureKey,
      "trends",
      "film",
      fetcher,
    );
    expect(log.map((req) => req.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/list",
      "tools/call",
    ]);
    expect(log.at(-1)?.params).toEqual({
      name: "vidiq_trending_videos",
      arguments: {
        titleQuery: "film",
        videoFormat: "long",
        sortBy: "recentVph",
        limit: 6,
      },
    });
    expect(actual).toEqual({
      creditsUsed: 5,
      items: [
        {
          title: "First cut",
          detail: "Studio",
          url: "https://www.youtube.com/watch?v=abcdefghijk",
          metrics: [
            { label: "Просмотры", value: 0 },
            { label: "Просмотры за последний измеренный час", value: 30 },
          ],
        },
      ],
    });
  });

  it.each([
    [
      "keywords",
      "vidiq_keyword_research",
      { mode: "research", keyword: "film", limit: 6 },
      {
        keywords: [
          { keyword: "film diary", monthlySearches: 230, competition: null },
        ],
      },
      "film diary",
    ],
    [
      "competitors",
      "vidiq_similar_channels",
      { niche: "film", size: 6 },
      {
        similarChannels: [
          { channelTitle: "Studio", channelId: "bad?id", subscriberCount: 25 },
        ],
      },
      "Studio",
    ],
    [
      "ideas",
      "vidiq_outliers",
      { keyword: "film", sort: "breakoutScore", limit: 6 },
      { outliers: [{ videoTitle: "Short film", breakoutScore: 1.4 }] },
      "Short film",
    ],
  ] as const)(
    "projects %s and fixes all upstream arguments",
    async (kind, name, args, data, title) => {
      const { fetcher, log } = transport({
        content: [{ type: "text", text: JSON.stringify(data) }],
      });
      const result = await runVidiqResearch(fixtureKey, kind, "film", fetcher);
      expect(log.at(-1)?.params).toEqual({ name, arguments: args });
      expect(result.creditsUsed).toBeNull();
      expect(result.items[0].title).toBe(title);
      expect(result.items[0].url).toBeUndefined();
      expect(result.items[0].metrics).toHaveLength(1);
    },
  );

  it("preserves native text labels and notes without inferring metrics", async () => {
    const report =
      "Keyword | Monthly searches\nfilm diary | 230\nNote: estimates are rounded.";
    const { fetcher } = transport({
      content: [
        { type: "text", text: report },
        { type: "text", text: '{"_credits":{"used":5}}' },
      ],
    });
    const result = await runVidiqResearch(
      fixtureKey,
      "keywords",
      "film",
      fetcher,
    );
    expect(result).toEqual({
      items: [
        {
          presentation: "report_excerpt",
          title: "Отчёт vidIQ о запросах",
          detail: report,
        },
      ],
      creditsUsed: 5,
    });
  });

  it("distinguishes a valid empty result from an unrecognizable or diagnostic payload", async () => {
    const emptyReport = transport({
      content: [{ type: "text", text: "No matching videos found." }],
    });
    expect(
      (await runVidiqResearch(fixtureKey, "ideas", "film", emptyReport.fetcher))
        .items,
    ).toEqual([]);
    const { fetcher } = transport({ structuredContent: { videos: [] } });
    expect(
      (await runVidiqResearch(fixtureKey, "trends", "film", fetcher)).items,
    ).toEqual([]);
    for (const data of [
      { structuredContent: { unrelated: [] } },
      { structuredContent: { videos: [{ unrelated: 1 }] } },
      {
        content: [
          { type: "text", text: "Authorization: Bearer " + fixtureKey },
        ],
      },
    ]) {
      await expect(
        runVidiqResearch(fixtureKey, "trends", "film", transport(data).fetcher),
      ).rejects.toMatchObject({
        code: "provider_format",
        mayHaveSpent: true,
        message: "provider_format",
      });
    }
  });

  it("refuses any unpublished price, changed price, missing tool or arbitrary tool before spending", async () => {
    for (const tools of [
      [],
      [{ name: "vidiq_outliers" }],
      [{ name: "vidiq_outliers", description: "Cost: 25 credits per call." }],
    ]) {
      const { fetcher, log } = transport(null, (req) =>
        req.method === "tools/list" ? reply(req.id, { tools }) : undefined,
      );
      await expect(
        runVidiqResearch(fixtureKey, "ideas", "film", fetcher),
      ).rejects.toMatchObject({
        code: "tool_unavailable",
        mayHaveSpent: false,
      });
      expect(log.some((req) => req.method === "tools/call")).toBe(false);
    }
    const fetcher = vi.fn();
    await expect(
      runVidiqResearch(
        fixtureKey,
        "vidiq_update_video" as CreatorResearchKind,
        "film",
        fetcher,
      ),
    ).rejects.toMatchObject({ code: "tool_unavailable" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [401, "provider_auth"],
    [403, "provider_auth"],
    [402, "provider_quota"],
    [429, "provider_rate_limit"],
    [503, "provider_unavailable"],
  ] as const)("sanitizes HTTP %i and never retries", async (status, code) => {
    const { fetcher, log } = transport(null, (req) =>
      req.method === "tools/call"
        ? new Response(fixtureKey, { status })
        : undefined,
    );
    await expect(
      runVidiqResearch(fixtureKey, "ideas", "film", fetcher),
    ).rejects.toMatchObject({ code, message: code, mayHaveSpent: true });
    expect(log.filter((req) => req.method === "tools/call")).toHaveLength(1);
  });

  it("bounds provider responses and rejects a mismatched RPC id", async () => {
    for (const response of [
      reply(9999, { structuredContent: { videos: [] } }),
      new Response(" ".repeat(262_145), {
        headers: { "content-type": "application/json" },
      }),
    ]) {
      const { fetcher } = transport(null, (req) =>
        req.method === "tools/call" ? response : undefined,
      );
      await expect(
        runVidiqResearch(fixtureKey, "ideas", "film", fetcher),
      ).rejects.toMatchObject({ code: "provider_format", mayHaveSpent: true });
    }
  });

  it("sanitizes MCP errors, invalid credentials, and aborted requests", async () => {
    const { fetcher } = transport({
      isError: true,
      structuredContent: { _credits: { used: 0 } },
      content: [{ type: "text", text: "insufficient credits " + fixtureKey }],
    });
    await expect(
      runVidiqResearch(fixtureKey, "ideas", "film", fetcher),
    ).rejects.toMatchObject({
      message: "provider_quota",
      mayHaveSpent: true,
      creditsUsed: 0,
    });
    for (const [data, message, creditsUsed] of [
      [
        {
          structuredContent: {
            status: "verification_required",
            _credits: { used: 0 },
          },
        },
        "provider_auth",
        0,
      ],
      [
        { structuredContent: { status: "error", _credits: { used: 7 } } },
        "provider_unavailable",
        7,
      ],
      [
        {
          content: [
            { type: "text", text: "Not enough credits for this request" },
          ],
        },
        "provider_quota",
        null,
      ],
      [
        { structuredContent: { unexpected: true, _credits: { used: 1 } } },
        "provider_format",
        1,
      ],
    ] as const) {
      await expect(
        runVidiqResearch(fixtureKey, "ideas", "film", transport(data).fetcher),
      ).rejects.toMatchObject({ message, creditsUsed });
    }
    await expect(
      runVidiqResearch("invalid\ncredential", "ideas", "film", fetcher),
    ).rejects.toMatchObject({ message: "provider_auth", mayHaveSpent: false });
    const controller = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(controller.signal);
    try {
      const fetcher: typeof fetch = async () => {
        controller.abort();
        throw Error(fixtureKey);
      };
      await expect(
        runVidiqResearch(fixtureKey, "ideas", "film", fetcher),
      ).rejects.toMatchObject({
        message: "provider_timeout",
        mayHaveSpent: false,
      });
      expect(timeout).toHaveBeenCalledWith(15_000);
    } finally {
      timeout.mockRestore();
    }
  });
});
