import type { IncomingMessage, ServerResponse } from "node:http";
import {
  creatorCapabilities,
  CreatorInputError,
  parseCreatorResearchInput,
} from "../../../packages/core/src/creator.js";
import {
  CreatorResearchError,
  type CreatorResearchService,
} from "./creator-research.js";
/** The bot calls this only after authenticating an active LifeOS profile. */
export async function handleCreatorRoute({
  request,
  response,
  pathname,
  userId,
  service,
  readJsonBody,
  writeJson,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  pathname: string;
  userId: string;
  service?: CreatorResearchService;
  readJsonBody: (
    request: IncomingMessage,
    maxBytes?: number,
  ) => Promise<unknown>;
  writeJson: (response: ServerResponse, code: number, body: unknown) => void;
}): Promise<boolean> {
  if (!pathname.startsWith("/api/tma/creator/")) return false;
  response.setHeader("Cache-Control", "no-store");
  const research = pathname === "/api/tma/creator/research";
  if (!research && pathname !== "/api/tma/creator/capabilities") {
    writeJson(response, 404, { error: "not_found" });
    return true;
  }
  const allowedMethod = research ? "POST" : "GET";
  if (request.method !== allowedMethod) {
    response.setHeader("Allow", allowedMethod);
    writeJson(response, 405, { error: "method_not_allowed" });
    return true;
  }
  if (!research) {
    writeJson(response, 200, {
      data: service?.capabilities(userId) ?? creatorCapabilities(),
    });
    return true;
  }
  try {
    if (!service) throw new CreatorResearchError("vidiq_not_configured");
    const input = parseCreatorResearchInput(await readJsonBody(request, 2048));
    writeJson(response, 200, { data: await service.research(userId, input) });
  } catch (error) {
    if (error instanceof CreatorInputError)
      writeJson(response, 400, { error: "invalid_input" });
    else if (error instanceof CreatorResearchError)
      writeJson(response, error.status, { error: error.code });
    else throw error; // Preserve the shared handler for malformed / oversized HTTP bodies.
  }
  return true;
}
