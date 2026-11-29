import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { LifeOSStore } from "@lifeos/db";
import { loadStudyPlannerWorkspace } from "./study-planner-context.js";
import {
  record as object,
  uuidPattern as uuid,
  validPlanSnapshot,
} from "./ecosystem-plan.js";

const fields: Record<string, string[]> = {
  "study.plan.updated": [],
  "lesson.completed": [],
  "session.recorded": ["actualMinutes", "timeZone", "localDate"],
  "quiz.graded": ["correct", "total"],
  "study.recommended": ["dueCards"],
};
const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const text = (v: unknown, max: number) =>
  typeof v === "string" && v.length > 0 && v.length <= max;
const count = (v: unknown, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

export function validStudyEvent(v: unknown): boolean {
  if (
    !object(v) ||
    Object.keys(v).sort().join() !== "id,kind,occurredAt,payload,schema" ||
    v.schema !== "ecosystem.study-event.v1" ||
    typeof v.id !== "string" ||
    !/^[a-zA-Z0-9._:-]{1,160}$/.test(v.id) ||
    typeof v.kind !== "string" ||
    !Object.hasOwn(fields, v.kind) ||
    !object(v.payload) ||
    typeof v.occurredAt !== "string" ||
    !/(Z|[+-]\d\d:\d\d)$/.test(v.occurredAt) ||
    !Number.isFinite(Date.parse(v.occurredAt))
  )
    return false;
  const p = v.payload;
  if (v.kind === "study.plan.updated") return validPlanSnapshot(p);
  if (
    Object.keys(p).sort().join() !==
      ["courseId", "lessonId", "title", ...fields[v.kind]].sort().join() ||
    !text(p.courseId, 120) ||
    !text(p.lessonId, 120) ||
    !text(p.title, 300)
  )
    return false;
  if (v.kind === "quiz.graded")
    return (
      count(p.correct, 1000) &&
      count(p.total, 1000) &&
      Number(p.total) > 0 &&
      Number(p.correct) <= Number(p.total)
    );
  if (v.kind === "study.recommended") return count(p.dueCards, 1000000);
  if (v.kind === "session.recorded") {
    if (
      !count(p.actualMinutes, 1440) ||
      !text(p.timeZone, 100) ||
      typeof p.localDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(p.localDate)
    )
      return false;
    try {
      return (
        new Intl.DateTimeFormat("sv-SE", {
          timeZone: String(p.timeZone),
        }).format(new Date(v.occurredAt)) === p.localDate
      );
    } catch {
      return false;
    }
  }
  return true;
}

type ReadBody = (r: IncomingMessage, limit?: number) => Promise<unknown>;
type Reply = (r: ServerResponse, status: number, body: unknown) => void;
export async function ecosystemRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  store: LifeOSStore | undefined,
  read: ReadBody,
  reply: Reply,
  owner?: string,
) {
  const prefix = owner ? "/api/tma/ecosystem/" : "/api/ecosystem/v1/";
  if (!url.pathname.startsWith(prefix)) return false;
  res.setHeader("Cache-Control", "no-store");
  const done = (code: number, body: unknown) => {
    reply(res, code, body);
    return true;
  };
  if (!store?.ecosystemBridge)
    return done(503, { error: "ecosystem_unavailable" });
  const parts = url.pathname.slice(prefix.length).split("/");
  if (parts.length !== (owner ? 2 : 1) || url.search)
    return done(404, { error: "not_found" });
  const op = parts[parts.length - 1];
  const installation = owner
    ? parts[0]
    : req.headers["x-ecosystem-installation"];
  if (typeof installation !== "string" || !uuid.test(installation))
    return done(400, { error: "installation_required" });
  const call = (operation: string, digest: string, data: unknown = null) =>
    store.ecosystemBridge!(operation, installation, owner ?? "", digest, data);
  if (owner) {
    if (op === "summary" && req.method === "GET")
      return done(200, {
        events: await call("summary", ""),
        connection: await call("status", ""),
      });
    if (op === "grant" && req.method === "DELETE")
      return done(200, { revoked: await call("revoke", "") });
    if (op !== "grant" || req.method !== "POST")
      return done(404, { error: "not_found" });
    const body = await read(req, 1024);
    if (
      !object(body) ||
      Object.keys(body).length !== 1 ||
      body.confirm !== true
    )
      return done(400, { error: "confirmation_required" });
    const token = randomBytes(32).toString("base64url");
    const receiver = await call("issue", hash(token));
    return receiver
      ? done(200, { installation, receiver, token })
      : done(409, { error: "installation_already_linked" });
  }
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
    req.headers.authorization ?? "",
  )?.[1];
  if (!token) return done(401, { error: "grant_required" });
  if (op === "binding" && req.method === "GET") {
    const link = await call("binding", hash(token));
    if (!object(link) || typeof link.ownerId !== "string")
      return done(401, { error: "invalid_grant" });
    const profile = await store.resolveUserById(link.ownerId);
    if (profile?.status !== "active")
      return done(401, { error: "invalid_grant" });
    const workspace = await loadStudyPlannerWorkspace(store, profile);
    const today = workspace.days.find((day) => day.date === workspace.date);
    const summary = today
      ? "Учебных блоков сегодня: " +
        today.blocks.length +
        ", запланировано " +
        today.plannedMinutes +
        " мин."
      : "На сегодня нет учебных блоков.";
    return done(200, {
      schema: "lifeos.ecosystem.binding.v1",
      installation,
      receiver: link.receiver,
      plannerSnapshots: workspace.ecosystemPlannerAvailable,
      asOf: workspace.generatedAt,
      plan:
        workspace.date +
        " (" +
        profile.timezone +
        "). " +
        summary +
        (workspace.warnings.length
          ? " Проверьте предупреждения в LifeOS."
          : ""),
    });
  }
  if (op === "events" && req.method === "POST") {
    const event = await read(req, 8192);
    if (!validStudyEvent(event) || !object(event))
      return done(400, { error: "invalid_study_event" });
    const ack = await call("event", hash(token), event);
    if (!object(ack)) return done(401, { error: "invalid_grant" });
    if (ack.status === "conflict")
      return done(409, { error: "event_id_reused" });
    if (
      !["stored", "duplicate"].includes(String(ack.status)) ||
      typeof ack.receiver !== "string" ||
      !uuid.test(ack.receiver)
    )
      return done(503, { error: "storage_receipt_unavailable" });
    return done(200, {
      ...ack,
      id: event.id,
      installation,
      schema: "lifeos.ecosystem.receipt.v1",
    });
  }
  return done(404, { error: "not_found" });
}
