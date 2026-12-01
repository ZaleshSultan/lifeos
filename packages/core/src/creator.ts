export const CREATOR_RESEARCH_CREDITS = 5;
export type CreatorResearchKind =
  | "trends"
  | "keywords"
  | "competitors"
  | "ideas";
export interface CreatorResearchInput {
  kind: CreatorResearchKind;
  query: string;
}
export interface CreatorResearchItem {
  title: string;
  presentation?: "report_excerpt";
  detail?: string;
  url?: string;
  metrics?: Array<{ label: string; value: number; unit?: string }>;
}
export interface CreatorResearchResult extends CreatorResearchInput {
  source: "vidiq_public";
  fetchedAt: string;
  expiresAt: string;
  cached: boolean;
  items: CreatorResearchItem[];
  /** Credits reported for this request. A missing provider receipt stays unknown. */
  creditsUsed: number | null;
}

/** Public research and owner-authorized YouTube reporting have separate access boundaries. */
export interface CreatorCapabilities {
  version: 1;
  vidiq: {
    state: "configured" | "not_configured";
    creditsPerRequest: number;
    dailyLimit: number;
  };
  youtube: {
    enabled: false;
    connected: false;
    state: "authorization_required";
    metrics: null;
    requiredReadScopes: string[];
  };
  sponsorship: {
    enabled: false;
    connected: false;
    state: "designated_account_authorization_required";
    inbox: null;
    sendingEnabled: false;
    draftDestination: "local_review_only";
  };
  availableLocalActions: readonly ["documentary_plan", "reply_question_draft"];
}
export function creatorCapabilities(
  vidiq: CreatorCapabilities["vidiq"] = {
    state: "not_configured",
    creditsPerRequest: CREATOR_RESEARCH_CREDITS,
    dailyLimit: 0,
  },
): CreatorCapabilities {
  return {
    version: 1,
    vidiq,
    youtube: {
      enabled: false,
      connected: false,
      state: "authorization_required",
      metrics: null,
      requiredReadScopes: [
        "https://www.googleapis.com/auth/youtube.readonly",
        "https://www.googleapis.com/auth/yt-analytics.readonly",
      ],
    },
    sponsorship: {
      enabled: false,
      connected: false,
      state: "designated_account_authorization_required",
      inbox: null,
      sendingEnabled: false,
      draftDestination: "local_review_only",
    },
    availableLocalActions: ["documentary_plan", "reply_question_draft"],
  };
}
export class CreatorInputError extends Error {}
export function parseCreatorResearchInput(
  value: unknown,
): CreatorResearchInput {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new CreatorInputError("Invalid research input");
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some((key) => key !== "kind" && key !== "query") ||
    (input.kind !== "keywords" &&
      input.kind !== "trends" &&
      input.kind !== "competitors" &&
      input.kind !== "ideas") ||
    typeof input.query !== "string" ||
    input.query.length > 512 ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(input.query)
  )
    throw new CreatorInputError("Invalid research input");
  const query = input.query.normalize("NFKC").trim().replace(/\s+/gu, " ");
  if (!query || query.length > 120)
    throw new CreatorInputError("Invalid research query");
  return { kind: input.kind, query };
}
/** This only prepares local, editable questions. It never reads an inbox or sends a message. */
export function draftSponsorshipQuestions(input: unknown): {
  subject: string;
  body: string;
  sendingEnabled: false;
  generatedBy: "deterministic";
} {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new CreatorInputError("Expected draft fields");
  const values = input as Record<string, unknown>;
  if (
    Object.keys(values).some((key) => !["company", "questions"].includes(key))
  )
    throw new CreatorInputError("Unsupported draft field");
  const string = (name: string, max: number) => {
    const value = values[name] ?? "";
    if (typeof value !== "string" || value.length > max)
      throw new CreatorInputError("Draft field is too long");
    return value.trim();
  };
  const company = string("company", 120).replace(/[\r\n]+/g, " ");
  const questions = string("questions", 2000);
  return {
    subject: company
      ? `Вопросы о предложении · ${company}`
      : "Вопросы о предложении сотрудничества",
    body: [
      "Здравствуйте!",
      "Спасибо за интерес к документальному проекту Ideal Human.",
      "Прежде чем обсуждать сотрудничество, прошу уточнить:",
      "— ожидаемые материалы и форматы;",
      "— сроки и порядок согласования;",
      "— предлагаемый бюджет и условия оплаты;",
      "— права использования материала и требования к маркировке.",
      ...(questions ? ["Дополнительные вопросы:", questions] : []),
      "Условия пока не согласованы. После ознакомления с подробностями смогу вернуться к обсуждению.",
    ].join("\n\n"),
    sendingEnabled: false,
    generatedBy: "deterministic",
  };
}
