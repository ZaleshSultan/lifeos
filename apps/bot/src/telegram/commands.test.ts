import { readFile } from "node:fs/promises";
import type { AssistantBrain } from "../assistant/brain.js";
import * as weather from "../weather.js";
import type { CaptureTelegramPort } from "./capture.js";
import { normalizeFinanceCategory } from "@lifeos/core";
import type {
  HealthIngestPayload,
  HealthMetricsIngestPayload,
  LifeMode,
  LifeModeResolution,
} from "@lifeos/core";
import type {
  BankLineRecord,
  CourseAssessmentItemRecord,
  CreateLifeCaptureInput,
  CreateLifeEntityInput,
  CreateTaskInput,
  CurrentWorkoutSummary,
  DailyLogRecord,
  FinanceReceiptRecord,
  FinanceSummary,
  HealthIngestResult,
  HealthSyncStatusSummary,
  Json,
  LifeEntityRecord,
  LifeOSStore,
  ObsidianSyncStatusSummary,
  ReminderRecord,
  SourceEventRecord,
  SourceRecord,
  StudyCourseRecord,
  SyncRunRecord,
  TaskRecord,
  TelegramProfileRecord,
  TelegramUserRecord,
  TmaAcademicSummary,
  TmaFocusSummary,
  TmaHealthSummary,
  TmaHomeSummary,
  TmaSourcesSummary,
  UpcomingAssignmentDeadlinesResult,
  WorkoutRecord,
} from "@lifeos/db";
import { describe, expect, it, vi } from "vitest";
import {
  formatAssignmentDeadlineItem,
  formatCompletedStatus,
  formatDeadlineDate,
  formatTimeRemaining,
  handleTelegramUpdate,
  splitTelegramMessages,
} from "./commands.js";
import type {
  AnswerCallbackQueryInput,
  SendMessageInput,
  TelegramBotRuntime,
  TelegramUpdate,
} from "./types.js";

type ObsidianSettingsRecord = NonNullable<
  Awaited<ReturnType<LifeOSStore["getUserObsidianSettings"]>>
>;

class FakeStore implements LifeOSStore {
  async issueHealthIngestCredential() { return null; }
  async resolveHealthIngestCredential() { return false; }
  async revokeHealthIngestCredential() {}
  async listHealthIngestCredentials() { return []; }
  async issueWebLoginToken() { return true; }
  async exchangeWebLoginToken() { return null; }
  async resolveWebSession() { return null; }
  async revokeWebSession() {}

  async getLmsConnection() { return {configured:false,state:"not_configured" as const,lastSyncSuccessAt:null,lastSyncAttemptAt:null,lastErrorCategory:null,sessionExpiresAt:null,syncRequestedAt:null,unsupportedFeatures:[]}; }
  async saveLmsSession() { return {configured:false,state:"not_configured" as const,lastSyncSuccessAt:null,lastSyncAttemptAt:null,lastErrorCategory:null,sessionExpiresAt:null,syncRequestedAt:null,unsupportedFeatures:[]}; }
  async deleteLmsSession() { return {configured:false,state:"not_configured" as const,lastSyncSuccessAt:null,lastSyncAttemptAt:null,lastErrorCategory:null,sessionExpiresAt:null,syncRequestedAt:null,unsupportedFeatures:[]}; }
  async requestLmsSync() {}
  async getLmsWork() { return {timezone:"UTC",lastSyncSuccessAt:null,lastSyncAttemptAt:null,stale:true,truncated:false,warnings:[],unsupportedFeatures:[],items:[]}; }
  async addManualStudyWork() {}
  async getPlanningSnapshot() {
    return { tasks: [], events: [], reminders: [], projects: [], courses: [], schedules: [], assessments: [], history: [], truncated: false, historyTruncated: false };
  }
  personalTemplate = vi.fn<LifeOSStore["personalTemplate"]>();
  startPersonalWorkout = vi.fn<LifeOSStore["startPersonalWorkout"]>();
  changePersonalWorkout = vi.fn<LifeOSStore["changePersonalWorkout"]>();
  readonly tasks: CreateTaskInput[] = [];
  readonly captures: CreateLifeCaptureInput[] = [];
  readonly entities: LifeEntityRecord[] = [];
  readonly syncEntityIds: string[] = [];
  readonly syncJobs: Array<Parameters<LifeOSStore["enqueueObsidianSync"]>[0]> =
    [];
  readonly reminders: ReminderRecord[] = [];
  readonly healthMetricPayloads: HealthMetricsIngestPayload[] = [];
  readonly financeTransactions: Array<
    Awaited<ReturnType<LifeOSStore["createFinanceTransaction"]>>
  > = [];
  readonly bankLines: BankLineRecord[] = [];
  readonly receipts: FinanceReceiptRecord[] = [];
  readonly reconciliations: Array<{
    userId: string;
    lineId: string;
    receiptId: string;
  }> = [];
  readonly financeParseRuns: Array<
    Parameters<LifeOSStore["recordFinanceParseRun"]>[0]
  > = [];
  readonly fitnessLogs: Array<Parameters<LifeOSStore["recordFitnessLogs"]>[0]> =
    [];
  readonly monthlyReviews: Array<
    Awaited<ReturnType<LifeOSStore["generateMonthlyReview"]>>
  > = [];
  reminderMode: "chill" | "normal" | "duolingo" | "war" = "normal";
  weatherSettings: Awaited<ReturnType<LifeOSStore["getWeatherSettings"]>> = null;
  allAssessmentItems: CourseAssessmentItemRecord[] = [];
  upcomingAssignmentDeadlines: UpcomingAssignmentDeadlinesResult = {
    upcoming: [],
    overdue: [],
  };
  readonly sources: SourceRecord[] = [
    {
      id: "source-manual",
      userId: "user-1",
      sourceKey: "manual",
      sourceType: "manual",
      displayName: "Manual",
      status: "connected",
      configJson: {},
      lastSyncAt: null,
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    },
  ];
  readonly sourceEvents: SourceEventRecord[] = [
    {
      id: "source-event-1",
      userId: "user-1",
      sourceKey: "manual",
      externalId: "academic:final:test",
      eventType: "academic_event",
      title: "Calculus 2 final",
      description: "Final exam.",
      location: null,
      startsAt: "2026-05-26T09:00:00.000Z",
      endsAt: null,
      dueAt: null,
      status: "active",
      rawJson: {},
      normalizedEntityId: null,
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    },
  ];
  readonly syncRuns: SyncRunRecord[] = [
    {
      id: "sync-run-1",
      userId: "user-1",
      sourceId: "source-manual",
      sourceKey: "manual",
      status: "success",
      startedAt: "2026-05-18T00:00:00.000Z",
      finishedAt: "2026-05-18T00:01:00.000Z",
      recordsSeen: 1,
      recordsCreated: 1,
      recordsUpdated: 0,
      errorMessage: null,
      metadataJson: {},
    },
  ];
  readonly clearedModes: string[] = [];
  readonly setModes: Array<{
    mode: LifeMode;
    activeUntil: string | null | undefined;
  }> = [];
  readonly courseProgressUpdates: Array<
    Parameters<LifeOSStore["updateStudyCourseProgress"]>[0]
  > = [];
  focusItems = [
    {
      id: "focus-study",
      sourceType: "task" as const,
      entityType: "task",
      title: "Study for exam deadline",
      dueAt: "2026-05-19T00:00:00.000Z",
      metadata: { priorityKey: "study" },
      modeScore: 110,
      modePriorityDelta: 100,
      modePriorityMatches: ["study"],
    },
  ];
  healthSummary: TmaHealthSummary = {
    date: "2026-05-18",
    lifeMode: "trimester",
    lifeModeLabel: "Trimester Mode",
    recommendation: "Balance study blocks with health and finance basics.",
    recoveryMode: "baseline",
    dataCompletenessScore: 50,
    sleepMinutes: 480,
    deepSleepMinutes: 90,
    remSleepMinutes: 80,
    awakeMinutes: 20,
    restingHeartRate: 58,
    hrvMs: 45,
    spo2Avg: 97,
    steps: 9000,
    activeEnergyKcal: 600,
    missingMetrics: {
      stress_score: true,
    },
    samplesCount: 4,
    hasMetrics: true,
    sourceLabel: "Xiaomi Watch / Health Connect",
    latestSource: "xiaomi_health_connect",
    averageHeartRate: null,
    totalEnergyKcal: null,
    workoutMinutes: 45,
    distanceM: null,
    weightKg: null,
    sleepScore: null,
    stressScore: null,
    moodScore: 7,
    energyScore: 6,
    weekly: {
      startDate: "2026-05-12",
      endDate: "2026-05-18",
      avgSteps: 7500,
      avgSleepMinutes: 420,
      avgRestingHeartRate: 61,
      totalWorkoutMinutes: 120,
      missingDays: ["2026-05-14"],
    },
    trends: [],
    sources: [
      {
        source: "manual",
        label: "Manual",
        latestMetricAt: null,
      },
      {
        source: "xiaomi_health_connect",
        label: "Xiaomi Watch / Health Connect",
        latestMetricAt: "2026-05-18T12:00:00.000Z",
      },
      {
        source: "import_json",
        label: "JSON import",
        latestMetricAt: null,
      },
    ],
  };

  user: TelegramUserRecord | null = {
    userId: "user-1",
    telegramUserId: 123,
    displayName: "User",
    username: "user",
    timezone: "UTC",
    status: "active",
    role: "user",
  };
  pendingProfiles: TelegramProfileRecord[] = [];
  telegramProfiles: TelegramProfileRecord[] = [];
  adminTelegramIds = new Set<number>();
  obsidianSettings = new Map<string, ObsidianSettingsRecord>();

  workout: WorkoutRecord = {
    id: "workout-1",
    title: "Push day",
    startedAt: "2026-05-18T00:00:00.000Z",
    created: true,
  };
  hasCurrentWorkout = true;

  course: StudyCourseRecord | null = {
    id: "course-1",
    userId: "user-1",
    code: "DISCRETE-MATH-SUMMER-2026",
    title: "Discrete Mathematics",
    term: "Summer 2026",
    startsOn: "2026-07-06",
    endsOn: "2026-08-15",
    status: "active",
    progressPercent: 0,
    completedUnits: 0,
    totalUnits: null,
    lastStudiedOn: null,
    instructorName: null,
    instructorEmail: null,
    room: null,
    externalCourseKey: null,
    metadata: {},
    createdAt: "2026-05-18T00:00:00.000Z",
    updatedAt: "2026-05-18T00:00:00.000Z",
  };

  async resolveTelegramUser(
    telegramUserId: number,
  ): Promise<TelegramUserRecord | null> {
    const profile = this.telegramProfiles.find(
      (item) => item.telegramUserId === telegramUserId,
    );

    if (profile) {
      return profile;
    }

    return this.user;
  }

  async resolveUserById(userId: string): Promise<TelegramUserRecord | null> {
    if (this.user?.userId === userId) return this.user;
    return this.telegramProfiles.find((item) => item.userId === userId) ?? null;
  }

  async linkDefaultTelegramUser(): Promise<TelegramUserRecord> {
    this.user = {
      userId: "user-1",
      telegramUserId: 123,
      displayName: "User",
      username: "user",
      timezone: "UTC",
      status: "active",
      role: "admin",
    };
    return this.user;
  }

