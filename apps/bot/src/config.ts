import { validateBotSecurity } from "./security-config.js";
import { integerEnv, optionalEnv, type EnvSource } from "@lifeos/core";
import { readLocalVoiceConfig, type LocalVoiceConfig } from "./telegram/local-voice.js";

export interface BotConfig {
  agataGrantFile?: string;
  voice?: LocalVoiceConfig;
  nodeEnv: string;
  corsAllowedOrigins: string[];
  host: string;
  port: number;
  telegramBotToken?: string;
  telegramWebhookPath: string;
  telegramWebhookSecret?: string;
  telegramWebAppUrl?: string;
  tmaUrl?: string;
  tmaStaticDir?: string;
  /** @deprecated Static ingest secrets are no longer accepted by the server. */
  lifeosIngestSecret?: string;
  lifeosHealthIngestJwtSecret?: string;
  /** @deprecated Static ingest secrets are no longer accepted by the server. */
  allowLegacyHealthIngestSecret: false;
  lifeosDefaultUserId?: string;
  lifeosDefaultTelegramUserId?: number;
  lifeosAdminTelegramIds: number[];
  lifeosSignupMode: "pending_approval";
  allowUnsafeTmaDevAuth: boolean;
  openRouterApiKey?: string;
  financeAiModel?: string;
  financeAiEnabled: boolean;
  academicNotificationsEnabled: boolean;
  googleOAuthClientId?: string;
  googleOAuthClientSecret?: string;
  googleOAuthRedirectUri?: string;
  googleOAuthStateSecret?: string;
  webDashboardUrl?: string;
  webSessionSecret?: string;
  syncthingApiUrl?: string;
  syncthingApiKey?: string;
  syncthingServerDeviceId?: string;
}

export function telegramIdListEnv(source: EnvSource, name: string): number[] {
  const value = optionalEnv(source, name);

  if (!value) {
    return [];
  }

  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const parsed = Number(item);

      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error(`${name} must contain comma-separated Telegram ids`);
      }

      return parsed;
    });
}

function signupModeEnv(source: EnvSource): "pending_approval" {
  const value = optionalEnv(source, "LIFEOS_SIGNUP_MODE", "pending_approval");

  if (value !== "pending_approval") {
    throw new Error("LIFEOS_SIGNUP_MODE must be pending_approval");
  }

  return value;
}

function booleanEnv(
  source: EnvSource,
  name: string,
  fallback = false,
): boolean {
  const value = optionalEnv(source, name);

  if (value === undefined) {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

export function loadBotConfig(source: EnvSource = process.env): BotConfig {
  const nodeEnv =
    optionalEnv(source, "NODE_ENV", "development") ?? "development";
  const allowUnsafeTmaDevAuth = booleanEnv(
    source,
    "ALLOW_UNSAFE_TMA_DEV_AUTH",
    false,
  );

  // Whitespace-only absence fails closed; non-empty secrets are checked verbatim.
  const telegramWebhookSecret = source.TELEGRAM_WEBHOOK_SECRET || undefined;
  validateBotSecurity({ nodeEnv, telegramWebhookSecret, allowUnsafeTmaDevAuth });

  return {
    voice: readLocalVoiceConfig(source),
    agataGrantFile: optionalEnv(source, "LIFEOS_AGATA_GRANT_FILE"),
    nodeEnv,
    academicNotificationsEnabled: booleanEnv(source, "LIFEOS_ACADEMIC_NOTIFICATIONS_ENABLED", false),
    corsAllowedOrigins: (optionalEnv(source, "LIFEOS_CORS_ALLOWED_ORIGINS") ?? "").split(",").map(value => value.trim()).filter(Boolean),
    host: optionalEnv(source, "HOST", "0.0.0.0") ?? "0.0.0.0",
    port: integerEnv(source, "PORT", 3000),
    telegramBotToken: optionalEnv(source, "TELEGRAM_BOT_TOKEN"),
    telegramWebhookPath:
      optionalEnv(source, "TELEGRAM_WEBHOOK_PATH", "/telegram/webhook") ??
      "/telegram/webhook",
    telegramWebhookSecret,
    telegramWebAppUrl: optionalEnv(source, "TELEGRAM_WEBAPP_URL"),
    tmaUrl:
      optionalEnv(source, "TMA_URL") ??
      optionalEnv(source, "TMA_APP_URL") ??
      optionalEnv(source, "TELEGRAM_WEBAPP_URL"),
    tmaStaticDir: optionalEnv(source, "TMA_STATIC_DIR"),
    lifeosIngestSecret: undefined,
    lifeosHealthIngestJwtSecret: optionalEnv(
      source,
      "LIFEOS_HEALTH_INGEST_JWT_SECRET",
    ),
    allowLegacyHealthIngestSecret: false,
    lifeosDefaultUserId: optionalEnv(source, "LIFEOS_DEFAULT_USER_ID"),
    lifeosDefaultTelegramUserId: optionalEnv(
      source,
      "LIFEOS_DEFAULT_TELEGRAM_USER_ID",
    )
      ? integerEnv(source, "LIFEOS_DEFAULT_TELEGRAM_USER_ID", 0)
      : undefined,
    lifeosAdminTelegramIds: telegramIdListEnv(
      source,
      "LIFEOS_ADMIN_TELEGRAM_IDS",
    ),
    lifeosSignupMode: signupModeEnv(source),
    allowUnsafeTmaDevAuth,
    openRouterApiKey: optionalEnv(source, "OPENROUTER_API_KEY"),
    financeAiModel: optionalEnv(source, "FINANCE_AI_MODEL"),
    financeAiEnabled: booleanEnv(source, "FINANCE_AI_ENABLED", false),
    googleOAuthClientId: optionalEnv(source, "GOOGLE_OAUTH_CLIENT_ID"),
    googleOAuthClientSecret: optionalEnv(source, "GOOGLE_OAUTH_CLIENT_SECRET"),
    googleOAuthRedirectUri: optionalEnv(source, "GOOGLE_OAUTH_REDIRECT_URI"),
    googleOAuthStateSecret: optionalEnv(source, "GOOGLE_OAUTH_STATE_SECRET"),
    webDashboardUrl:
      optionalEnv(source, "LIFEOS_WEB_URL") ?? optionalEnv(source, "WEB_DASHBOARD_URL"),
    webSessionSecret: optionalEnv(source, "LIFEOS_WEB_SESSION_SECRET"),
    syncthingApiUrl: optionalEnv(source, "SYNCTHING_API_URL"),
    syncthingApiKey: optionalEnv(source, "SYNCTHING_API_KEY"),
    syncthingServerDeviceId: optionalEnv(source, "SYNCTHING_SERVER_DEVICE_ID"),
  };
}
