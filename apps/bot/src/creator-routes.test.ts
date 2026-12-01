import { describe, expect, it, vi } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleCreatorRoute } from "./creator-routes.js";
const context = { userId: "test-owner", readJsonBody: vi.fn() };
describe("creator routes", () => {
  it("serves an uncached read-only capability projection", async () => {
    const writeJson = vi.fn();
    const setHeader = vi.fn();
    expect(
      await handleCreatorRoute({
        ...context,
        request: { method: "GET" } as IncomingMessage,
        response: { setHeader } as unknown as ServerResponse,
        pathname: "/api/tma/creator/capabilities",
        writeJson,
      }),
    ).toBe(true);
    expect(setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(writeJson.mock.calls[0][1]).toBe(200);
    expect(writeJson.mock.calls[0][2].data.sponsorship.sendingEnabled).toBe(
      false,
    );
  });
  it("exposes no OAuth connection, inbox mutation or send operation", async () => {
    for (const path of ["/api/tma/creator/send", "/api/tma/creator/connect"]) {
      const writeJson = vi.fn();
      await handleCreatorRoute({
        ...context,
        request: { method: "POST" } as IncomingMessage,
        response: { setHeader: vi.fn() } as unknown as ServerResponse,
        pathname: path,
        writeJson,
      });
      expect(writeJson.mock.calls[0][1]).toBe(404);
    }
    const writeJson = vi.fn();
    await handleCreatorRoute({
      ...context,
      request: { method: "POST" } as IncomingMessage,
      response: { setHeader: vi.fn() } as unknown as ServerResponse,
      pathname: "/api/tma/creator/capabilities",
      writeJson,
    });
    expect(writeJson.mock.calls[0][1]).toBe(405);
  });
  it("requires an explicit POST and rejects client-supplied identity / method names", async () => {
    const research = vi.fn();
    const service = { research, capabilities: vi.fn() };
    const writeJson = vi.fn();
    const args = {
      ...context,
      service,
      writeJson,
      response: { setHeader: vi.fn() } as unknown as ServerResponse,
      pathname: "/api/tma/creator/research",
    };
    await handleCreatorRoute({
      ...args,
      request: { method: "GET" } as IncomingMessage,
    });
    expect(writeJson.mock.lastCall?.[1]).toBe(405);
    await handleCreatorRoute({
      ...args,
      request: { method: "POST" } as IncomingMessage,
      readJsonBody: async () => ({
        kind: "ideas",
        query: "journal",
        userId: "a",
        method: "tools/call",
      }),
    });
    expect(writeJson.mock.lastCall?.[1]).toBe(400);
    expect(research).not.toHaveBeenCalled();
  });
});