  async createPendingTelegramUser(
    input: Parameters<LifeOSStore["createPendingTelegramUser"]>[0],
  ): Promise<TelegramUserRecord> {
    this.user = {
      userId: "pending-user",
      telegramUserId: input.telegramUserId,
      displayName: input.displayName ?? "Pending",
      username: input.username ?? "pending",
      timezone: "UTC",
      status: "pending",
      role: "user",
    };
    const profile = {
      ...this.user,
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
    this.pendingProfiles = [profile];
    this.telegramProfiles = [profile];
    return this.user;
  }

  async listPendingUsers(): Promise<TelegramProfileRecord[]> {
    return this.pendingProfiles;
  }

  async listTelegramUsers(): Promise<TelegramProfileRecord[]> {
    return this.telegramProfiles;
  }

  async approveTelegramUser(
    telegramUserId: number,
  ): Promise<TelegramUserRecord | null> {
    const pending = this.pendingProfiles.find(
      (profile) => profile.telegramUserId === telegramUserId,
    );

    if (!pending) {
      return null;
    }

    this.user = {
      ...pending,
      timezone: "UTC",
      status: "active",
      role: "user",
    };
    this.pendingProfiles = this.pendingProfiles.filter(
      (profile) => profile.telegramUserId !== telegramUserId,
    );
    this.telegramProfiles = this.telegramProfiles.map((profile) =>
      profile.telegramUserId === telegramUserId
        ? { ...profile, status: "active" }
        : profile,
    );
    return this.user;
  }

  async blockTelegramUser(
    telegramUserId: number,
  ): Promise<TelegramUserRecord | null> {
    const existing = this.telegramProfiles.find(
      (profile) => profile.telegramUserId === telegramUserId,
    );

    if (!existing) {
      return null;
    }

    this.user = {
      ...existing,
      timezone: "UTC",
      status: "blocked",
      role: "user",
    };
    this.telegramProfiles = this.telegramProfiles.map((profile) =>
      profile.telegramUserId === telegramUserId
        ? { ...profile, status: "blocked" }
        : profile,
    );
    return this.user;
  }

  async isAdminTelegramUser(telegramUserId: number): Promise<boolean> {
    return this.adminTelegramIds.has(telegramUserId);
  }

  async createTask(input: CreateTaskInput): Promise<TaskRecord> {
    this.tasks.push(input);
    return {
      id: `task-${this.tasks.length}`,
      title: input.title,
      dueAt: input.dueAt ?? null,
    };
  }

  async createLifeCapture(input: CreateLifeCaptureInput) {
    this.captures.push(input);
    return {
      id: `capture-${this.captures.length}`,
      userId: input.userId,
      text: input.text,
      source: input.source ?? "telegram",
      status: input.status ?? "inbox",
      chatId: input.chatId ?? null,
      createdAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async createLifeEntity(
    input: CreateLifeEntityInput,
  ): Promise<LifeEntityRecord> {
    const entity: LifeEntityRecord = {
      id: `entity-${this.entities.length + 1}`,
      userId: input.userId,
      entityType: input.entityType,
      domain: input.domain ?? "personal",
      status: input.status ?? "inbox",
      title: input.title,
      description: input.description ?? null,
      body: input.body ?? null,
      source: input.source ?? "telegram",
      sourceCommand: input.sourceCommand ?? null,
      telegramChatId: input.telegramChatId ?? null,
      telegramMessageId: input.telegramMessageId ?? null,
      dueAt: input.dueAt ?? null,
      linkedTable: input.linkedTable ?? null,
      linkedId: input.linkedId ?? null,
      metadata: input.metadata ?? {},
      rawPayloadJson: input.rawPayloadJson ?? {},
      createdAt: "2026-05-18T00:00:00.000Z",
    };
    this.entities.push(entity);
    return entity;
  }

  async enqueueObsidianSync(
    input: Parameters<LifeOSStore["enqueueObsidianSync"]>[0],
  ): Promise<void> {
    this.syncEntityIds.push(input.lifeEntityId);
    this.syncJobs.push(input);
  }

  async createLifeEntityWithSync(
    input: CreateLifeEntityInput,
    sync: Parameters<LifeOSStore["createLifeEntityWithSync"]>[1] = {},
  ): Promise<LifeEntityRecord> {
    const entity = await this.createLifeEntity(input);
    await this.enqueueObsidianSync({
      userId: input.userId,
      lifeEntityId: entity.id,
      entityType: sync.entityType ?? input.entityType,
      action: sync.action ?? "upsert",
      targetPath: sync.targetPath ?? null,
      payloadJson: sync.payloadJson ?? sync.payload ?? {},
    } as Parameters<LifeOSStore["enqueueObsidianSync"]>[0]);
    return entity;
  }

  async storeGoogleOAuthStateNonce(): Promise<void> {
    // not used in these tests
  }

  async consumeGoogleOAuthStateNonce(): Promise<boolean> {
    return true;
  }

  async listTodayEntities(): Promise<LifeEntityRecord[]> {
    return this.entities;
  }

  async getLatestDailyLog(): Promise<DailyLogRecord | null> {
    return {
      moodScore: 8,
      energyScore: 7,
      focusScore: null,
      notes: null,
    };
  }

  async getObsidianSyncStatus(): Promise<ObsidianSyncStatusSummary> {
    return {
      counts: {
        pending: 2,
        failed: 1,
      },
    };
  }

  async getUserObsidianSettings(
    userId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["getUserObsidianSettings"]>>> {
    return this.obsidianSettings.get(userId) ?? null;
  }

  async upsertUserObsidianSettings(
    userId: string,
    input: Parameters<LifeOSStore["upsertUserObsidianSettings"]>[1],
  ): Promise<Awaited<ReturnType<LifeOSStore["upsertUserObsidianSettings"]>>> {
    const existing = this.obsidianSettings.get(userId);
    const now = "2026-05-18T12:00:00.000Z";
    const settings: ObsidianSettingsRecord = {
      userId,
      enabled: input.enabled ?? existing?.enabled ?? false,
      mode: input.mode ?? existing?.mode ?? "local_vault",
      vaultPath:
        input.vaultPath !== undefined
          ? input.vaultPath
          : (existing?.vaultPath ?? null),
      syncthingFolderId:
        input.syncthingFolderId !== undefined
          ? input.syncthingFolderId
          : (existing?.syncthingFolderId ?? null),
      isActive: input.isActive ?? existing?.isActive ?? false,
      status: input.status ?? existing?.status ?? "disconnected",
      metadata: input.metadata ?? existing?.metadata ?? {},
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.obsidianSettings.set(userId, settings);
    return settings;
  }

  async isObsidianEnabledForUser(): Promise<boolean> {
    return false;
  }

  async getUserOAuthConnection(): Promise<
    Awaited<ReturnType<LifeOSStore["getUserOAuthConnection"]>>
  > {
    return null;
  }

  async getSafeUserOAuthConnection(): Promise<
    Awaited<ReturnType<LifeOSStore["getSafeUserOAuthConnection"]>>
  > {
    return null;
  }

  async upsertUserOAuthConnection(): Promise<
    Awaited<ReturnType<LifeOSStore["upsertUserOAuthConnection"]>>
  > {
    throw new Error("not used");
  }

  async deleteUserOAuthConnection(): Promise<void> {}

  async listConnectedOAuthUsers(): Promise<
    Awaited<ReturnType<LifeOSStore["listConnectedOAuthUsers"]>>
  > {
    return [];
  }

  async getHealthSyncStatus(): Promise<HealthSyncStatusSummary> {
    return {
      counts: {
        success: 2,
        failed: 1,
      },
      runs: [
        {
          id: "sync-1",
          syncDate: "2026-05-17",
          syncReason: "nightly_00_01",
          status: "success",
          dataCompletenessScore: 85,
          missingMetrics: {
            stress: true,
          },
          completedAt: "2026-05-18T00:01:00.000Z",
          error: null,
        },
      ],
      latestRun: {
        id: "sync-1",
        syncDate: "2026-05-17",
        syncReason: "nightly_00_01",
        status: "success",
        dataCompletenessScore: 85,
        missingMetrics: {
          stress: true,
        },
        completedAt: "2026-05-18T00:01:00.000Z",
        error: null,
      },
    };
  }

  async getActiveManualMode() {
    return null;
  }

  async getActiveSeason() {
    return null;
  }

  async getActiveStudyCourse() {
    return this.course;
  }

  async updateStudyCourseProgress(
    input: Parameters<LifeOSStore["updateStudyCourseProgress"]>[0],
  ): Promise<StudyCourseRecord> {
    this.courseProgressUpdates.push(input);

    if (!this.course) {
      throw new Error("not used");
    }

    this.course = {
      ...this.course,
      progressPercent: input.progressPercent,
      completedUnits: input.completedUnits ?? this.course.completedUnits,
      totalUnits:
        input.totalUnits === undefined
          ? this.course.totalUnits
          : input.totalUnits,
      lastStudiedOn: input.lastStudiedOn ?? this.course.lastStudiedOn,
      status: input.status ?? this.course.status,
      metadata: input.metadata ?? this.course.metadata,
      updatedAt: "2026-05-18T12:00:00.000Z",
    };

    return this.course;
  }

  async resolveCurrentMode(): Promise<LifeModeResolution> {
    return {
      userId: "user-1",
      mode: "trimester",
      label: "Trimester Mode",
      source: "default",
      reason:
        "No manual override, recovery signal, season, or sprint is active.",
      activeUntil: null,
      priorityWeights: {
        study: 70,
        health: 40,
        finance: 30,
        projects: 30,
      },
      resolvedAt: "2026-05-18T12:00:00.000Z",
    };
  }

  async setManualMode(
    input: Parameters<LifeOSStore["setManualMode"]>[0],
  ): Promise<LifeModeResolution> {
    return this.setManualLifeMode(input);
  }

  async clearManualMode(userId: string): Promise<LifeModeResolution> {
    return this.clearManualLifeMode(userId);
  }

  async setManualLifeMode(
    input: Parameters<LifeOSStore["setManualLifeMode"]>[0],
  ): Promise<LifeModeResolution> {
    this.setModes.push({
      mode: input.mode,
      activeUntil: input.activeUntil,
    });

    return {
      ...(await this.resolveCurrentMode()),
      mode: input.mode,
      label: input.mode === "summer" ? "Summer Mode" : "Recovery Mode",
      source: "manual",
      reason: input.reason ?? "Manual override.",
      activeUntil: input.activeUntil ?? null,
    };
  }

  async clearManualLifeMode(userId: string): Promise<LifeModeResolution> {
    this.clearedModes.push(userId);
    return this.resolveCurrentMode();
  }

  async listModeAwareFocusItems(): Promise<
    Awaited<ReturnType<LifeOSStore["listModeAwareFocusItems"]>>
  > {
    return this.focusItems;
  }

  async getOrCreateCurrentWorkout(): Promise<WorkoutRecord> {
    return this.workout;
  }

  async recordFitnessLogs(
    input: Parameters<LifeOSStore["recordFitnessLogs"]>[0],
  ): Promise<void> {
    this.fitnessLogs.push(input);
  }

  async getWorkoutProgram() { return null; }
  async saveWorkoutProgram(_userId: string, program: Parameters<LifeOSStore["saveWorkoutProgram"]>[1]) { return program; }
  async getWorkoutHistory() { return []; }
  async updateWorkoutSet() { return (await this.getCurrentWorkout())!; }

  async getCurrentWorkout(): Promise<CurrentWorkoutSummary | null> {
    if (!this.hasCurrentWorkout) {
      return null;
    }
    return {
      id: this.workout.id,
      title: this.workout.title ?? "Workout",
      mode: "active",
      startedAt: this.workout.startedAt,
      progressPercent: 0,
      completedSets: 0,
      totalSets: 1,
      restTimerEndsAt: null,
      exercises: [
        {
          id: "exercise-1",
          name: "Push-up",
          note: "strength",
          sets: [
            {
              id: "set-1",
              index: 1,
              targetReps: 10,
              targetWeightKg: null,
              restSeconds: 90,
              completed: false,
              completedAt: null,
            },
          ],
        },
      ],
    };
  }

  async completeWorkoutSet(): Promise<CurrentWorkoutSummary> {
    return (await this.getCurrentWorkout())!;
  }

  async undoWorkoutSet(): Promise<CurrentWorkoutSummary> {
    return (await this.getCurrentWorkout())!;
  }

  async completeWorkout(): Promise<CurrentWorkoutSummary> {
    return {
      ...(await this.getCurrentWorkout())!,
      mode: "completed",
      progressPercent: 100,
      completedSets: 1,
    };
  }

  async getTmaHomeSummary(): Promise<TmaHomeSummary> {
    return {
      displayName: "User",
      localDate: "May 18, 2026",
      mode: "trimester",
      modeLabel: "Trimester Mode",
      modeReason: "Trimester Mode is active from default.",
      recoveryMode: "baseline",
      focusScore: 80,
      activeWorkout: null,
      healthCompletenessScore: 50,
      pendingSyncCount: 2,
      obsidianStatus: {
        enabled: false,
        status: "disconnected",
        mode: "local_vault",
        configured: false,
        updatedAt: null,
        pendingSyncCount: 2,
      },
    };
  }

  async getTmaHealthSummary(): Promise<TmaHealthSummary> {
    return this.healthSummary;
  }

  async getTmaFocusSummary(): Promise<TmaFocusSummary> {
    return {
      score: 80,
      band: "high",
      mode: "baseline",
      lifeMode: "trimester",
      lifeModeLabel: "Trimester Mode",
      lifeModeReason: "Trimester Mode is active from default.",
      reasons: [],
      nextBestAction: "Deep work",
      openTaskCount: 2,
      topItems: [],
      priorityWeights: {},
    };
  }

  async getTmaSourcesSummary(): Promise<TmaSourcesSummary> {
    return {
      sources: this.sources,
      sourceEvents: this.sourceEvents,
      reminders: this.reminders,
      syncRuns: this.syncRuns,
    };
  }

  async getTmaAcademicSummary(): Promise<TmaAcademicSummary> {
    return {
      currentMode: await this.resolveCurrentMode(),
      nextAcademicEvent: this.sourceEvents[0] ?? null,
      finals: this.sourceEvents,
      examfx: [],
      activeCourse: this.course,
      summerCourse: this.course,
      nextTransition: null,
      academicRecords: [],
    };
  }

  async getTmaStudySummary() {
    return { timezone: "UTC", courses: [], records: [] };
  }

  async saveStudyCalculator(): Promise<never> {
    throw new Error("Not used by Telegram command tests");
  }

  async configureStudyCalculator(): Promise<never> {
    throw new Error("Not used by Telegram command tests");
  }

  async upsertExternalSource(
    userId: string,
    source: Parameters<LifeOSStore["upsertExternalSource"]>[1],
  ): Promise<SourceRecord> {
    return {
      id: `source-${source.sourceKey}`,
      userId,
      sourceKey: source.sourceKey,
      sourceType: source.sourceType,
      displayName: source.displayName,
      status: source.status ?? "disabled",
      configJson: source.configJson ?? {},
      lastSyncAt: source.lastSyncAt ?? null,
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async listExternalSources(): Promise<SourceRecord[]> {
    return this.sources;
  }

  async createSyncRun(
    userId: string,
    sourceKey: string,
  ): Promise<SyncRunRecord> {
    return {
      id: "sync-run-created",
      userId,
      sourceId: null,
      sourceKey,
      status: "running",
      startedAt: "2026-05-18T00:00:00.000Z",
      finishedAt: null,
      recordsSeen: 0,
      recordsCreated: 0,
      recordsUpdated: 0,
      errorMessage: null,
      metadataJson: {},
    };
  }

  async finishSyncRun(
    syncRunId: string,
    status: Parameters<LifeOSStore["finishSyncRun"]>[1],
  ): Promise<SyncRunRecord> {
    return {
      ...this.syncRuns[0],
      id: syncRunId,
      status,
      finishedAt: "2026-05-18T00:01:00.000Z",
    };
  }

  async upsertSourceEvent(
    input: Parameters<LifeOSStore["upsertSourceEvent"]>[0],
  ): Promise<SourceEventRecord> {
    return {
      id: "source-event-created",
      userId: input.userId,
      sourceKey: input.sourceKey,
      externalId: input.externalId ?? null,
      eventType: input.eventType,
      title: input.title ?? null,
      description: input.description ?? null,
      location: input.location ?? null,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      dueAt: input.dueAt ?? null,
      status: input.status ?? "active",
      rawJson: input.rawJson ?? {},
      normalizedEntityId: input.normalizedEntityId ?? null,
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async listSourceEvents(): Promise<SourceEventRecord[]> {
    return this.sourceEvents;
  }

  async normalizeSourceEvent(): Promise<LifeEntityRecord> {
    throw new Error("not used");
  }

  async createReminder(
    input: Parameters<LifeOSStore["createReminder"]>[0],
  ): Promise<ReminderRecord> {
    const reminder: ReminderRecord = {
      id: `reminder-${this.reminders.length + 1}`,
      userId: input.userId,
      lifeEntityId: input.lifeEntityId ?? null,
      sourceEventId: input.sourceEventId ?? null,
      channel: input.channel ?? "telegram",
      remindAt: input.remindAt,
      status: "pending",
      message: input.message,
      metadataJson: input.metadataJson ?? {},
      sentAt: null,
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
    this.reminders.push(reminder);
    return reminder;
  }

  async listPendingReminders(): Promise<ReminderRecord[]> {
    return this.reminders;
  }

  async listUpcomingReminders(): Promise<ReminderRecord[]> {
    return this.reminders;
  }

  async markReminderSent(reminderId: string): Promise<ReminderRecord> {
    const reminder = this.reminders.find((item) => item.id === reminderId);

    if (!reminder) {
      throw new Error("not found");
    }

    return {
      ...reminder,
      status: "sent",
      sentAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async cancelReminder(
    _userId: string,
    reminderId: string,
  ): Promise<ReminderRecord> {
    const reminder = this.reminders.find((item) => item.id === reminderId);

    if (!reminder) {
      throw new Error("not found");
    }

    return {
      ...reminder,
      status: "cancelled",
    };
  }

  async snoozeReminder(
    _userId: string,
    reminderId: string,
    remindAt: string,
  ): Promise<ReminderRecord> {
    const reminder = this.reminders.find((item) => item.id === reminderId);
    if (!reminder) {
      throw new Error("not found");
    }
    reminder.remindAt = remindAt;
    return reminder;
  }

  async getWeatherSettings(): Promise<
    Awaited<ReturnType<LifeOSStore["getWeatherSettings"]>>
  > {
    return this.weatherSettings;
  }

  async setWeatherSettings(
    _userId: string,
    settings: Parameters<LifeOSStore["setWeatherSettings"]>[1],
  ): Promise<Awaited<ReturnType<LifeOSStore["setWeatherSettings"]>>> {
    this.weatherSettings = settings;
    return settings;
  }

  async updateReminderMetadata(
    _userId: string,
    reminderId: string,
    metadataJson: Parameters<LifeOSStore["updateReminderMetadata"]>[2],
  ): Promise<ReminderRecord> {
    const reminder = this.reminders.find((item) => item.id === reminderId);
    if (!reminder) throw new Error("not found");
    reminder.metadataJson = metadataJson;
    return reminder;
  }

  async getReminderMode(): Promise<"chill" | "normal" | "duolingo" | "war"> {
    return this.reminderMode;
  }

  async setReminderMode(
    _userId: string,
    mode: "chill" | "normal" | "duolingo" | "war",
  ): Promise<"chill" | "normal" | "duolingo" | "war"> {
    this.reminderMode = mode;
    return mode;
  }

  async listAcademicRecords(): Promise<[]> {
    return [];
  }

  async upsertAcademicRecord(
    input: Parameters<LifeOSStore["upsertAcademicRecord"]>[0],
  ): Promise<Awaited<ReturnType<LifeOSStore["upsertAcademicRecord"]>>> {
    return {
      id: "academic-record-1",
      userId: input.userId,
      sourceEventId: input.sourceEventId ?? null,
      courseTitle: input.courseTitle,
      recordType: input.recordType,
      title: input.title,
      valueText: input.valueText ?? null,
      score: input.score ?? null,
      maxScore: input.maxScore ?? null,
      percentage: input.percentage ?? null,
      occursAt: input.occursAt ?? null,
      dueAt: input.dueAt ?? null,
      rawJson: input.rawJson ?? {},
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async findStudyCourseByExternalKey(
    userId: string,
    externalKey: string,
  ): Promise<StudyCourseRecord | null> {
    if (
      this.course &&
      this.course.userId === userId &&
      this.course.externalCourseKey?.toLowerCase() ===
        externalKey.trim().toLowerCase()
    ) {
      return this.course;
    }
    return null;
  }

  async createCourseSchedule(
    _userId: string,
    input: Parameters<LifeOSStore["createCourseSchedule"]>[1],
  ): Promise<Awaited<ReturnType<LifeOSStore["createCourseSchedule"]>>> {
    return {
      id: "schedule-1",
      studyCourseId: input.studyCourseId,
      dayOfWeek: input.dayOfWeek,
      startTime: input.startTime,
      endTime: input.endTime,
      room: input.room ?? null,
      sessionType: input.sessionType ?? null,
      instructorName: input.instructorName ?? null,
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async listCourseSchedules(
    _userId: string,
    _studyCourseId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["listCourseSchedules"]>>> {
    return [];
  }

  async deleteCourseSchedule(_userId: string, _id: string): Promise<void> {}

  async createAssessmentItem(
    _userId: string,
    input: Parameters<LifeOSStore["createAssessmentItem"]>[1],
  ): Promise<Awaited<ReturnType<LifeOSStore["createAssessmentItem"]>>> {
    return {
      id: "assessment-1",
      studyCourseId: input.studyCourseId,
      externalId: input.externalId ?? null,
      source: input.source ?? "manual",
      title: input.title,
      assessmentType: input.assessmentType ?? null,
      weightPercent: input.weightPercent ?? null,
      maxScore: input.maxScore ?? null,
      actualScore: input.actualScore ?? null,
      dueAt: input.dueAt ?? null,
      dueSource: input.dueSource ?? null,
      syllabusDueAt: input.syllabusDueAt ?? null,
      status: input.status ?? "pending",
      notes: input.notes ?? null,
      rawJson: input.rawJson ?? {},
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async upsertAssessmentItem(
    _userId: string,
    input: Parameters<LifeOSStore["upsertAssessmentItem"]>[1],
  ): Promise<Awaited<ReturnType<LifeOSStore["upsertAssessmentItem"]>>> {
    return {
      id: input.id ?? "assessment-1",
      studyCourseId: input.studyCourseId,
      externalId: input.externalId ?? null,
      source: input.source ?? "manual",
      title: input.title,
      assessmentType: input.assessmentType ?? null,
      weightPercent: input.weightPercent ?? null,
      maxScore: input.maxScore ?? null,
      actualScore: input.actualScore ?? null,
      dueAt: input.dueAt ?? null,
      dueSource: input.dueSource ?? null,
      syllabusDueAt: input.syllabusDueAt ?? null,
      status: input.status ?? "pending",
      notes: input.notes ?? null,
      rawJson: input.rawJson ?? {},
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async updateAssessmentItem(
    _userId: string,
    id: string,
    input: Parameters<LifeOSStore["updateAssessmentItem"]>[2],
  ): Promise<Awaited<ReturnType<LifeOSStore["updateAssessmentItem"]>>> {
    return {
      id,
      studyCourseId: "course-1",
      externalId: input.externalId ?? null,
      source: input.source ?? "manual",
      title: input.title ?? "Assignment",
      assessmentType: input.assessmentType ?? null,
      weightPercent: input.weightPercent ?? null,
      maxScore: input.maxScore ?? null,
      actualScore: input.actualScore ?? null,
      dueAt: input.dueAt ?? null,
      dueSource: input.dueSource ?? null,
      syllabusDueAt: input.syllabusDueAt ?? null,
      status: input.status ?? "pending",
      notes: input.notes ?? null,
      rawJson: input.rawJson ?? {},
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async deleteAssessmentItem(_userId: string, _id: string): Promise<void> {}

  async findAssessmentItemByExternalId(
    _userId: string,
    _studyCourseId: string,
    _externalId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["findAssessmentItemByExternalId"]>>> {
    return null;
  }

  async listAssessmentItems(
    _userId: string,
    _studyCourseId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["listAssessmentItems"]>>> {
    return [];
  }

  async listAllAssessmentItems(
    _userId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["listAllAssessmentItems"]>>> {
    return this.allAssessmentItems;
  }

  async listUpcomingAssignmentDeadlines(
    _userId: string,
    _nowIso?: string,
  ): Promise<UpcomingAssignmentDeadlinesResult> {
    return this.upcomingAssignmentDeadlines;
  }

  async createAcademicTerm(
    userId: string,
    input: Parameters<LifeOSStore["createAcademicTerm"]>[1],
  ): Promise<Awaited<ReturnType<LifeOSStore["createAcademicTerm"]>>> {
    return {
      id: "term-1",
      userId,
      name: input.name,
      institution: input.institution ?? null,
      program: input.program ?? null,
      startsOn: input.startsOn ?? null,
      endsOn: input.endsOn ?? null,
      timezone: input.timezone ?? null,
      status: input.status ?? "planned",
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async updateAcademicTerm(
    userId: string,
    id: string,
    input: Parameters<LifeOSStore["updateAcademicTerm"]>[2],
  ): Promise<Awaited<ReturnType<LifeOSStore["updateAcademicTerm"]>>> {
    return {
      id,
      userId,
      name: input.name ?? "Term 1",
      institution: input.institution ?? null,
      program: input.program ?? null,
      startsOn: input.startsOn ?? null,
      endsOn: input.endsOn ?? null,
      timezone: input.timezone ?? null,
      status: input.status ?? "planned",
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    };
  }

  async listAcademicTerms(
    _userId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["listAcademicTerms"]>>> {
    return [];
  }

  async getActiveAcademicTerm(
    _userId: string,
    _today: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["getActiveAcademicTerm"]>>> {
    return null;
  }

  async linkStudyCourseToTerm(
    _userId: string,
    _studyCourseId: string,
    _termId: string,
  ): Promise<void> {}

  async getFinanceSummary(
    input: Parameters<LifeOSStore["getFinanceSummary"]>[0],
  ): Promise<FinanceSummary> {
    expect(input.userId).toBe("user-1");
    expect(typeof input.since).toBe("string");

    return {
      capturedSpendCount: 2,
      capturedSpendTotal: 4200,
    };
  }

  async createFinanceTransaction(
    input: Parameters<LifeOSStore["createFinanceTransaction"]>[0],
  ): Promise<Awaited<ReturnType<LifeOSStore["createFinanceTransaction"]>>> {
    const sequence = this.financeTransactions.length + 1;
    const id = `f000000${sequence}-0000-0000-0000-000000000000`;
    const transaction = {
      id,
      shortId: id.slice(0, 8),
      userId: input.userId,
      accountId: "account-1",
      categoryId: `category-${input.category ?? "Other"}`,
      categoryName:
        input.category ??
        (input.transactionType === "income" ? "Income" : "Other"),
      transactionType: input.transactionType,
      status: input.status ?? "confirmed",
      occurredOn: input.occurredOn,
      amount: input.amount,
      currency: input.currency ?? "KZT",
      baseAmount: input.amount,
      baseCurrency: "KZT",
      exchangeRate: 1,
      exchangeRateDate: input.occurredOn,
      merchant: input.merchant ?? null,
      description: input.description ?? null,
      tags: input.tags ?? [],
      receiptId: input.receiptId ?? null,
      rawText: input.rawText ?? null,
      confidence: input.confidence ?? null,
      source: input.source ?? "manual",
      createdAt: "2026-05-18T12:00:00.000Z",
      updatedAt: "2026-05-18T12:00:00.000Z",
    } satisfies Awaited<ReturnType<LifeOSStore["createFinanceTransaction"]>>;
    this.financeTransactions.push(transaction);
    return transaction;
  }

  async updateFinanceTransaction(
    input: Parameters<LifeOSStore["updateFinanceTransaction"]>[0],
  ): Promise<Awaited<ReturnType<LifeOSStore["updateFinanceTransaction"]>>> {
    const transaction = this.financeTransactions.find((item) =>
      item.id.startsWith(input.shortId),
    );

    if (!transaction) {
      throw new Error("Finance transaction not found");
    }

    if (input.amount !== undefined) transaction.amount = input.amount;
    if (input.category !== undefined) {
      transaction.categoryName =
        normalizeFinanceCategory(input.category) ?? input.category;
    }
    if (input.status !== undefined) transaction.status = input.status;
    if (input.merchant !== undefined) transaction.merchant = input.merchant;
    if (input.description !== undefined) {
      transaction.description = input.description;
    }
    if (input.tags !== undefined) transaction.tags = input.tags;
    return transaction;
  }

  async listFinanceCategories(): Promise<
    Awaited<ReturnType<LifeOSStore["listFinanceCategories"]>>
  > {
    return [
      { id: "food", name: "Food", transactionType: "expense" },
      { id: "transport", name: "Transport", transactionType: "expense" },
      { id: "income", name: "Income", transactionType: "income" },
      { id: "other", name: "Other", transactionType: "expense" },
    ];
  }

  async getTmaFinanceSummary(): Promise<
    Awaited<ReturnType<LifeOSStore["getTmaFinanceSummary"]>>
  > {
    const confirmedExpenses = this.financeTransactions.filter(
      (item) =>
        item.transactionType === "expense" && item.status === "confirmed",
    );
    const amount = confirmedExpenses.reduce(
      (total, item) => total + item.amount,
      0,
    );
    return {
      currency: "KZT",
      baseCurrency: "KZT",
      today: { amount, count: confirmedExpenses.length },
      week: { amount, count: confirmedExpenses.length },
      month: { amount, count: confirmedExpenses.length },
      monthlySummary: {
        income: this.financeTransactions
          .filter(
            (item) =>
              item.transactionType === "income" && item.status === "confirmed",
          )
          .reduce((total, item) => total + item.amount, 0),
        expense: amount,
        net: this.financeTransactions
          .filter((item) => item.status === "confirmed")
          .reduce(
            (total, item) =>
              total +
              (item.transactionType === "income" ? item.amount : -item.amount),
            0,
          ),
      },
      topCategories: [],
      budgets: [],
      recentTransactions: this.financeTransactions.filter(
        (item) => item.status === "confirmed",
      ),
      recentExpenses: confirmedExpenses,
      recentIncome: this.financeTransactions.filter(
        (item) =>
          item.transactionType === "income" && item.status === "confirmed",
      ),
      recentReceipts: [],
      anomalies: [],
      recommendations: [],
      drafts: this.financeTransactions.filter(
        (item) => item.status === "draft",
      ),
    };
  }

  async recordFinanceParseRun(
    input: Parameters<LifeOSStore["recordFinanceParseRun"]>[0],
  ): Promise<void> {
    this.financeParseRuns.push(input);
  }

  async createBudget(): Promise<
    Awaited<ReturnType<LifeOSStore["createBudget"]>>
  > {
    throw new Error("not used");
  }

  async updateBudget(): Promise<
    Awaited<ReturnType<LifeOSStore["updateBudget"]>>
  > {
    throw new Error("not used");
  }

  async deleteBudget(): Promise<void> {}

  async archiveBudget(): Promise<
    Awaited<ReturnType<LifeOSStore["archiveBudget"]>>
  > {
    throw new Error("not used");
  }

  async listBudgets(): Promise<
    Awaited<ReturnType<LifeOSStore["listBudgets"]>>
  > {
    return [];
  }

  async getBudgetSummary(): Promise<
    Awaited<ReturnType<LifeOSStore["getBudgetSummary"]>>
  > {
    return [];
  }

  async createRecurringRule(): Promise<
    Awaited<ReturnType<LifeOSStore["createRecurringRule"]>>
  > {
    throw new Error("not used");
  }

  async updateRecurringRule(): Promise<
    Awaited<ReturnType<LifeOSStore["updateRecurringRule"]>>
  > {
    throw new Error("not used");
  }

  async deleteRecurringRule(): Promise<void> {}

  async listRecurringRules(): Promise<
    Awaited<ReturnType<LifeOSStore["listRecurringRules"]>>
  > {
    return [];
  }

  async processDueRecurringRules(): Promise<
    Awaited<ReturnType<LifeOSStore["processDueRecurringRules"]>>
  > {
    return [];
  }

  async createTag(): Promise<Awaited<ReturnType<LifeOSStore["createTag"]>>> {
    throw new Error("not used");
  }

  async listTags(): Promise<Awaited<ReturnType<LifeOSStore["listTags"]>>> {
    return [];
  }

  async deleteTag(): Promise<void> {}

  async addTransactionTags(): Promise<void> {}

  async removeTransactionTags(): Promise<void> {}

  async createReimbursement(): Promise<
    Awaited<ReturnType<LifeOSStore["createReimbursement"]>>
  > {
    throw new Error("not used");
  }

  async listReimbursements(): Promise<
    Awaited<ReturnType<LifeOSStore["listReimbursements"]>>
  > {
    return [];
  }

  async createReceipt(): Promise<
    Awaited<ReturnType<LifeOSStore["createReceipt"]>>
  > {
    throw new Error("not used");
  }

  async uploadReceiptImage(): Promise<
    Awaited<ReturnType<LifeOSStore["uploadReceiptImage"]>>
  > {
    throw new Error("not used");
  }

  async processReceiptImage(): Promise<
    Awaited<ReturnType<LifeOSStore["processReceiptImage"]>>
  > {
    throw new Error("not used");
  }

  async processReceiptOcrText(): Promise<
    Awaited<ReturnType<LifeOSStore["processReceiptOcrText"]>>
  > {
    throw new Error("not used");
  }

  async listReceipts(userId: string): Promise<
    Awaited<ReturnType<LifeOSStore["listReceipts"]>>
  > {
    return this.receipts.filter((receipt) => receipt.userId === userId);
  }

  async getReceipt(
    _userId: string,
    _receiptId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["getReceipt"]>>> {
    return null;
  }

  async downloadReceiptImage(
    _userId: string,
    _receiptId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["downloadReceiptImage"]>>> {
    return { bytes: Buffer.from("dummy"), mimeType: "image/jpeg" };
  }

  async reviewFinanceReceipt(
    _input: Parameters<LifeOSStore["reviewFinanceReceipt"]>[0],
  ): Promise<Awaited<ReturnType<LifeOSStore["reviewFinanceReceipt"]>>> {
    throw new Error("not used");
  }

  async getTelegramUserId(
    _userId: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["getTelegramUserId"]>>> {
    return 123456789;
  }

  async processFinanceAlerts(
    _userId: string,
    _today: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["processFinanceAlerts"]>>> {
    return [];
  }

  async backfillFinanceBaseAmounts(
    _input?: Parameters<LifeOSStore["backfillFinanceBaseAmounts"]>[0],
  ): Promise<Awaited<ReturnType<LifeOSStore["backfillFinanceBaseAmounts"]>>> {
    return 0;
  }

  async getFinanceBaseCurrency(): Promise<string> {
    return "KZT";
  }

  async setFinanceBaseCurrency(
    _userId: string,
    currency: string,
  ): Promise<string> {
    return currency;
  }

  async syncFinanceExchangeRates(): Promise<number> {
    return 0;
  }

  async detectFinanceAnomaliesForUser(): Promise<
    Awaited<ReturnType<LifeOSStore["detectFinanceAnomaliesForUser"]>>
  > {
    return [];
  }

  async buildFinanceAssistantContext(): Promise<
    Awaited<ReturnType<LifeOSStore["buildFinanceAssistantContext"]>>
  > {
    throw new Error("not used");
  }

  async askFinanceAssistant(input: {
    question: string;
  }): Promise<Awaited<ReturnType<LifeOSStore["askFinanceAssistant"]>>> {
    return {
      answer: input.question,
      recommendations: [],
      risks: [],
      model: null,
      usedAi: false,
    };
  }

  async getFinanceReport(): Promise<
    Awaited<ReturnType<LifeOSStore["getFinanceReport"]>>
  > {
    throw new Error("not used");
  }

  async answerFinanceQuestion(): Promise<
    Awaited<ReturnType<LifeOSStore["answerFinanceQuestion"]>>
  > {
    throw new Error("not used");
  }

  async recordFinanceAiAnalysisRun(): Promise<
    Awaited<ReturnType<LifeOSStore["recordFinanceAiAnalysisRun"]>>
  > {
    throw new Error("not used");
  }

  async exportFinanceReport(): Promise<
    Awaited<ReturnType<LifeOSStore["exportFinanceReport"]>>
  > {
    throw new Error("not used");
  }

  async generateMonthlyReview(
    input: Parameters<LifeOSStore["generateMonthlyReview"]>[0],
  ): Promise<Awaited<ReturnType<LifeOSStore["generateMonthlyReview"]>>> {
    const existing = this.monthlyReviews.find(
      (review) => review.periodMonth === input.periodMonth,
    );

    if (existing && !input.regenerate) {
      return existing;
    }

    const review = {
      id: `monthly-review-${this.monthlyReviews.length + 1}`,
      userId: input.userId,
      periodMonth: input.periodMonth,
      status: "generated" as const,
      reportTitle: `LifeOS Monthly Review — ${input.periodMonth}`,
      reportMarkdown: [
        `# LifeOS Monthly Review — ${input.periodMonth}`,
        "",
        "## 1. Краткий вывод",
        "- Финансы: расходы 1200 KZT.",
        "- Здоровье: средние шаги 7000.",
        "- Reminders: sent 3.",
        "- Drafts: 0.",
        "- План понятен.",
      ].join("\n"),
      aiModel: null,
      aiInputJson: {},
      aiOutputJson: { fallback: true },
      statsJson: {
        finance: { netCashflow: -1200 },
        health: { avgSteps: 7000 },
      } as Json,
      obsidianPath: `Reviews/Monthly/${input.periodMonth}-LifeOS-Review.md`,
      generatedAt: "2026-06-07T12:00:00.000Z",
      errorMessage: null,
      createdAt: "2026-06-07T12:00:00.000Z",
      updatedAt: "2026-06-07T12:00:00.000Z",
    } satisfies Awaited<ReturnType<LifeOSStore["generateMonthlyReview"]>>;

    if (existing) {
      Object.assign(existing, review);
      return existing;
    }

    this.monthlyReviews.push(review);
    return review;
  }

  async getMonthlyReview(
    _userId: string,
    periodMonth: string,
  ): Promise<Awaited<ReturnType<LifeOSStore["getMonthlyReview"]>>> {
    return (
      this.monthlyReviews.find(
        (review) => review.periodMonth === periodMonth,
      ) ?? null
    );
  }

  async getLatestMonthlyReview(): Promise<
    Awaited<ReturnType<LifeOSStore["getLatestMonthlyReview"]>>
  > {
    return this.monthlyReviews.at(-1) ?? null;
  }

  async getTmaMonthlyReviewSummary(): Promise<
    Awaited<ReturnType<LifeOSStore["getTmaMonthlyReviewSummary"]>>
  > {
    return {
      latest: this.monthlyReviews.at(-1) ?? null,
    };
  }

  async ingestHealthPayload(
    payload: HealthIngestPayload,
  ): Promise<HealthIngestResult> {
    return {
      healthDailyId: "health-daily-1",
      lifeEntityId: "life-entity-1",
      syncRunId: "sync-run-1",
      date: payload.date,
      recoveryMode: "growth",
      dataCompletenessScore: 90,
      workoutsUpserted: payload.workouts.length,
      samplesInserted: payload.samples.length,
    };
  }

  async upsertHealthMetrics(
    payload: HealthMetricsIngestPayload,
  ): Promise<Awaited<ReturnType<LifeOSStore["upsertHealthMetrics"]>>> {
    this.healthMetricPayloads.push(payload);
    return {
      date: payload.date,
      source: payload.source,
      created: payload.metrics.length,
      updated: 0,
      metrics: payload.metrics.map((metric, index) => ({
        id: `health-metric-${index + 1}`,
        userId: payload.userId,
        metricDate: payload.date,
        metricType: metric.type,
        value: metric.value,
        unit: metric.unit ?? null,
        source: payload.source,
        confidence: metric.confidence ?? null,
        rawJson: (metric.rawJson ?? {}) as Json,
        createdAt: "2026-05-18T12:00:00.000Z",
        updatedAt: "2026-05-18T12:00:00.000Z",
      })),
    };
  }

  async getHealthMetricDay(): Promise<
    Awaited<ReturnType<LifeOSStore["getHealthMetricDay"]>>
  > {
    return {
      date: this.healthSummary.date,
      metrics: {},
      sources: [],
      sourceLabel: this.healthSummary.sourceLabel,
      latestSource: this.healthSummary.latestSource,
      missingMetrics: this.healthSummary.missingMetrics,
      records: [],
    };
  }

  async getHealthMetricWeek(): Promise<
    Awaited<ReturnType<LifeOSStore["getHealthMetricWeek"]>>
  > {
    return {
      ...this.healthSummary.weekly,
      trends: this.healthSummary.trends,
    };
  }

  async getHealthMetricSources(): Promise<
    Awaited<ReturnType<LifeOSStore["getHealthMetricSources"]>>
  > {
    return this.healthSummary.sources;
  }

  async listUnmatchedBankLines(userId: string): Promise<
    Awaited<ReturnType<LifeOSStore["listUnmatchedBankLines"]>>
  > {
    return this.bankLines.filter((line) => line.userId === userId);
  }

  async reconcileBankLine(
    userId: string,
    lineId: string,
    receiptId: string,
  ): Promise<void> {
    this.reconciliations.push({ userId, lineId, receiptId });
  }

  async getActiveBudgetsWithPeriods(): Promise<
    Awaited<ReturnType<LifeOSStore["getActiveBudgetsWithPeriods"]>>
  > {
    return [];
  }

  async createReceiptScanJob(): Promise<
    Awaited<ReturnType<LifeOSStore["createReceiptScanJob"]>>
  > {
    return {
      id: "receipt-scan-1",
      userId: "user-1",
      storagePath: "receipts/scan.jpg",
      status: "processing" as const,
      extractedAmount: null,
      extractedCurrency: null,
      extractedCategory: null,
      matchedEntityId: null,
      fileName: null,
      mimeType: null,
      createdAt: "2026-06-09T00:00:00.000Z",
    };
  }

  async updateBudgetLimit(): Promise<void> {}

  async createCourseReading(): Promise<never> {
    throw new Error("not implemented");
  }

  async updateCourseReading(): Promise<never> {
    throw new Error("not implemented");
  }

  async listCourseReadings(): Promise<[]> {
    return [];
  }

  async deleteCourseReading(): Promise<void> {}
}

function update(text: string): TelegramUpdate {
  return {
    update_id: 1,
    message: {
      message_id: 10,
      text,
      chat: {
        id: 20,
        type: "private",
      },
      from: {
        id: 30,
        first_name: "Test",
      },
    },
  };
}

function callbackUpdate(
  data: string,
  options: {
    senderId?: number;
    chatId?: number;
    chatType?: string;
    includeMessage?: boolean;
  } = {},
): TelegramUpdate {
  return {
    update_id: 2,
    callback_query: {
      id: "callback-1",
      from: { id: options.senderId ?? 30 },
      message:
        options.includeMessage === false
          ? undefined
          : {
              message_id: 11,
              chat: {
                id: options.chatId ?? 30,
                type: options.chatType ?? "private",
              },
            },
      data,
    },
  };
}

function testBankLine(
  overrides: Partial<BankLineRecord> = {},
): BankLineRecord {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    userId: "user-1",
    amount: 1200,
    currency: "KZT",
    description: "Обед",
    bookingDate: "2026-05-18",
    status: "unmatched",
    matchedEntityId: null,
    shortId: "aaaaaaaa",
    merchant: null,
    source: "bank",
    createdAt: "2026-05-18T12:00:00.000Z",
    ...overrides,
  };
}

function testReceipt(
  overrides: Partial<FinanceReceiptRecord> = {},
): FinanceReceiptRecord {
  return {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    userId: "user-1",
    storagePath: "receipts/test.jpg",
    fileName: "test.jpg",
    mimeType: "image/jpeg",
    ocrJson: {},
    parsedJson: {},
    ocrText: null,
    openRouterModel: null,
    processedAt: "2026-05-18T12:00:00.000Z",
    status: "linked",
    transactionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    errorMessage: null,
    items: [],
    createdAt: "2026-05-18T12:00:00.000Z",
    ...overrides,
  };
}

function runtime(store = new FakeStore()): TelegramBotRuntime & {
  sent: SendMessageInput[];
  answered: AnswerCallbackQueryInput[];
  store: FakeStore;
} {
  const sent: SendMessageInput[] = [];
  const answered: AnswerCallbackQueryInput[] = [];

  return {
    sent,
    answered,
    store,
    tmaUrl: "https://lifeos.example/tma",
    now: () => new Date("2026-05-18T12:00:00.000Z"),
    telegram: {
      async sendMessage(input) {
        sent.push(input);
      },
      async answerCallbackQuery(input) {
        answered.push(input);
      },
      async getFileUrl() {
        return "https://api.telegram.org/file/bot/test";
      },
    },
  };
}

describe("Telegram persistent menu with capture enabled", () => {
  const menuCases = [
    ["Сегодня", "/today", "На сегодня записей пока нет"],
    ["Расписание", "/study schedule", "Расписание"],
    ["Итоги курсов", "/reports", "Итоги курсов"],
    ["Все разделы", "/sections", "Все разделы LifeOS"],
    ["Дедлайны", "/deadlines", "В LifeOS не найдено заданий с датой сдачи"],
    ["Учёба", "/study", "Курс:"],
    ["Напоминания", "/reminders", "Предстоящих напоминаний нет"],
    ["Тренировки", "/workout_menu", "Активной тренировки нет"],
    ["Финансы", "/finance", "Финансы:"],
    ["Здоровье", "/health", "Health today:"],
    ["Фокус", "/focus", "Focus score:"],
    ["Источники", "/sources", "Data sources:"],
    ["Режим", "/mode", "Mode:"],
    ["Погода", "/weather", "Synthetic Almaty"],
    ["Web", "/web", "2 минуты"],
    ["Банк", "/bank unmatched", "Банковских операций без чека нет"],
  ] as const;

  function captureContext() {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    store.hasCurrentWorkout = false;
    store.weatherSettings = {
      locationName: "Synthetic Almaty",
      latitude: 43.2,
      longitude: 76.9,
    };
    const context = runtime(store);
    context.webDashboardUrl = "https://lifeos.example/web";
    context.webSessionSecret = "synthetic-menu-session-secret";
    const assistantHandle = vi.fn();
    context.assistant = {
      status: () => ({ assistantEnabled: true }),
      handle: assistantHandle,
    } as unknown as AssistantBrain;
    const result = {
      id: "10000000-0000-4000-8000-000000000001",
      state: "needs_review" as const,
      duplicate: false,
    };
    const capture = {
      ingestText: vi.fn<CaptureTelegramPort["ingestText"]>(async () => result),
      ingestVoice: vi.fn<CaptureTelegramPort["ingestVoice"]>(
        async () => result,
      ),
      setTranscript: vi.fn<CaptureTelegramPort["setTranscript"]>(
        async () => result,
      ),
    };
    return Object.assign(context, { capture, assistantHandle });
  }

  function privateUpdate(text: string) {
    const incoming = update(text);
    incoming.message!.chat.id = 30;
    incoming.message!.date = Math.floor(
      Date.parse("2026-05-18T12:00:00.000Z") / 1000,
    );
    return incoming;
  }

  function expectNoCapture(context: ReturnType<typeof captureContext>) {
    expect(context.capture.ingestText).not.toHaveBeenCalled();
    expect(context.capture.ingestVoice).not.toHaveBeenCalled();
    expect(context.capture.setTranscript).not.toHaveBeenCalled();
    expect(context.store.captures).toHaveLength(0);
    expect(context.assistantHandle).not.toHaveBeenCalled();
  }

  it("covers every label displayed by the real persistent keyboard", async () => {
    const context = captureContext();
    await handleTelegramUpdate(privateUpdate("/start"), context);
    const markup = context.sent.at(-1)?.replyMarkup;
    expect(
      markup && "keyboard" in markup
        ? markup.keyboard.flat().map((button) => button.text)
        : [],
    ).toEqual(["Сегодня", "Учёба", "Расписание", "Дедлайны", "Итоги курсов", "Все разделы"]);
    expectNoCapture(context);
  });

  it.each([
    ["https://lifeos.zalewko.me", "https://lifeos.zalewko.me/tma/"],
    ["https://lifeos.zalewko.me/", "https://lifeos.zalewko.me/tma/"],
    ["https://other.example/", "https://other.example/"],
    ["https://other.example/life/", "https://other.example/life/"],
  ])("opens the configured reports and schedule from %s", async (base, expected) => {
    const context = captureContext();
    context.tmaUrl = base;
    await handleTelegramUpdate(privateUpdate("/menu"), context);
    expect(context.sent.at(-1)?.replyMarkup).toMatchObject({ keyboard: [
      [{ text: "Сегодня" }, { text: "Учёба" }],
      [{ text: "Расписание", web_app: { url: expected + "?screen=study&studyTab=schedule" } }, { text: "Дедлайны" }],
      [{ text: "Итоги курсов", web_app: { url: expected + "?screen=study&studyTab=reports" } }, { text: "Все разделы" }],
    ] });
    await handleTelegramUpdate(privateUpdate("/reports"), context);
    expect(context.sent.at(-1)?.replyMarkup).toMatchObject({ inline_keyboard: [[
      { text: "Итоги курсов", web_app: { url: expected + "?screen=study&studyTab=reports" } },
    ]] });
    expectNoCapture(context);
  });

  it("retains working study callbacks when a Mini App is unconfigured", async () => {
    const context = captureContext();
    context.tmaUrl = undefined;
    await handleTelegramUpdate(privateUpdate("Учёба"), context);
    const menu = context.sent.at(-1)?.replyMarkup;
    const buttons = menu && "inline_keyboard" in menu ? menu.inline_keyboard.flat() : [];
    expect(buttons.some((button) => button.web_app)).toBe(false);
    expect(buttons.map((button) => button.callback_data)).toContain("study_tomorrow");
    await handleTelegramUpdate(callbackUpdate("study_tomorrow"), context);
    expect(context.sent.at(-1)?.text).toContain("19.05.2026");
    expectNoCapture(context);
  });

  it("opens an authorized section without entering capture or starting a workout", async () => {
    const context = captureContext();
    await handleTelegramUpdate(privateUpdate("Все разделы"), context);
    const menu = context.sent.at(-1)?.replyMarkup;
    const buttons = menu && "inline_keyboard" in menu ? menu.inline_keyboard.flat() : [];
    expect(buttons.map((button) => button.callback_data)).toEqual(expect.arrayContaining([
      "nav:finance", "nav:workout_menu", "nav:reminders", "nav:health", "nav:bank", "nav:web", "nav:water", "nav:briefing",
    ]));
    await handleTelegramUpdate(callbackUpdate("nav:workout_menu"), context);
    expect(context.sent.at(-1)?.text).toContain("Активной тренировки нет");
    expectNoCapture(context);
  });

  it.each([
    callbackUpdate("nav:finance", { chatId: 31 }),
    callbackUpdate("nav:finance", { chatType: "group" }),
    callbackUpdate("nav:approve"),
  ])("refuses out-of-scope navigation callbacks", async (incoming) => {
    const context = captureContext();
    await handleTelegramUpdate(incoming, context);
    expect(context.answered.at(-1)?.showAlert).toBe(true);
    expect(context.sent).toHaveLength(0);
    expectNoCapture(context);
  });

  it.each(menuCases)(
    "keeps %s on its existing %s route with an active capture port",
    async (label, slash, expectedText) => {
      const weatherRequest = vi
        .spyOn(weather, "fetchWeatherSnapshot")
        .mockResolvedValue({
          locationName: "Synthetic Almaty",
          temperatureC: 20,
          apparentTemperatureC: 19,
          weatherCode: 0,
          weatherLabel: "ясно",
          windSpeedKmh: 1,
          minTemperatureC: 10,
          maxTemperatureC: 21,
          precipitationProbabilityPercent: 0,
        });
      const fetcher = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(
          new Error("External calls forbidden in menu fixtures"),
        );
      try {
        const menu = captureContext(),
          explicit = captureContext();
        await handleTelegramUpdate(privateUpdate(label), menu);
        await handleTelegramUpdate(privateUpdate(slash), explicit);
        expect(menu.sent.length).toBeGreaterThan(0);
        expect(menu.sent.map((message) => message.text)).toEqual(
          explicit.sent.map((message) => message.text),
        );
        expect(menu.sent.at(-1)?.text).toContain(expectedText);
        expectNoCapture(menu);
        expectNoCapture(explicit);
        expect(fetcher).not.toHaveBeenCalled();
        expect(weatherRequest).toHaveBeenCalledTimes(
          label === "Погода" ? 2 : 0,
        );
      } finally {
        fetcher.mockRestore();
        weatherRequest.mockRestore();
      }
    },
  );

  it("still captures ordinary private text before the legacy assistant can write", async () => {
    const context = captureContext();
    await handleTelegramUpdate(
      privateUpdate("Add task review the synthetic capture"),
      context,
    );
    expect(context.capture.ingestText).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        userId: "user-1",
        requestId: "tg-capture:30:10",
        text: "Add task review the synthetic capture",
      }),
    );
    expect(context.assistantHandle).not.toHaveBeenCalled();
    expect(context.store.tasks).toHaveLength(0);
    expect(context.store.captures).toHaveLength(0);
  });

  it("leaves malformed messages without a chat to the capture boundary", async () => {
    const context = captureContext();
    const incoming = privateUpdate("Сегодня");
    delete (incoming.message as unknown as { chat?: unknown }).chat;
    await expect(handleTelegramUpdate(incoming, context)).resolves.toBeUndefined();
    expectNoCapture(context);
    expect(context.sent).toHaveLength(0);
  });

  it("preserves explicit legacy slash writes with capture enabled", async () => {
    const context = captureContext();
    await handleTelegramUpdate(
      privateUpdate("/task Explicit synthetic task"),
      context,
    );
    expect(context.store.tasks).toHaveLength(1);
    expect(context.store.tasks[0].title).toBe("Explicit synthetic task");
    expect(context.sent.at(-1)?.text).toContain("Task id:");
    expectNoCapture(context);
  });

  it.each(["voice", "audio", "document", "photo"] as const)(
    "retains capture media safety for menu-like text with %s",
    async (attachment) => {
      const context = captureContext();
      const incoming = privateUpdate("Сегодня");
      if (attachment === "voice")
        incoming.message!.voice = {
          file_id: "synthetic_voice",
          file_unique_id: "synthetic_unique",
          duration: 10,
          file_size: 100,
          mime_type: "audio/ogg",
        };
      else if (attachment === "photo")
        incoming.message!.photo = [
          {
            file_id: "synthetic_photo",
            file_unique_id: "synthetic_unique",
            width: 1,
            height: 1,
            file_size: 100,
          },
        ];
      else incoming.message![attachment] = {};
      const downloader = vi.spyOn(context.telegram, "getFileUrl");
      await handleTelegramUpdate(incoming, context);
      expect(context.capture.ingestText).not.toHaveBeenCalled();
      expect(context.capture.ingestVoice).toHaveBeenCalledTimes(
        attachment === "voice" ? 1 : 0,
      );
      expect(context.assistantHandle).not.toHaveBeenCalled();
      expect(downloader).not.toHaveBeenCalled();
      expect(context.sent.at(-1)?.text).not.toContain(
        "На сегодня записей пока нет",
      );
      if (attachment !== "voice")
        expect(context.sent.at(-1)?.text).toContain(
          "Этот тип файла пока не поддерживается",
        );
      downloader.mockRestore();
    },
  );
});

describe("Telegram commands", () => {
  it("keeps quick finance input on its existing path when assistant tools are enabled", async () => {
    const context = runtime();
    const handle = vi.fn();
    context.assistant = { status: () => ({ assistantEnabled: true }), handle } as unknown as AssistantBrain;
    await handleTelegramUpdate(update("оплатил 2000 за такси"), context);
    expect(handle).not.toHaveBeenCalled();
    expect(context.store.financeTransactions).toMatchObject([{ amount: 2000, transactionType: "expense" }]);
  });

  it("returns /log usage when text is missing", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/log"), context);

    expect(context.sent.at(-1)?.text).toBe(
      "/log текст — быстро добавить запись в Obsidian Inbox",
    );
    expect(context.store.captures).toHaveLength(0);
    expect(context.store.entities).toHaveLength(0);
    expect(context.store.syncJobs).toHaveLength(0);
  });

  it("aliases /hepl to /help", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/hepl"), context);

    expect(context.sent.at(-1)?.text).toContain("LifeOS bot commands");
    expect(context.sent.at(-1)?.text).toContain("/remind");
  });

  it("replies to /help", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/help"), context);

    expect(context.sent.at(-1)?.text).toContain("LifeOS bot commands");
    expect(context.sent.at(-1)?.text).toContain("/sources");
  });

  it("reports bot health from /healthz without requiring user data", async () => {
    const context = runtime();
    context.store.user = null;

    await handleTelegramUpdate(update("/healthz"), context);

    expect(context.sent.at(-1)?.text).toContain("healthz is an HTTP endpoint");
    expect(context.sent.at(-1)?.text).toContain("/status");
  });

  it("creates a pending profile for an unknown /start user", async () => {
    const store = new FakeStore();
    store.user = null;
    const context = runtime(store);

    await handleTelegramUpdate(update("/start"), context);

    const createdUser = store.user as TelegramUserRecord | null;
    expect(createdUser?.status).toBe("pending");
    expect(createdUser?.telegramUserId).toBe(30);
    expect(context.sent.at(-1)?.text).toContain("Запрос на доступ к LifeOS создан");
    expect(context.sent.at(-1)?.replyMarkup).toBeUndefined();
  });

  it("shows a persistent menu to active users and keeps slash commands available", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    const context = runtime(store);

    await handleTelegramUpdate(update("/start"), context);

    const markup = context.sent.at(-1)?.replyMarkup;
    expect(markup && "keyboard" in markup ? markup : null).toMatchObject({
      resize_keyboard: true,
      is_persistent: true,
      keyboard: [
        [{ text: "Сегодня" }, { text: "Учёба" }],
        [{ text: "Расписание" }, { text: "Дедлайны" }],
        [{ text: "Итоги курсов" }, { text: "Все разделы" }],
      ],
    });

    await handleTelegramUpdate(update("Учёба"), context);
    expect(context.sent.at(-1)?.text).toContain("Курс:");
    const studyMarkup = context.sent.at(-1)?.replyMarkup;
    expect(
      studyMarkup && "inline_keyboard" in studyMarkup
        ? studyMarkup.inline_keyboard[0]?.[0]?.web_app?.url
        : undefined,
    ).toBe("https://lifeos.example/tma?screen=study");
    const studyButtons =
      studyMarkup && "inline_keyboard" in studyMarkup
        ? studyMarkup.inline_keyboard.flat()
        : [];
    expect(
      studyButtons.find((button) => button.text === "Расписание")?.web_app?.url,
    ).toBe("https://lifeos.example/tma?screen=study&studyTab=schedule");
    expect(
      studyButtons.find((button) => button.text === "Оценки")?.web_app?.url,
    ).toBe("https://lifeos.example/tma?screen=study&studyTab=grades");
    expect(
      studyButtons.find((button) => button.text === "Калькулятор")?.web_app
        ?.url,
    ).toBe("https://lifeos.example/tma?screen=study&studyTab=calculator");
    expect(
      studyButtons.find((button) => button.text === "Силабусы")?.web_app?.url,
    ).toBe("https://lifeos.example/tma?screen=study&studyTab=syllabi");
    expect(
      studyButtons.find((button) => button.text === "Карта корпуса")?.web_app?.url,
    ).toBe("https://lifeos.example/tma?screen=study&studyTab=map");
    await handleTelegramUpdate(update("/study"), context);
    expect(context.sent.at(-1)?.text).toContain("Курс:");
    await handleTelegramUpdate(update("/course"), context);
    expect(context.sent.at(-1)?.text).toContain("Курс:");
    expect(store.captures).toHaveLength(0);
  });

  it("does not offer private navigation to a pending user", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30, status: "pending" };
    const context = runtime(store);

    await handleTelegramUpdate(update("/start"), context);

    expect(context.sent.at(-1)?.text).toContain("ожидает подтверждения");
    expect(context.sent.at(-1)?.replyMarkup).toBeUndefined();
  });

  it("does not route menu labels to private finance handlers in groups", async () => {
    const store = new FakeStore();
    store.bankLines.push(testBankLine());
    const listLines = vi.spyOn(store, "listUnmatchedBankLines");
    const context = runtime(store);
    const incoming = update("Банк");
    incoming.message!.chat = { id: -100, type: "group" };

    await handleTelegramUpdate(incoming, context);

    expect(listLines).not.toHaveBeenCalled();
  });

  it("does not show bank amounts or buttons for slash commands in groups", async () => {
    const store = new FakeStore();
    store.bankLines.push(testBankLine());
    const listLines = vi.spyOn(store, "listUnmatchedBankLines");
    const context = runtime(store);
    const incoming = update("/bank unmatched");
    incoming.message!.chat = { id: -100, type: "group" };

    await handleTelegramUpdate(incoming, context);

    expect(listLines).not.toHaveBeenCalled();
    expect(context.sent.at(-1)?.text).toContain("личном чате");
    expect(context.sent.at(-1)?.text).not.toContain("1200");
    expect(context.sent.at(-1)?.replyMarkup).toBeUndefined();
  });

  it("blocks pending users from protected commands", async () => {
    const store = new FakeStore();
    store.user = {
      ...store.user!,
      status: "pending",
    };
    const context = runtime(store);

    await handleTelegramUpdate(update("/task Buy milk"), context);

    expect(store.tasks).toHaveLength(0);
    expect(context.sent.at(-1)?.text).toContain("waiting for approval");
  });

  it("allows an admin to approve a pending Telegram user", async () => {
    const store = new FakeStore();
    await store.createPendingTelegramUser({
      telegramUserId: 456,
      displayName: "Pending",
      username: "pending",
    });
    store.adminTelegramIds.add(30);
    const context = runtime(store);

    await handleTelegramUpdate(update("/approve 456"), context);

    expect(store.pendingProfiles).toHaveLength(0);
    expect(store.telegramProfiles[0]?.status).toBe("active");
    expect(context.sent.at(-1)?.chatId).toBe(456);
    expect(context.sent.at(-1)?.text).toContain("одобрен");
  });

  it("blocks non-admin approval attempts", async () => {
    const store = new FakeStore();
    await store.createPendingTelegramUser({
      telegramUserId: 456,
      displayName: "Pending",
      username: "pending",
    });
    const context = runtime(store);

    await handleTelegramUpdate(update("/approve 456"), context);

    expect(store.pendingProfiles).toHaveLength(1);
    expect(store.telegramProfiles[0]?.status).toBe("pending");
    expect(context.sent.at(-1)?.text).toBe("Access denied.");
  });

  it("blocks non-admin user listing", async () => {
    const store = new FakeStore();
    store.telegramProfiles = [
      {
        ...store.user!,
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
    ];
    const context = runtime(store);

    await handleTelegramUpdate(update("/users"), context);

    expect(context.sent.at(-1)?.text).toBe("Access denied.");
  });

  it("blocks non-admin Obsidian settings commands without exposing settings", async () => {
    const store = new FakeStore();
    store.telegramProfiles = [
      {
        ...store.user!,
        userId: "target-user",
        telegramUserId: 456,
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
    ];
    store.obsidianSettings.set("target-user", {
      userId: "target-user",
      enabled: true,
      mode: "local_vault",
      vaultPath: "/srv/lifeos-vaults/user-a",
      syncthingFolderId: null,
      isActive: true,
      status: "connected",
      metadata: {},
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    });
    const context = runtime(store);

    await handleTelegramUpdate(update("/obsidian_status 456"), context);

    expect(context.sent.at(-1)?.text).toBe("Access denied.");
    expect(context.sent.at(-1)?.text).not.toContain("/srv/lifeos-vaults");
  });

  it("allows an admin to set an Obsidian vault for an active user", async () => {
    const store = new FakeStore();
    store.adminTelegramIds.add(30);
    store.telegramProfiles = [
      {
        ...store.user!,
        userId: "target-user",
        telegramUserId: 456,
        status: "active",
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
    ];
    const context = runtime(store);

    await handleTelegramUpdate(
      update("/obsidian_set_vault 456 /srv/lifeos-vaults/user-a"),
      context,
    );

    expect(store.obsidianSettings.get("target-user")).toMatchObject({
      enabled: false,
      status: "disconnected",
      vaultPath: "/srv/lifeos-vaults/user-a",
    });
    expect(context.sent.at(-1)?.text).toContain("Obsidian vault path saved");
    expect(context.sent.at(-1)?.text).toContain("/.../lifeos-vaults/user-a");
    expect(context.sent.at(-1)?.text).not.toContain("/srv/lifeos-vaults");
  });

  it("rejects invalid Obsidian vault paths", async () => {
    const store = new FakeStore();
    store.adminTelegramIds.add(30);
    store.telegramProfiles = [
      {
        ...store.user!,
        userId: "target-user",
        telegramUserId: 456,
        status: "active",
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
    ];
    const context = runtime(store);

    await handleTelegramUpdate(
      update("/obsidian_set_vault 456 ../vault"),
      context,
    );

    expect(store.obsidianSettings.has("target-user")).toBe(false);
    expect(context.sent.at(-1)?.text).toContain("Invalid vault path");
  });

  it("allows an admin to enable Obsidian only after a vault path exists", async () => {
    const store = new FakeStore();
    store.adminTelegramIds.add(30);
    store.telegramProfiles = [
      {
        ...store.user!,
        userId: "target-user",
        telegramUserId: 456,
        status: "active",
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
    ];
    const context = runtime(store);

    await handleTelegramUpdate(update("/obsidian_enable 456"), context);

    expect(context.sent.at(-1)?.text).toContain("Set a valid vault path first");
    expect(store.obsidianSettings.get("target-user")?.enabled).not.toBe(true);

    await handleTelegramUpdate(
      update("/obsidian_set_vault 456 /srv/lifeos-vaults/user-a"),
      context,
    );
    await handleTelegramUpdate(update("/obsidian_enable 456"), context);

    expect(store.obsidianSettings.get("target-user")).toMatchObject({
      enabled: true,
      mode: "local_vault",
      status: "connected",
      vaultPath: "/srv/lifeos-vaults/user-a",
    });
    expect(context.sent.at(-1)?.text).toContain("Obsidian enabled");
  });

  it("does not enable Obsidian for blocked users", async () => {
    const store = new FakeStore();
    store.adminTelegramIds.add(30);
    store.telegramProfiles = [
      {
        ...store.user!,
        userId: "target-user",
        telegramUserId: 456,
        status: "blocked",
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
    ];
    store.obsidianSettings.set("target-user", {
      userId: "target-user",
      enabled: false,
      mode: "local_vault",
      vaultPath: "/srv/lifeos-vaults/user-a",
      syncthingFolderId: null,
      isActive: false,
      status: "disconnected",
      metadata: {},
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    });
    const context = runtime(store);

    await handleTelegramUpdate(update("/obsidian_enable 456"), context);

    expect(store.obsidianSettings.get("target-user")?.enabled).toBe(false);
    expect(context.sent.at(-1)?.text).toContain("active users");
  });

  it("allows an admin to disable Obsidian", async () => {
    const store = new FakeStore();
    store.adminTelegramIds.add(30);
    store.telegramProfiles = [
      {
        ...store.user!,
        userId: "target-user",
        telegramUserId: 456,
        status: "active",
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
    ];
    store.obsidianSettings.set("target-user", {
      userId: "target-user",
      enabled: true,
      mode: "local_vault",
      vaultPath: "/srv/lifeos-vaults/user-a",
      syncthingFolderId: null,
      isActive: true,
      status: "connected",
      metadata: {},
      createdAt: "2026-05-18T00:00:00.000Z",
      updatedAt: "2026-05-18T00:00:00.000Z",
    });
    const context = runtime(store);

    await handleTelegramUpdate(update("/obsidian_disable 456"), context);

    expect(store.obsidianSettings.get("target-user")).toMatchObject({
      enabled: false,
      status: "disconnected",
    });
    expect(context.sent.at(-1)?.text).toContain("Obsidian disabled");
  });

  it("allows an approved user to use protected commands", async () => {
    const store = new FakeStore();
    store.user = {
      ...store.user!,
      status: "active",
    };
    const context = runtime(store);

    await handleTelegramUpdate(update("/task Buy milk"), context);

    expect(store.tasks).toHaveLength(1);
  });

  it("blocks blocked users from protected commands", async () => {
    const store = new FakeStore();
    store.user = {
      ...store.user!,
      status: "blocked",
    };
    const context = runtime(store);

    await handleTelegramUpdate(update("/task Buy milk"), context);

    expect(store.tasks).toHaveLength(0);
    expect(context.sent.at(-1)?.text).toContain("blocked");
  });

  it("creates an expense with /spend", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/spend 1200 шаурма"), context);

    expect(context.store.financeTransactions).toMatchObject([
      {
        amount: 1200,
        currency: "KZT",
        transactionType: "expense",
        categoryName: "Food",
        status: "confirmed",
      },
    ]);
    expect(context.store.entities.at(-1)).toMatchObject({
      entityType: "finance",
      linkedTable: "finance_transactions",
    });
  });

  it("prefers the currency-adjacent amount in complex /spend text", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update("/spend обед на 2 человек за 4500 KZT"),
      context,
    );

    expect(context.store.financeTransactions.at(-1)).toMatchObject({
      amount: 4500,
      currency: "KZT",
      transactionType: "expense",
      categoryName: "Food",
      status: "confirmed",
    });
  });

  it("creates income with /income", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/income 20000 долг вернули"), context);

    expect(context.store.financeTransactions.at(-1)).toMatchObject({
      amount: 20000,
      currency: "KZT",
      transactionType: "income",
      categoryName: "Income",
      status: "confirmed",
    });
  });

  it("creates, fixes, confirms, and cancels finance drafts", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/finance_ai потратил 3500"), context);
    const first = context.store.financeTransactions.at(-1)!;
    expect(first.status).toBe("draft");
    expect(context.store.financeParseRuns.at(-1)?.parser).toBe("rules");

    await handleTelegramUpdate(
      update(`/finance_fix ${first.shortId} amount:1500 category:Еда`),
      context,
    );
    expect(first).toMatchObject({ amount: 1500, categoryName: "Food" });

    await handleTelegramUpdate(
      update(`/finance_confirm ${first.shortId}`),
      context,
    );
    expect(first.status).toBe("confirmed");

    await handleTelegramUpdate(update("/finance_ai потратил 900"), context);
    const second = context.store.financeTransactions.at(-1)!;
    await handleTelegramUpdate(
      update(`/finance_cancel ${second.shortId}`),
      context,
    );
    expect(second.status).toBe("cancelled");
  });

  it("answers finance questions through /finance_ask", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update("/finance_ask На что ушли деньги в этом месяце?"),
      context,
    );

    expect(context.sent.at(-1)?.text).toContain(
      "На что ушли деньги в этом месяце?",
    );
  });

  it("generates a monthly review from Telegram", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/monthly_review 2026-06"), context);

    expect(context.store.monthlyReviews.at(-1)).toMatchObject({
      periodMonth: "2026-06",
      status: "generated",
      obsidianPath: "Reviews/Monthly/2026-06-LifeOS-Review.md",
    });
    expect(context.sent.at(-1)?.text).toContain("Monthly review");
    expect(context.sent.at(-1)?.text).toContain("Финансы");
  });

  it("shows monthly review empty state", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/monthly_review_status"), context);

    expect(context.sent.at(-1)?.text).toBe("No monthly reviews generated yet.");
  });

  it("creates capture, entity, and Obsidian queue rows for /log", async () => {
    const context = runtime();
    const text = "Записать идею про утренний фокус и короткую прогулку";

    await handleTelegramUpdate(update(`/log ${text}`), context);

    expect(context.store.captures).toMatchObject([
      {
        userId: "user-1",
        text,
        source: "telegram",
        status: "inbox",
        chatId: 20,
        messageId: 10,
        metadata: {
          telegram_user_id: 30,
          chat_id: 20,
          message_id: 10,
          command: "/log",
        },
      },
    ]);
    expect(context.store.entities).toMatchObject([
      {
        entityType: "capture",
        domain: "personal",
        status: "inbox",
        source: "telegram",
        title: text.slice(0, 80),
        description: text,
        body: text,
        linkedTable: "life_captures",
        linkedId: "capture-1",
        rawPayloadJson: {
          telegram_user_id: 30,
          chat_id: 20,
          message_id: 10,
          command: "/log",
        },
      },
    ]);
    expect(context.store.syncJobs).toMatchObject([
      {
        userId: "user-1",
        lifeEntityId: "entity-1",
        entityType: "capture",
        action: "upsert",
        targetPath: "00_Dashboard/Inbox/2026-05-18-120000-log.md",
        payloadJson: {
          originalText: text,
          capture: {
            id: "capture-1",
            text,
          },
        },
      },
    ]);
    expect(context.sent.at(-1)?.text).toBe("✅ Добавил в Inbox.");
  });

  it("keeps /log filesystem access out of Telegram command handlers", async () => {
    const source = await readFile(new URL("./commands.ts", import.meta.url), {
      encoding: "utf8",
    });

    expect(source).not.toContain("OBSIDIAN_VAULT_PATH");
    expect(source).not.toMatch(/from\s+["'](?:node:)?fs(?:\/promises)?["']/);
    expect(source).not.toMatch(/from\s+["'](?:node:)?path["']/);
  });

  it("creates a task, life entity, and Obsidian sync job", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/task Buy milk"), context);

    expect(context.store.tasks).toMatchObject([
      {
        title: "Buy milk",
        source: "telegram",
      },
    ]);
    expect(context.store.entities).toMatchObject([
      {
        entityType: "task",
        title: "Buy milk",
        linkedTable: "tasks",
        linkedId: "task-1",
      },
    ]);
    expect(context.store.syncEntityIds).toEqual(["entity-1"]);
    expect(context.sent.at(-1)?.text).toContain("Saved");
  });

  it("creates a deadline task with a due date", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update("/deadline tomorrow Submit report"),
      context,
    );

    expect(context.store.tasks.at(0)).toMatchObject({
      title: "Submit report",
      dueAt: "2026-05-19T23:59:00.000Z",
    });
    expect(context.store.entities.at(0)).toMatchObject({
      entityType: "deadline",
      dueAt: "2026-05-19T23:59:00.000Z",
    });
  });

  it("opens the workout TMA with only the workout id in the URL", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/workout Push day"), context);

    const markup = context.sent.at(-1)?.replyMarkup;
    const button =
      markup && "inline_keyboard" in markup
        ? markup.inline_keyboard[0]?.[0]
        : undefined;

    expect(button?.web_app?.url).toBe(
      "https://lifeos.example/tma?workoutId=workout-1",
    );
    expect(button?.web_app?.url).not.toContain("Push");
  });

  it("opens the workout menu without starting a workout", async () => {
    const store = new FakeStore();
    store.hasCurrentWorkout = false;
    const createWorkout = vi.spyOn(store, "getOrCreateCurrentWorkout");
    const context = runtime(store);

    await handleTelegramUpdate(update("Тренировки"), context);

    expect(createWorkout).not.toHaveBeenCalled();
    expect(context.sent.at(-1)?.text).toContain("Активной тренировки нет");
    const markup = context.sent.at(-1)?.replyMarkup;
    expect(markup && "inline_keyboard" in markup ? markup.inline_keyboard : null)
      .toEqual(
        expect.arrayContaining([
          [{ text: "Начать тренировку", callback_data: "workout_start" }],
        ]),
      );
  });

  it("starts a workout only after the explicit inline button is pressed", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    const createWorkout = vi.spyOn(store, "getOrCreateCurrentWorkout");
    const context = runtime(store);

    await handleTelegramUpdate(callbackUpdate("workout_start"), context);

    expect(context.answered).toEqual([
      { callbackQueryId: "callback-1", showAlert: false },
    ]);
    expect(createWorkout).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
    );
    expect(context.sent.at(-1)?.text).toContain("Тренировка начата");
    expect(context.sent.at(-1)?.text).not.toContain("workout-1");
  });

  it("opens mode settings from TMA_URL", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/mode"), context);

    const markup = context.sent.at(-1)?.replyMarkup;
    const button =
      markup && "inline_keyboard" in markup
        ? markup.inline_keyboard[0]?.[0]
        : undefined;

    expect(button?.web_app?.url).toBe("https://lifeos.example/tma?screen=mode");
  });

  it("reports health sync status", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/healthsync_status"), context);

    expect(context.sent.at(-1)?.text).toContain("Health sync runs");
    expect(context.sent.at(-1)?.text).toContain("Success: <b>2</b>");
    expect(context.sent.at(-1)?.text).toContain("Failed: <b>1</b>");
    expect(context.sent.at(-1)?.text).toContain("score=85");
    expect(context.sent.at(-1)?.text).toContain("missing=stress");
  });

  it("logs manual health metrics with /health_log", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update(
        "/health_log steps:8000 sleep:7h rhr:62 weight:70.5 mood:7 energy:6",
      ),
      context,
    );

    expect(context.store.healthMetricPayloads).toHaveLength(1);
    expect(context.store.healthMetricPayloads[0]).toMatchObject({
      userId: "user-1",
      date: "2026-05-18",
      source: "telegram",
      metrics: [
        { type: "steps", value: 8000, unit: "steps" },
        { type: "sleep_minutes", value: 420, unit: "min" },
        { type: "resting_heart_rate", value: 62, unit: "bpm" },
        { type: "weight_kg", value: 70.5, unit: "kg" },
        { type: "mood_score", value: 7, unit: "score" },
        { type: "energy_score", value: 6, unit: "score" },
      ],
    });
    expect(context.sent.at(-1)?.text).toContain("Health metrics logged");
  });

  it("shows an honest health empty state", async () => {
    const context = runtime();
    context.store.healthSummary = {
      ...context.store.healthSummary,
      hasMetrics: false,
      steps: null,
      sleepMinutes: null,
      restingHeartRate: null,
      activeEnergyKcal: null,
      workoutMinutes: null,
      stressScore: null,
      moodScore: null,
      energyScore: null,
      sourceLabel: null,
      latestSource: null,
      sources: [],
    };

    await handleTelegramUpdate(update("/health"), context);

    expect(context.sent.at(-1)?.text).toContain("No Xiaomi Watch data yet");
    expect(context.sent.at(-1)?.text).toContain("/health_log");
  });

  it("shows health week with missing days", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/health_week"), context);

    expect(context.sent.at(-1)?.text).toContain("Health week");
    expect(context.sent.at(-1)?.text).toContain("Missing days: <b>1</b>");
    expect(context.sent.at(-1)?.text).toContain("2026-05-14");
  });

  it("creates a reminder and queues notification metadata", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update("/remind Review graph theory at:2026-07-06 08:00"),
      context,
    );

    expect(context.store.reminders).toMatchObject([
      {
        userId: "user-1",
        message: "Review graph theory",
        remindAt: "2026-07-06T08:00:00.000Z",
        channel: "telegram",
        status: "pending",
        metadataJson: {
          source: "telegram",
          command: "/remind",
          telegram_user_id: 30,
          chat_id: 20,
          message_id: 10,
        },
      },
    ]);
    expect(context.sent.at(-1)?.text).toContain("Reminder scheduled.");
  });

  it("rejects invalid reminder syntax with examples", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/remind someday maybe"), context);

    expect(context.sent.at(-1)?.text).toContain("Usage:");
    expect(context.sent.at(-1)?.text).toContain("in:30m");
  });

  it("parses relative reminder shortcuts", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update("/remind Review graph theory in:30m"),
      context,
    );
    await handleTelegramUpdate(update("/remind Stretch in:2h"), context);

    expect(
      context.store.reminders.map((reminder) => reminder.remindAt),
    ).toEqual(["2026-05-18T12:30:00.000Z", "2026-05-18T14:00:00.000Z"]);
  });

  it("parses explicit reminder times in Asia/Qyzylorda", async () => {
    const context = runtime();
    context.store.user = {
      ...context.store.user!,
      timezone: "Asia/Qyzylorda",
    };

    await handleTelegramUpdate(
      update("/remind Review graph theory at:2026-07-06 08:00"),
      context,
    );

    expect(context.store.reminders.at(-1)?.remindAt).toBe(
      "2026-07-06T03:00:00.000Z",
    );
  });

  it("parses tomorrow reminder times in Asia/Qyzylorda", async () => {
    const context = runtime();
    context.store.user = {
      ...context.store.user!,
      timezone: "Asia/Qyzylorda",
    };

    await handleTelegramUpdate(
      update("/remind Review graph theory tomorrow 19:00"),
      context,
    );

    expect(context.store.reminders.at(-1)?.remindAt).toBe(
      "2026-05-19T14:00:00.000Z",
    );
  });

  it("rejects reminder times in the past", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update("/remind Review graph theory at:2026-05-17 08:00"),
      context,
    );

    expect(context.store.reminders).toHaveLength(0);
    expect(context.sent.at(-1)?.text).toContain("must be in the future");
  });

  it("shows sources and upcoming reminders", async () => {
    const context = runtime();
    await handleTelegramUpdate(
      update("/remind Review graph theory in:30m"),
      context,
    );

    await handleTelegramUpdate(update("/sources"), context);
    expect(context.sent.at(-1)?.text).toContain("Obsidian Config");
    expect(context.sent.at(-1)?.text).toContain("Manual");
    expect(context.sent.at(-1)?.text).toContain("connected");

    await handleTelegramUpdate(update("/reminders"), context);
    expect(context.sent.at(-1)?.text).toContain("Предстоящие напоминания");
    expect(context.sent.at(-1)?.text).toContain("Review graph theory");
  });

  it("sets reminder mode with /reminder_mode", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/reminder_mode duolingo"), context);
    expect(context.store.reminderMode).toBe("duolingo");
    expect(context.sent.at(-1)?.text).toContain("Reminder mode set");

    await handleTelegramUpdate(update("/reminder_mode"), context);
    expect(context.sent.at(-1)?.text).toContain("duolingo");
  });

  it("cancels and snoozes reminders by short id", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update("/remind Review graph theory in:30m"),
      context,
    );
    const shortId = context.store.reminders[0]!.id.slice(0, 8);

    await handleTelegramUpdate(
      update(`/reminder snooze ${shortId} 10m`),
      context,
    );
    expect(context.store.reminders[0]!.remindAt).toBe(
      "2026-05-18T12:10:00.000Z",
    );
    expect(context.sent.at(-1)?.text).toContain("Snoozed reminder");

    await handleTelegramUpdate(update(`/reminder cancel ${shortId}`), context);
    expect(context.sent.at(-1)?.text).toContain("Cancelled reminder");
  });

  it("shows Google and ICS sync source statuses", async () => {
    const context = runtime();
    context.store.sources.push(
      {
        id: "source-google-calendar",
        userId: "user-1",
        sourceKey: "google_calendar",
        sourceType: "google",
        displayName: "Google Calendar",
        status: "connected",
        configJson: {},
        lastSyncAt: "2026-05-18T12:00:00.000Z",
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
      {
        id: "source-moodle",
        userId: "user-1",
        sourceKey: "moodle_ics",
        sourceType: "ics",
        displayName: "Moodle ICS",
        status: "connected",
        configJson: {},
        lastSyncAt: "2026-05-18T12:05:00.000Z",
        createdAt: "2026-05-18T00:00:00.000Z",
        updatedAt: "2026-05-18T00:00:00.000Z",
      },
    );

    await handleTelegramUpdate(update("/google_sync"), context);
    expect(context.sent.at(-1)?.text).toContain("Google Calendar");

    await handleTelegramUpdate(update("/ics_sync"), context);
    expect(context.sent.at(-1)?.text).toContain("Moodle ICS");
  });

  it("shows sync help and health sync status", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/sync"), context);
    expect(context.sent.at(-1)?.text).toContain("/sync health");

    await handleTelegramUpdate(update("/sync obsidian"), context);
    expect(context.sent.at(-1)?.text).toBe(
      "Obsidian config sync is planned for local Arch worker.",
    );

    await handleTelegramUpdate(update("/sync health"), context);
    expect(context.sent.at(-1)?.text).toContain("Health sync:");
    expect(context.sent.at(-1)?.text).toContain("Latest health bridge run");
  });

  it("sets manual mode from /mode set", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/mode set summer"), context);

    expect(context.store.setModes).toEqual([
      {
        mode: "summer",
        activeUntil: null,
      },
    ]);
    expect(context.sent.at(-1)?.text).toContain("Summer Mode");
    expect(context.sent.at(-1)?.text).toContain("Source: <b>manual</b>");
  });

  it("sets manual mode for today", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/mode set practice today"), context);

    expect(context.store.setModes).toEqual([
      {
        mode: "practice",
        activeUntil: "2026-05-19T00:00:00.000Z",
      },
    ]);
  });

  it("sets manual mode until a date", async () => {
    const context = runtime();

    await handleTelegramUpdate(
      update("/mode set summer_term until:2026-08-15"),
      context,
    );

    expect(context.store.setModes).toEqual([
      {
        mode: "summer_term",
        activeUntil: "2026-08-15T00:00:00.000Z",
      },
    ]);
  });

  it("clears manual mode from /mode auto", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/mode auto"), context);

    expect(context.store.clearedModes).toEqual(["user-1"]);
    expect(context.sent.at(-1)?.text).toContain(
      "Manual mode override cleared.",
    );
  });

  it("clears manual mode from /mode clear", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/mode clear"), context);

    expect(context.store.clearedModes).toEqual(["user-1"]);
    expect(context.sent.at(-1)?.text).toContain(
      "Manual mode override cleared.",
    );
  });

  it("shows the active study course", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/course"), context);

    expect(context.sent.at(-1)?.text).toContain("Discrete Mathematics");
    expect(context.sent.at(-1)?.text).toContain("DISCRETE-MATH-SUMMER-2026");
    expect(context.sent.at(-1)?.text).toContain("Прогресс: <b>0%</b>");
  });

  it("opens a requested study tab and routes study deadlines", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/study grades"), context);

    const markup = context.sent.at(-1)?.replyMarkup;
    expect(context.sent.at(-1)?.text).toContain("Открываю раздел «Оценки»");
    expect(
      markup && "inline_keyboard" in markup
        ? markup.inline_keyboard[0]?.[0]?.web_app?.url
        : undefined,
    ).toBe("https://lifeos.example/tma?screen=study&studyTab=grades");

    context.store.upcomingAssignmentDeadlines = {
      upcoming: [
        {
          id: "study-task-1",
          externalId: "study-ext-1",
          title: "Lab report",
          courseTitle: "Networks",
          dueAt: "2026-05-20T10:00:00.000Z",
          status: "active",
          score: null,
          maxScore: null,
          percentage: null,
        },
      ],
      overdue: [],
    };

    await handleTelegramUpdate(update("/study deadlines"), context);
    expect(context.sent.at(-1)?.text).toContain("Lab report");

    await handleTelegramUpdate(update("/study syllabi"), context);
    const syllabiMarkup = context.sent.at(-1)?.replyMarkup;
    expect(
      syllabiMarkup && "inline_keyboard" in syllabiMarkup
        ? syllabiMarkup.inline_keyboard[0]?.[0]?.web_app?.url
        : undefined,
    ).toBe("https://lifeos.example/tma?screen=study&studyTab=syllabi");

    await handleTelegramUpdate(update("/study map"), context);
    const mapMarkup = context.sent.at(-1)?.replyMarkup;
    expect(
      mapMarkup && "inline_keyboard" in mapMarkup
        ? mapMarkup.inline_keyboard[0]?.[0]?.web_app?.url
        : undefined,
    ).toBe("https://lifeos.example/tma?screen=study&studyTab=map");
    expect(
      mapMarkup && "inline_keyboard" in mapMarkup
        ? mapMarkup.inline_keyboard[1]?.[0]?.url
        : undefined,
    ).toBe("https://yuujiso.github.io/aitumap/");

    await handleTelegramUpdate(update("/study today"), context);
    expect(context.sent.at(-1)?.text).toContain("В недельном шаблоне");
  });

