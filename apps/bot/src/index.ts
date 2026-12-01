import {
  createAiBudgetStore,
  createAiRouterSettingsStore,
  createCreatorResearchStore,
} from "@lifeos/db";
import { createCreatorResearchService } from "./creator-research.js";
import { createAiModelRouter } from "./ai-model-router.js";
import { createAiGovernor } from "./ai-governor.js";
import { loadBotConfig } from "./config.js";
import { createBotDependencies } from "./dependencies.js";
import { createBotServer } from "./server.js";
import { TelegramHttpClient } from "./telegram/client.js";

const config = loadBotConfig();
// Set by the reviewed deployment; expose only a complete commit SHA in health.
const releaseSha = process.env.LIFEOS_RELEASE_SHA?.trim();
const dependencies = createBotDependencies();
const aiGovernor = createAiGovernor({
  store: dependencies.supabase
    ? createAiBudgetStore(dependencies.supabase)
    : undefined,
});
const telegram = config.telegramBotToken
  ? new TelegramHttpClient(config.telegramBotToken)
  : undefined;
const aiRouter = createAiModelRouter({
  governor: aiGovernor,
  settings: dependencies.supabase
    ? createAiRouterSettingsStore(dependencies.supabase)
    : undefined,
});
const server = createBotServer({
  creatorResearch: createCreatorResearchService({
    store: dependencies.supabase
      ? createCreatorResearchStore(dependencies.supabase)
      : undefined,
  }),
  version:
    releaseSha && /^[a-f0-9]{40}$/i.test(releaseSha) ? releaseSha : undefined,
  aiGovernor,
  aiRouter,
  config,
  store: dependencies.store,
  telegram,
  dependencies: {
    supabaseConfigured: Boolean(dependencies.supabase),
    telegramConfigured: Boolean(telegram),
  },
});

server.listen(config.port, config.host, () => {
  console.info(
    `lifeos bot backend listening on http://${config.host}:${config.port}`,
  );

  if (dependencies.store?.syncFinanceExchangeRates) {
    const syncRates = () => {
      void dependencies
        .store!.syncFinanceExchangeRates()
        .then((count) => {
          if (count > 0) {
            console.info(`[finance] synced ${count} exchange rate quotes`);
          }
        })
        .catch((error: unknown) => {
          // Note: syncFinanceExchangeRates() currently catches all its own
          // errors internally and always resolves (never rejects), so this
          // branch is presently unreachable. Kept as defense-in-depth in
          // case that internal handling ever changes.
          console.error("[finance] exchange rate sync failed", {
            errorType: error instanceof Error ? error.name : typeof error,
            errorMessage:
              error instanceof Error ? error.message : String(error),
          });
        });
    };

    syncRates();
    setInterval(syncRates, 24 * 60 * 60 * 1000);
  }
});

// Cancellation must precede shutdown so optional provider calls cannot outlive the service.
server.on("close", () => aiGovernor.shutdown());
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => {
    aiGovernor.shutdown();
    server.close(() => process.exit(0));
    const shutdownTimer = setTimeout(() => process.exit(0), 5000);
    shutdownTimer.unref();
  });
