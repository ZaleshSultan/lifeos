import {
  CREATOR_RESEARCH_CREDITS,
  type CreatorResearchItem,
  type CreatorResearchKind,
} from "../../../packages/core/src/creator.js";

const endpoint = "https://mcp.vidiq.com/mcp";
const protocol = "2025-06-18";
export const VIDIQ_RESEARCH_COST = CREATOR_RESEARCH_CREDITS;
const limit = 6;
type Fields = Record<string, unknown>;
type ErrorCode =
  | "provider_auth"
  | "provider_quota"
  | "provider_rate_limit"
  | "provider_timeout"
  | "provider_unavailable"
  | "provider_format"
  | "tool_unavailable";

export class VidiqMcpError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly mayHaveSpent = false,
    readonly creditsUsed: number | null = null,
  ) {
    super(code);
  }
}

function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
}
function invalid(): never {
  throw new VidiqMcpError("provider_format");
}
function researchCall(kind: CreatorResearchKind, query: string) {
  switch (kind) {
    case "keywords":
      return {
        name: "vidiq_keyword_research",
        arguments: { mode: "research", keyword: query, limit },
      };
    case "trends":
      return {
        name: "vidiq_trending_videos",
        arguments: {
          titleQuery: query,
          videoFormat: "long",
          sortBy: "recentVph",
          limit,
        },
      };
    case "competitors":
      return {
        name: "vidiq_similar_channels",
        arguments: { niche: query, size: limit },
      };
    case "ideas":
      return {
        name: "vidiq_outliers",
        arguments: { keyword: query, sort: "breakoutScore", limit },
      };
    default:
      throw new VidiqMcpError("tool_unavailable");
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return invalid();
  }
}

// A server may send notifications or keep the SSE connection open after the reply.
async function readRpc(
  response: Response,
  id: number,
  maxBytes: number,
): Promise<Fields> {
  const type = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json" && type !== "text/event-stream")
    return invalid();
  const reader = response.body?.getReader();
  if (!reader) return invalid();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      size += value?.length ?? 0;
      if (size > maxBytes) return invalid();
      text += decoder.decode(value, { stream: !done });
      if (type === "application/json") {
        if (done) return fields(parseJson(text));
        continue;
      }
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(text))) {
        const frame = text.slice(0, boundary.index);
        text = text.slice(boundary.index + boundary[0].length);
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (!data) continue;
        const message = fields(parseJson(data));
        if (message.id === id) return message;
      }
      if (done) return invalid();
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Only project public fields from the selected research tool. Missing metrics stay absent.
function publicText(
  value: unknown,
  max: number,
  key: string,
): string | undefined {
  if (typeof value !== "string" || value.includes(key)) return;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
  return cleaned || undefined;
}
function projectRow(
  kind: CreatorResearchKind,
  row: Fields,
  key: string,
): CreatorResearchItem | null {
  const item: CreatorResearchItem = { title: "" };
  function metric(name: string, label: string, unit?: string) {
    const value = row[name];
    if (typeof value === "number" && Number.isFinite(value)) {
      (item.metrics ??= []).push({ label, value, ...(unit ? { unit } : {}) });
    }
  }
  if (kind === "keywords") {
    item.title = publicText(row.keyword, 200, key) ?? "";
    metric("monthlySearches", "Запросы в месяц (оценка)");
    metric("searchVolume", "Объём поиска vidIQ");
    metric("volumeScore", "Балл объёма поиска");
    metric("competition", "Конкуренция vidIQ");
    metric("overallScore", "Общий балл vidIQ");
  } else if (kind === "competitors") {
    item.title = publicText(row.channelTitle, 200, key) ?? "";
    item.detail = publicText(row.niches, 450, key);
    if (
      typeof row.channelId === "string" &&
      /^UC[\w-]{22}$/.test(row.channelId)
    )
      item.url = `https://www.youtube.com/channel/${row.channelId}`;
    metric("subscriberCount", "Подписчики");
    metric("avgViews", "Средние просмотры");
    metric("viewCount", "Просмотры канала");
  } else {
    item.title = publicText(row.videoTitle ?? row.title, 200, key) ?? "";
    item.detail = publicText(row.channelTitle, 450, key);
    if (typeof row.videoId === "string" && /^[\w-]{11}$/.test(row.videoId))
      item.url = `https://www.youtube.com/watch?v=${row.videoId}`;
    metric("viewCount", "Просмотры");
    metric("recentVph", "Просмотры за последний измеренный час");
    metric("vph", "Средние просмотры в час");
    if (kind === "ideas") {
      metric("breakoutScore", "Относительно типичного ролика", "×");
      if (row.breakoutScore == null)
        metric("outlierScore", "Относительно типичного ролика", "×");
    }
  }
  return item.title ? item : null;
}