  it("updates active study course progress", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/course progress 42"), context);

    expect(context.store.courseProgressUpdates).toMatchObject([
      {
        userId: "user-1",
        courseId: "course-1",
        progressPercent: 42,
        lastStudiedOn: "2026-05-18",
      },
    ]);
    expect(context.sent.at(-1)?.text).toContain("Прогресс курса обновлён.");
    expect(context.sent.at(-1)?.text).toContain("Прогресс: <b>42%</b>");
  });

  it("records an active study course topic", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/course topic Graph coloring"), context);

    expect(context.store.entities).toMatchObject([
      {
        entityType: "review",
        domain: "study",
        status: "inbox",
        title: "Discrete Mathematics: Graph coloring",
        body: "Graph coloring",
        sourceCommand: "/course topic",
        linkedTable: "study_courses",
        linkedId: "course-1",
        metadata: {
          courseId: "course-1",
          courseCode: "DISCRETE-MATH-SUMMER-2026",
          priorityKey: "coursework",
          topic: "Graph coloring",
        },
      },
    ]);
    expect(context.store.syncEntityIds).toEqual(["entity-1"]);
    expect(context.sent.at(-1)?.text).toContain("Тема курса сохранена.");
  });

  it("replies with empty state when /deadlines has no items", async () => {
    const context = runtime();
    context.store.upcomingAssignmentDeadlines = { upcoming: [], overdue: [] };

    await handleTelegramUpdate(update("/deadlines"), context);

    expect(context.sent.at(-1)?.text).toBe("В LifeOS не найдено заданий с датой сдачи в этом периоде. У заданий без даты срок неизвестен.");
  });

  it("lists deadlines with local time, subject, completion percentage, and overdue block", async () => {
    const context = runtime();
    context.now = () => new Date("2026-09-28T18:00:00.000Z");
    context.store.user = {
      userId: "user-1",
      telegramUserId: 123,
      displayName: "User",
      username: "user",
      timezone: "Asia/Almaty", // UTC+5
      status: "active",
      role: "user",
    };

    context.store.upcomingAssignmentDeadlines = {
      upcoming: [
        {
          id: "task-1",
          externalId: "ext-1",
          title: "Database Project",
          courseTitle: "Database Management Systems",
          dueAt: "2026-09-30T18:59:00.000Z", // 23:59 in Asia/Almaty (2 days 5 hours remaining from Sept 28 18:00 UTC)
          status: "active",
          score: 8,
          maxScore: 10,
          percentage: 80,
        },
        {
          id: "task-2",
          externalId: "ext-2",
          title: "Lab 2",
          courseTitle: "Operating Systems",
          dueAt: "2026-10-01T10:00:00.000Z", // 15:00 in Asia/Almaty
          status: "active",
          score: null,
          maxScore: null,
          percentage: null,
        },
        {
          id: "task-3",
          externalId: "ext-3",
          title: "Quiz 3",
          courseTitle: "Calculus",
          dueAt: "2026-10-02T10:00:00.000Z",
          status: "active",
          score: 8.5,
          maxScore: null,
          percentage: null,
        },
      ],
      overdue: [
        {
          id: "task-4",
          externalId: "ext-4",
          title: "Homework 1",
          courseTitle: "Algorithms",
          dueAt: "2026-09-26T12:00:00.000Z",
          status: "active",
          score: null,
          maxScore: null,
          percentage: null,
        },
      ],
    };

    await handleTelegramUpdate(update("/deadlines"), context);

    const sent = context.sent.at(-1)?.text;
    expect(sent).toBeDefined();
    expect(sent).toContain("<b>Дедлайны:</b>");

    // Item 1: scored with max_score and percentage
    expect(sent).toContain("1. «Database Project»");
    expect(sent).toContain("Предмет: Database Management Systems");
    // 2026-09-30T18:59Z - 2026-09-28T18:00Z = 2 days 59 min → hours=0, shows '2 дн.'
    expect(sent).toContain("Дедлайн: 30.09.2026 23:59 (осталось 2 дн.)");
    expect(sent).toContain("Выполнено: 8/10 (80%)");

    // Item 2: not graded
    expect(sent).toContain("2. «Lab 2»");
    expect(sent).toContain("Предмет: Operating Systems");
    expect(sent).toContain("Дедлайн: 01.10.2026 15:00");
    expect(sent).toContain("Выполнено: ещё не оценено");

    // Item 3: score without max_score
    expect(sent).toContain("3. «Quiz 3»");
    expect(sent).toContain("Предмет: Calculus");
    expect(sent).toContain("Выполнено: 8.5");

    // Overdue block
    expect(sent).toContain("<b>Просроченные без оценки (за 7 дней):</b>");
    expect(sent).toContain("1. «Homework 1»");
    expect(sent).toContain("Предмет: Algorithms");
    expect(sent).toContain("просрочено на 2 дн. 6 ч");
    expect(sent).toContain("Выполнено: ещё не оценено");
  });

  it("button 'Дедлайны' invokes the exact same handler as /deadlines", async () => {
    const context = runtime();
    context.now = () => new Date("2026-09-28T18:00:00.000Z");
    context.store.upcomingAssignmentDeadlines = {
      upcoming: [
        {
          id: "task-1",
          externalId: "ext-1",
          title: "Exam Prep",
          courseTitle: "Physics",
          dueAt: "2026-09-30T10:00:00.000Z",
          status: "active",
          score: null,
          maxScore: null,
          percentage: null,
        },
      ],
      overdue: [],
    };

    // Slash command
    await handleTelegramUpdate(update("/deadlines"), context);
    const slashResponse = context.sent.at(-1)?.text;

    // Button press text "Дедлайны"
    await handleTelegramUpdate(update("Дедлайны"), context);
    const buttonResponse = context.sent.at(-1)?.text;

    expect(slashResponse).toBeDefined();
    expect(buttonResponse).toBe(slashResponse);
    expect(buttonResponse).toContain("«Exam Prep»");
  });

  it("splits long deadline lists across multiple messages by item boundaries", async () => {
    const context = runtime();
    context.now = () => new Date("2026-10-01T00:00:00.000Z");

    // Create 35 deadline items to easily exceed 4000 characters
    const upcoming = Array.from({ length: 35 }, (_, i) => ({
      id: `task-${i + 1}`,
      externalId: `ext-${i + 1}`,
      title: `Very Important Course Assignment Number ${i + 1} with Detailed Title`,
      courseTitle: `Department of Advanced Computer Science Course ${i + 1}`,
      dueAt: `2026-10-${String((i % 20) + 2).padStart(2, "0")}T18:00:00.000Z`,
      status: "active",
      score: i % 2 === 0 ? 85 : null,
      maxScore: i % 2 === 0 ? 100 : null,
      percentage: i % 2 === 0 ? 85 : null,
    }));

    context.store.upcomingAssignmentDeadlines = { upcoming, overdue: [] };

    await handleTelegramUpdate(update("/deadlines"), context);

    // Should have split into at least 2 messages
    expect(context.sent.length).toBeGreaterThanOrEqual(2);
    for (const msg of context.sent) {
      expect(msg.text.length).toBeLessThanOrEqual(4096);
    }

    // Verify first message has item 1 and last message has item 35
    expect(context.sent[0].text).toContain("1. «Very Important Course Assignment Number 1");
    expect(context.sent.at(-1)?.text).toContain("35. «Very Important Course Assignment Number 35");
  });

  it("splitTelegramMessages splits on block boundaries without truncating blocks", () => {
    const blocks = [
      "Header",
      "Item 1: AAAA",
      "Item 2: BBBB",
      "Item 3: CCCC",
      "Item 4: DDDD",
    ];
    // With maxLength 25, cannot fit more than 1-2 blocks per message
    const chunks = splitTelegramMessages(blocks, 25);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("\n\n")).toContain("Item 1: AAAA");
    expect(chunks.join("\n\n")).toContain("Item 4: DDDD");
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(25);
    }
  });

  it("tests deadline helper functions: formatCompletedStatus and formatTimeRemaining", () => {
    expect(formatCompletedStatus({ score: null, maxScore: null, percentage: null })).toBe("ещё не оценено");
    expect(formatCompletedStatus({ score: 8, maxScore: 10, percentage: 80 })).toBe("8/10 (80%)");
    expect(formatCompletedStatus({ score: 8, maxScore: 10, percentage: null })).toBe("8/10 (80%)");
    expect(formatCompletedStatus({ score: 9.5, maxScore: null, percentage: null })).toBe("9.5");
    expect(formatCompletedStatus({ score: 0, maxScore: 10, percentage: 0 })).toBe("0/10 (0%)");

    const now = new Date("2026-10-01T12:00:00.000Z");
    // 2 days 5 hours ahead
    expect(formatTimeRemaining("2026-10-03T17:00:00.000Z", now)).toBe("осталось 2 дн. 5 ч");
    // 3 hours 15 min ahead
    expect(formatTimeRemaining("2026-10-01T15:15:00.000Z", now)).toBe("осталось 3 ч 15 мин");
    // 25 min ahead
    expect(formatTimeRemaining("2026-10-01T12:25:00.000Z", now)).toBe("осталось 25 мин");
    // Overdue 2 days 3 hours
    expect(formatTimeRemaining("2026-09-29T09:00:00.000Z", now)).toBe("просрочено на 2 дн. 3 ч");
  });

  it("matches a bank line to a receipt through two acknowledged buttons", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    store.bankLines.push(testBankLine());
    store.receipts.push(testReceipt());
    const listLines = vi.spyOn(store, "listUnmatchedBankLines");
    const listReceipts = vi.spyOn(store, "listReceipts");
    const context = runtime(store);

    const bankMenu = update("Банк");
    bankMenu.message!.chat.id = 30;
    await handleTelegramUpdate(bankMenu, context);
    const bankMarkup = context.sent.at(-1)?.replyMarkup;
    expect(
      bankMarkup && "inline_keyboard" in bankMarkup
        ? bankMarkup.inline_keyboard[0]?.[0]?.callback_data
        : undefined,
    ).toBe("bank_match:aaaaaaaa");

    await handleTelegramUpdate(callbackUpdate("bank_match:aaaaaaaa"), context);
    const receiptMarkup = context.sent.at(-1)?.replyMarkup;
    const receiptCallback =
      receiptMarkup && "inline_keyboard" in receiptMarkup
        ? receiptMarkup.inline_keyboard[0]?.[0]?.callback_data
        : undefined;
    expect(receiptCallback).toBe("bank_match:aaaaaaaa:bbbbbbbbbbbb");
    expect(context.sent.at(-1)?.text).toContain("Выберите чек");
    expect(
      receiptMarkup && "inline_keyboard" in receiptMarkup
        ? receiptMarkup.inline_keyboard[0]?.[0]?.text
        : undefined,
    ).toContain("bbbbbbbbbbbb");
    expect(Buffer.byteLength(receiptCallback ?? "", "utf8")).toBeLessThanOrEqual(64);

    await handleTelegramUpdate(callbackUpdate(receiptCallback!), context);

    expect(context.answered).toEqual([
      { callbackQueryId: "callback-1", showAlert: false },
      { callbackQueryId: "callback-1", showAlert: false },
    ]);
    expect(store.reconciliations).toEqual([
      {
        userId: "user-1",
        lineId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        receiptId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      },
    ]);
    expect(listLines.mock.calls).toEqual([
      ["user-1", "user-1"],
      ["user-1", "user-1"],
      ["user-1", "user-1"],
    ]);
    expect(listReceipts.mock.calls).toEqual([["user-1"], ["user-1"]]);
    expect(context.sent.at(-1)?.text).toContain("сопоставлена с чеком");
  });

  it("acknowledges stale bank buttons without changing data", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    const context = runtime(store);

    await handleTelegramUpdate(callbackUpdate("bank_match:aaaaaaaa"), context);

    expect(context.answered).toHaveLength(1);
    expect(context.sent.at(-1)?.text).toContain("уже сопоставлена или недоступна");
    expect(store.reconciliations).toHaveLength(0);
  });

  it("offers the TMA receipt upload when no selectable receipt exists", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    store.bankLines.push(testBankLine());
    const context = runtime(store);

    await handleTelegramUpdate(callbackUpdate("bank_match:aaaaaaaa"), context);

    const markup = context.sent.at(-1)?.replyMarkup;
    expect(
      markup && "inline_keyboard" in markup
        ? markup.inline_keyboard[0]?.[0]?.web_app?.url
        : undefined,
    ).toBe("https://lifeos.example/tma?screen=finance");
  });

  it("does not resolve another user's receipt selector", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    store.bankLines.push(testBankLine());
    store.receipts.push(testReceipt({ userId: "user-2" }));
    const context = runtime(store);

    await handleTelegramUpdate(
      callbackUpdate("bank_match:aaaaaaaa:bbbbbbbbbbbb"),
      context,
    );

    expect(context.answered).toHaveLength(1);
    expect(store.reconciliations).toHaveLength(0);
    expect(context.sent.at(-1)?.text).toContain("Чек недоступен");
  });

  it("continues an authorized match if Telegram rejects the callback acknowledgement", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    store.bankLines.push(testBankLine());
    store.receipts.push(testReceipt());
    const context = runtime(store);
    context.telegram.answerCallbackQuery = async () => {
      throw new Error("expired callback");
    };
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      await handleTelegramUpdate(
        callbackUpdate("bank_match:aaaaaaaa:bbbbbbbbbbbb"),
        context,
      );
    } finally {
      warning.mockRestore();
    }

    expect(store.reconciliations).toHaveLength(1);
    expect(context.sent.at(-1)?.text).toContain("сопоставлена с чеком");
  });

  it.each([
    ["group", callbackUpdate("bank_match:aaaaaaaa", { chatType: "group", chatId: -100 })],
    ["another private chat", callbackUpdate("bank_match:aaaaaaaa", { chatId: 31 })],
    ["missing message", callbackUpdate("bank_match:aaaaaaaa", { includeMessage: false })],
  ])("acknowledges %s bank callbacks without loading private data", async (_name, incoming) => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    store.bankLines.push(testBankLine());
    const listLines = vi.spyOn(store, "listUnmatchedBankLines");
    const context = runtime(store);

    await handleTelegramUpdate(incoming, context);

    expect(context.answered).toMatchObject([
      { callbackQueryId: "callback-1", showAlert: true },
    ]);
    expect(context.sent).toHaveLength(0);
    expect(listLines).not.toHaveBeenCalled();
  });

  it("rejects a callback from a user other than the resolved profile", async () => {
    const store = new FakeStore();
    store.user = { ...store.user!, telegramUserId: 30 };
    store.bankLines.push(testBankLine());
    const listLines = vi.spyOn(store, "listUnmatchedBankLines");
    const context = runtime(store);

    await handleTelegramUpdate(
      callbackUpdate("bank_match:aaaaaaaa", { senderId: 31, chatId: 31 }),
      context,
    );

    expect(context.answered).toMatchObject([
      { callbackQueryId: "callback-1", showAlert: true },
    ]);
    expect(context.sent).toHaveLength(0);
    expect(listLines).not.toHaveBeenCalled();
    expect(store.reconciliations).toHaveLength(0);
  });

  it("acknowledges unsupported callback data", async () => {
    const context = runtime();

    await handleTelegramUpdate(callbackUpdate("unknown:action"), context);

    expect(context.answered).toMatchObject([
      { callbackQueryId: "callback-1", showAlert: true },
    ]);
    expect(context.sent).toHaveLength(0);
  });

  it("treats slash-prefixed file paths as implicit captures", async () => {
    const context = runtime();

    await handleTelegramUpdate(update("/usr/bin/local"), context);

    expect(context.store.entities.at(-1)).toMatchObject({
      entityType: "capture",
      title: "/usr/bin/local",
      body: "/usr/bin/local",
      sourceCommand: "/cap",
    });
    expect(context.sent.at(-1)?.text).toContain("Saved <b>capture</b>");
  });

  it("does not create records for unlinked Telegram users", async () => {
    const store = new FakeStore();
    store.user = null;
    const context = runtime(store);

    await handleTelegramUpdate(update("/cap private note"), context);

    expect(context.store.entities).toHaveLength(0);
    expect(context.sent.at(-1)?.text).toContain("Send /start");
  });
});

