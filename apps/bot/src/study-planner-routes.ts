import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  parseStudyPlannerMutation,
  StudyPlannerValidationError,
  StudyPlannerInputError,
} from "@lifeos/core";
import {
  StudyPlannerConflictError,
  type LifeOSStore,
  type TelegramUserRecord,
} from "@lifeos/db";
import {
  applyStudyPlannerMutation,
  loadStudyPlannerWorkspace,
  StudyPlannerOwnershipError,
} from "./study-planner-context.js";

type Writer = (response: ServerResponse, status: number, body: unknown) => void;
const PREFIX = "/api/tma/study/planner";
export const STUDY_PLAN_READ_PATH = "/api/integrations/agata/study-plan";
export const studyTokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

function errorResponse(
  error: unknown,
  response: ServerResponse,
  writeJson: Writer,
) {
  if (
    error instanceof StudyPlannerValidationError ||
    error instanceof StudyPlannerInputError ||
    error instanceof SyntaxError
  )
    writeJson(response, 400, { error: "study_planner_invalid_input" });
  else if (error instanceof StudyPlannerConflictError)
    writeJson(response, 409, {
      error: "study_planner_conflict",
      message:
        "План изменился на другом устройстве. Обнови данные и повтори сохранение.",
    });
  else if (error instanceof StudyPlannerOwnershipError)
    writeJson(response, 404, { error: "study_planner_item_unavailable" });
  else writeJson(response, 503, { error: "study_planner_unavailable" });
}
/** This route is invoked only after active-profile TMA/web-session authentication. */
export async function handleStudyPlannerRoute({
  request,
  response,
  url,
  user,
  store,
  readJsonBody,
  writeJson,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  user: TelegramUserRecord;
  store: LifeOSStore;
  readJsonBody: (
    request: IncomingMessage,
    maxBytes?: number,
  ) => Promise<unknown>;
  writeJson: Writer;
}): Promise<boolean> {
  if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + "/"))
    return false;
  response.setHeader("Cache-Control", "no-store");
  if (url.search) {
    writeJson(response, 400, { error: "study_planner_invalid_input" });
    return true;
  }
  const connection = url.pathname === PREFIX + "/connection";
  if (url.pathname !== PREFIX && !connection) {
    writeJson(response, 404, { error: "not_found" });
    return true;
  }
  const methods = connection ? ["POST", "DELETE"] : ["GET", "PUT"];
  if (!methods.includes(request.method ?? "")) {
    response.setHeader("Allow", methods.join(", "));
    writeJson(response, 405, { error: "method_not_allowed" });
    return true;
  }
  if (!store.studyPlanner) {
    writeJson(response, 503, { error: "study_planner_unavailable" });
    return true;
  }
  try {
    if (connection) {
      const now = new Date();
      if (request.method === "DELETE") {
        await store.studyPlanner.revokeCredential(
          user.userId,
          now.toISOString(),
        );
        writeJson(response, 200, { data: { revoked: true } });
      } else {
        const body = await readJsonBody(request, 1024);
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).length
        )
          throw new StudyPlannerValidationError();
        const token = "lsp_" + randomBytes(32).toString("base64url");
        const expiresAt = new Date(now.getTime() + 30 * 86400000).toISOString();
        await store.studyPlanner.issueCredential(
          user.userId,
          studyTokenHash(token),
          expiresAt,
          now.toISOString(),
        );
        writeJson(response, 200, {
          data: { token, expiresAt, scope: "study_plan:read" },
        });
      }
    } else {
      if (request.method === "PUT")
        await applyStudyPlannerMutation(
          store,
          user,
          parseStudyPlannerMutation(await readJsonBody(request, 512 * 1024)),
        );
      writeJson(response, 200, {
        data: await loadStudyPlannerWorkspace(store, user),
      });
    }
  } catch (error) {
    errorResponse(error, response, writeJson);
  }
  return true;
}

/** A separate, read-only trust boundary. Never falls back to Telegram/web auth. */
export async function handleStudyPlannerReadRoute({
  request,
  response,
  url,
  store,
  writeJson,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  store?: LifeOSStore;
  writeJson: Writer;
}): Promise<boolean> {
  if (url.pathname !== STUDY_PLAN_READ_PATH) return false;
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    writeJson(response, 405, { error: "method_not_allowed" });
    return true;
  }
  if (url.search) {
    writeJson(response, 400, { error: "study_planner_invalid_input" });
    return true;
  }
  const header = request.headers.authorization;
  const match =
    typeof header === "string"
      ? /^Bearer (lsp_[A-Za-z0-9_-]{43})$/u.exec(header)
      : null;
  if (!match) {
    writeJson(response, 401, { error: "study_planner_unauthorized" });
    return true;
  }
  if (!store?.studyPlanner) {
    writeJson(response, 503, { error: "study_planner_unavailable" });
    return true;
  }
  try {
    const owner = await store.studyPlanner.resolveCredential(
      studyTokenHash(match[1]),
      new Date().toISOString(),
    );
    if (!owner) {
      writeJson(response, 401, { error: "study_planner_unauthorized" });
      return true;
    }
    const user = await store.resolveUserById(owner);
    if (!user || user.status !== "active") {
      writeJson(response, 403, { error: "study_planner_forbidden" });
      return true;
    }
    const workspace = await loadStudyPlannerWorkspace(store, user);
    const { state: _, courses: _courses, ...projection } = workspace;
    writeJson(response, 200, { data: projection });
  } catch (error) {
    errorResponse(error, response, writeJson);
  }
  return true;
}