function projectItems(
  kind: CreatorResearchKind,
  data: Fields,
  key: string,
): CreatorResearchItem[] | undefined {
  const collections = {
    trends: ["videos"],
    competitors: ["similarChannels"],
    ideas: ["outliers", "videos", "results"],
    keywords: ["keywords", "relatedKeywords", "related", "results"],
  }[kind];
  const rows: unknown[] = [];
  if (
    kind === "keywords" &&
    (typeof data.keyword === "string" || fields(data.keyword).keyword)
  )
    rows.push(typeof data.keyword === "string" ? data : data.keyword);
  const collection = collections.find((name) => Array.isArray(data[name]));
  if (collection) rows.push(...(data[collection] as unknown[]).slice(0, limit));
  if (!collection && !rows.length) return;
  const items = rows
    .map((row) => projectRow(kind, fields(row), key))
    .filter((item): item is CreatorResearchItem => item !== null);
  if (rows.length && !items.length) return invalid();
  return items.slice(0, limit);
}

function providerError(result: Fields): ErrorCode {
  // Inspect diagnostic strings only for classification, never return them.
  const diagnostic = JSON.stringify(result).slice(0, 8000);
  if (
    /insufficient[_\s-]*credits|credit[s ]*exhausted|not enough credits|payment_required/i.test(
      diagnostic,
    )
  )
    return "provider_quota";
  if (/rate[_\s-]*limit|too many requests/i.test(diagnostic))
    return "provider_rate_limit";
  if (
    /unauthori[sz]ed|invalid[_\s-]*(?:api[_\s-]*)?key|forbidden/i.test(
      diagnostic,
    )
  )
    return "provider_auth";
  return "provider_unavailable";
}

function projectResult(kind: CreatorResearchKind, result: Fields, key: string) {
  const content = Array.isArray(result.content)
    ? result.content.map(fields)
    : [];
  const texts = content
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string);
  const payloads = [
    fields(result.structuredContent),
    ...texts
      .filter((text) => text.trimStart().startsWith("{"))
      .map((text) => fields(parseJson(text))),
  ];
  const used = fields(
    payloads.find((payload) => fields(payload._credits).used != null)
      ?._credits ?? result._credits,
  ).used;
  const creditsUsed =
    typeof used === "number" && Number.isSafeInteger(used) && used >= 0
      ? used
      : null;
  if (result.isError)
    throw new VidiqMcpError(providerError(result), true, creditsUsed);
  for (const payload of payloads) {
    if (payload.status === "verification_required")
      throw new VidiqMcpError("provider_auth", true, creditsUsed);
    if (
      payload.error ||
      payload.success === false ||
      payload.status === "error"
    )
      throw new VidiqMcpError(providerError(payload), true, creditsUsed);
  }
  try {
    return { items: publicItems(kind, payloads, texts, key), creditsUsed };
  } catch (error) {
    if (error instanceof VidiqMcpError)
      throw new VidiqMcpError(error.code, true, creditsUsed);
    throw error;
  }
}

function publicItems(
  kind: CreatorResearchKind,
  payloads: Fields[],
  texts: string[],
  key: string,
): CreatorResearchItem[] {
  for (const data of payloads) {
    const items = projectItems(kind, data, key);
    if (items) {
      if (kind === "keywords" && items.length) {
        const notes = texts
          .flatMap((text) => text.split(/\r?\n/))
          .filter((line) => /^Note:/i.test(line))
          .join(" ");
        const detail = publicText(notes, 850, key);
        if (detail) items[0].detail = detail;
      }
      return items;
    }
  }
  // Some tools publish a text report with no output schema. Keep the provider's labels and units
  // intact instead of guessing which values are counts, scores, or rates.
  if (kind === "keywords" || kind === "ideas") {
    const report = texts
      .filter((text) => !text.trimStart().startsWith("{"))
      .join("\n");
    if (
      /^no (?:matching )?(?:results|videos|keywords) found[.!]?$/i.test(
        report.trim(),
      )
    )
      return [];
    if (
      /^\s*(?:error\b|insufficient credits\b|not enough credits\b|unauthorized\b|too many requests\b)/i.test(
        report,
      )
    )
      throw new VidiqMcpError(providerError({ message: report }));
    if (
      !report ||
      report.includes(key) ||
      /authorization:|bearer\s|api[_ -]?key\s*[:=]|traceback|stack trace|^error\b/im.test(
        report,
      )
    )
      return invalid();
    const lines = report
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim());
    const items: CreatorResearchItem[] = [];
    for (let i = 0; i < lines.length && items.length < limit; ) {
      let section = lines[i++];
      while (i < lines.length && section.length + lines[i].length < 850)
        section += "\n" + lines[i++];
      items.push({
        presentation: "report_excerpt",
        title:
          kind === "keywords"
            ? "Отчёт vidIQ о запросах"
            : "Публичные примеры vidIQ",
        detail: section
          .slice(0, 850)
          .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " "),
      });
    }
    if (items.length) return items;
  }
  return invalid();
}