describe("Telegram /web authentication", () => {
  it("persists a login hash before sending a two-minute link in a private chat", async () => {
    const context = runtime();
    context.webDashboardUrl = "https://lifeos.example/web";
    context.webSessionSecret = "test-web-secret";
    const issued = vi.spyOn(context.store, "issueWebLoginToken");
    await handleTelegramUpdate(update("/web"), context);
    expect(issued).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/) }));
    const markup = context.sent.at(-1)?.replyMarkup;
    const button = markup && "inline_keyboard" in markup ? markup.inline_keyboard[0]?.[0] : undefined;
    expect(button?.url).toContain("https://lifeos.example/web/login?token=");
    expect(context.sent.at(-1)?.text).toContain("2 минуты");
  });
  it("does not post personal login links in group chats", async () => {
    const context = runtime();
    context.webDashboardUrl = "https://lifeos.example/web";
    context.webSessionSecret = "test-web-secret";
    const issued = vi.spyOn(context.store, "issueWebLoginToken");
    const message = update("/web");
    message.message!.chat.type = "group";
    await handleTelegramUpdate(message, context);
    expect(issued).not.toHaveBeenCalled();
    expect(context.sent.at(-1)?.replyMarkup).toBeUndefined();
  });
});


it("redacts login-link delivery errors before they reach webhook logging", async () => {
  const context = runtime();
  context.webDashboardUrl = "https://lifeos.example/web";
  context.webSessionSecret = "test-web-secret";
  context.telegram.sendMessage = async (input) => {
    throw new Error(JSON.stringify(input));
  };
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(handleTelegramUpdate(update("/web"), context)).rejects.toThrow("Web login delivery failed");
    expect(JSON.stringify(log.mock.calls)).not.toContain("token=");
  } finally {
    log.mockRestore();
  }
});