/** One bounded read on the fixed vidIQ endpoint. Never retry a potentially billable call. */
export async function runVidiqResearch(
  apiKey: string,
  kind: CreatorResearchKind,
  query: string,
  fetchImpl: typeof fetch = fetch,
) {
  if (!/^[\x21-\x7e]{1,4096}$/.test(apiKey))
    throw new VidiqMcpError("provider_auth");
  const call = researchCall(kind, query);
  const signal = AbortSignal.timeout(15_000);
  const headers = new Headers({
    authorization: `Bearer ${apiKey}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });
  let nextId = 0;
  let mayHaveSpent = false;
  async function rpc(method: string, params: Fields): Promise<Fields> {
    const id = ++nextId;
    const notification = method === "notifications/initialized";
    const response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      signal,
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(notification ? {} : { id }),
        method,
        params,
      }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const code =
        response.status === 401 || response.status === 403
          ? "provider_auth"
          : response.status === 402
            ? "provider_quota"
            : response.status === 429
              ? "provider_rate_limit"
              : "provider_unavailable";
      throw new VidiqMcpError(code);
    }
    if (notification) {
      void response.body?.cancel().catch(() => {});
      return {};
    }
    const message = await readRpc(
      response,
      id,
      method === "tools/list" ? 2_097_152 : 262_144,
    );
    if (message.jsonrpc !== "2.0" || message.id !== id) return invalid();
    if (message.error)
      throw new VidiqMcpError(providerError(fields(message.error)));
    if (method === "initialize") {
      const session = response.headers.get("mcp-session-id");
      if (session && !/^[\x21-\x7e]{1,512}$/.test(session)) return invalid();
      if (session) headers.set("mcp-session-id", session);
    }
    return fields(message.result);
  }
  try {
    const handshake = await rpc("initialize", {
      protocolVersion: protocol,
      capabilities: {},
      clientInfo: { name: "lifeos-creator", version: "1" },
    });
    if (
      handshake.protocolVersion !== protocol ||
      !fields(handshake.capabilities).tools
    )
      throw new VidiqMcpError("tool_unavailable");
    headers.set("mcp-protocol-version", protocol);
    await rpc("notifications/initialized", {});
    let cursor: string | undefined;
    for (let page = 0; page < 8; page++) {
      const list = await rpc("tools/list", cursor ? { cursor } : {});
      if (!Array.isArray(list.tools)) return invalid();
      const tool = list.tools
        .map(fields)
        .find((tool) => tool.name === call.name);
      if (tool) {
        const cost =
          typeof tool.description === "string" &&
          /\bCost:\s*(\d+)\s+credit(?:\(s\)|s)?\s+per call\b/i.exec(
            tool.description,
          );
        if (!cost || Number(cost[1]) !== VIDIQ_RESEARCH_COST)
          throw new VidiqMcpError("tool_unavailable");
        mayHaveSpent = true;
        return projectResult(kind, await rpc("tools/call", call), apiKey);
      }
      if (
        typeof list.nextCursor !== "string" ||
        !list.nextCursor ||
        list.nextCursor.length > 2048
      )
        break;
      cursor = list.nextCursor;
    }
    throw new VidiqMcpError("tool_unavailable");
  } catch (error) {
    const code = signal.aborted
      ? "provider_timeout"
      : error instanceof VidiqMcpError
        ? error.code
        : "provider_unavailable";
    throw new VidiqMcpError(
      code,
      mayHaveSpent,
      error instanceof VidiqMcpError ? error.creditsUsed : null,
    );
  } finally {
    if (headers.has("mcp-session-id") && !signal.aborted)
      void fetchImpl(endpoint, {
        method: "DELETE",
        redirect: "error",
        signal,
        headers,
      })
        .then((response) => response.body?.cancel())
        .catch(() => {});
  }
}
