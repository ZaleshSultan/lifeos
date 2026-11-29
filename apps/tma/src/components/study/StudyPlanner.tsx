import { EcosystemLink } from "./EcosystemLink";
import { useContext, useEffect, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CalendarDays, Check, RefreshCw } from "lucide-react";
import type { DailyLifePreferences } from "../../../../../packages/core/src/daily-life.js";
import type {
  StudyPlannerSettings,
  StudyPlannerWorkItem,
} from "../../../../../packages/core/src/study-planner.js";
import { parseStudyPlannerMutation } from "../../../../../packages/core/src/study-planner-state.js";
import {
  studyPlannerQueryKey,
  useSaveStudyPlanner,
  useStudyPlanner,
  type StudyPlannerAction,
  type StudyPlannerWorkspace,
} from "../../api/study-planner";
import { ApiError, apiErrorMessage, request } from "../../api/client";
import { dailyLifeRequest, useDailyPreferences } from "../../api/daily-life";
import {
  DraftOwnerContext,
  readSessionDraft,
  useDraftStorageKey,
  writeSessionDraft,
} from "../../lib/session-draft";
import { ErrorPanel, LoadingPanel } from "../AsyncState";
import { academicInputTimestamp, localAcademicInput } from "./academic-import";
import { academicDateTime } from "./academic-ui";
import styles from "./StudyPlanner.module.css";

const kindLabels = {
  reading: "Чтение к паре",
  assignment: "Асаймент",
  exam_preparation: "Подготовка к экзамену",
  task: "Личная задача",
};
const fixedLabels: Record<string, string> = {
  class: "Пара",
  gym: "Зал",
  personal: "Личный план",
  event: "Событие",
  calendar: "Календарь",
  exam: "Экзамен",
};

interface WorkDraft {
  id: string;
  title: string;
  kind: StudyPlannerWorkItem["kind"];
  courseId: string;
  due: string;
  lesson: string;
  minutes: string;
  sourceRef: string;
}
interface CommitmentDraft {
  id: string;
  title: string;
  kind: "gym" | "personal" | "event";
  start: string;
  end: string;
}
interface PlannerDrafts {
  work: WorkDraft;
  commitment: CommitmentDraft;
  settings: StudyPlannerSettings | null;
  importText: string;
  estimates?: Record<string, string>;
}
const emptyWork = (): WorkDraft => ({
  id: "",
  title: "",
  kind: "reading",
  courseId: "",
  due: "",
  lesson: "",
  minutes: "",
  sourceRef: "",
});
const emptyCommitment = (): CommitmentDraft => ({
  id: "",
  title: "",
  kind: "gym",
  start: "",
  end: "",
});
function validDrafts(value: unknown): value is PlannerDrafts {
  if (!value || typeof value !== "object") return false;
  const v = value as PlannerDrafts;
  return Boolean(
    v.work &&
    v.commitment &&
    typeof v.importText === "string" &&
    (v.estimates === undefined ||
      (v.estimates !== null &&
        typeof v.estimates === "object" &&
        !Array.isArray(v.estimates) &&
        Object.values(v.estimates).every(
          (value) => typeof value === "string",
        ))) &&
    [
      "id",
      "title",
      "kind",
      "courseId",
      "due",
      "lesson",
      "minutes",
      "sourceRef",
    ].every((k) => typeof v.work[k as keyof WorkDraft] === "string") &&
    Object.hasOwn(kindLabels, v.work.kind) &&
    ["id", "title", "kind", "start", "end"].every(
      (k) => typeof v.commitment[k as keyof CommitmentDraft] === "string",
    ) &&
    ["gym", "personal", "event"].includes(v.commitment.kind) &&
    (v.settings === null ||
      (typeof v.settings === "object" &&
        [
          "horizonDays",
          "dayStartHour",
          "dayEndHour",
          "maxStudyMinutesPerDay",
          "blockMinutes",
          "breakMinutes",
          "transitionMinutes",
          "deadlineBufferMinutes",
        ].every((k) =>
          Number.isFinite(v.settings?.[k as keyof StudyPlannerSettings]),
        ))),
  );
}
function plannerError(error: unknown): string {
  if (error instanceof ApiError && error.status === 409)
    return "План изменился в другой сессии. Сохранённая версия обновлена; твои поля остались на экране. Проверь их перед повторным сохранением.";
  if (error instanceof ApiError && [400, 413].includes(error.status))
    return "Проверь даты, длительность и данные выбранного предмета. Изменения не сохранены.";
  return apiErrorMessage(error);
}
function time(value: string, timezone: string) {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}
function dateLabel(date: string, long = false) {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "UTC",
    weekday: long ? "long" : "short",
    day: "numeric",
    month: "short",
  }).format(new Date(date + "T12:00:00Z"));
}

function Notifications() {
  const preferences = useDailyPreferences();
  const cache = useQueryClient();
  const owner = useContext(DraftOwnerContext);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [morningTime, setMorningTime] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const save = useMutation({
    mutationFn: (input: DailyLifePreferences) =>
      dailyLifeRequest<DailyLifePreferences>("daily-life/preferences", {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    async onSuccess(result) {
      cache.setQueryData(["daily-life-preferences", owner], result);
      setEnabled(null);
      setMorningTime(null);
      setNotice("Утренние сообщения настроены.");
      await cache.invalidateQueries({ queryKey: studyPlannerQueryKey });
    },
    onError() {
      void preferences.refetch();
    },
  });
  const prefs = preferences.data;
  return (
    <details className={styles.panel}>
      <summary>Утренний план в Telegram</summary>
      <p className={styles.muted}>
        LifeOS включит учебные блоки и близкие дедлайны в общую утреннюю сводку.
      </p>
      {!prefs ? (
        <p className={styles.muted}>
          {preferences.isError
            ? "Не удалось загрузить настройки уведомлений."
            : "Загружаем настройки…"}
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setNotice("");
            save.mutate({
              ...prefs,
              morningEnabled: enabled ?? prefs.morningEnabled,
              morningTime: morningTime ?? prefs.morningTime,
            });
          }}
        >
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={enabled ?? prefs.morningEnabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Присылать утреннюю сводку
          </label>
          <label className={styles.field}>
            Время по часовому поясу LifeOS
            <input
              className={styles.input}
              type="time"
              required
              value={morningTime ?? prefs.morningTime}
              onChange={(e) => setMorningTime(e.target.value)}
            />
          </label>
          <p className={styles.hint}>
            Тихие часы: {prefs.quietStart}–{prefs.quietEnd}. Они действуют и для
            учебного плана.
          </p>
          <div className={styles.actions}>
            <button
              className={styles.button}
              type="submit"
              disabled={save.isPending}
            >
              {save.isPending ? "Сохраняем…" : "Сохранить уведомления"}
            </button>
          </div>
        </form>
      )}
      {save.isError && (
        <p role="alert" className={styles.error}>
          {plannerError(save.error)}
        </p>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
    </details>
  );
}

function AgataConnection() {
  const [credential, setCredential] = useState<{
    token: string;
    expiresAt: string;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const connect = useMutation({
    mutationFn: () =>
      request<{ token: string; expiresAt: string }>(
        "/api/tma/study/planner/connection",
        { method: "POST", body: "{}" },
      ),
    onSuccess(result) {
      setCredential(result);
      setNotice("");
    },
  });
  const revoke = useMutation({
    mutationFn: () =>
      request("/api/tma/study/planner/connection", { method: "DELETE" }),
    onSuccess() {
      setCredential(null);
      setNotice("Доступ Агаты к плану отозван.");
    },
  });
  return (
    <details className={styles.panel}>
      <summary>Подключение Агаты</summary>
      <p className={styles.muted}>
        Агата сможет читать этот же план и объяснять, чем заняться дальше.
        Подключение нужно завершить в её локальных настройках.
      </p>
      <div className={styles.actions}>
        <button
          className={styles.button}
          type="button"
          disabled={connect.isPending || revoke.isPending}
          onClick={() => connect.mutate()}
        >
          Создать доступ на чтение
        </button>
        <button
          className={styles.button}
          type="button"
          disabled={connect.isPending || revoke.isPending}
          onClick={() => revoke.mutate()}
        >
          Отозвать доступ
        </button>
      </div>
      {credential && (
        <div>
          <p className={styles.hint}>
            Сохрани этот ключ в настройках Агаты. Он показан только сейчас;
            новый ключ заменит предыдущий.
          </p>
          <p className={styles.secret}>{credential.token}</p>
          <p className={styles.hint}>
            Срок доступа:{" "}
            {new Date(credential.expiresAt).toLocaleDateString("ru-RU")}.
          </p>
          <button
            type="button"
            className={styles.button}
            onClick={() => setCredential(null)}
          >
            Скрыть ключ
          </button>
        </div>
      )}
      {(connect.isError || revoke.isError) && (
        <p role="alert" className={styles.error}>
          {plannerError(connect.error ?? revoke.error)}
        </p>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
    </details>
  );
}

function WorkProgress({
  item,
  busy,
  onSave,
}: {
  item: StudyPlannerWorkItem;
  busy: boolean;
  onSave: (completedMinutes: number) => Promise<boolean>;
}) {
  const [minutes, setMinutes] = useState("");
  return (
    <form
      className={styles.progress}
      onSubmit={async (e) => {
        e.preventDefault();
        const value = Number(minutes);
        if (
          Number.isInteger(value) &&
          value > 0 &&
          (await onSave(item.completedMinutes + value))
        )
          setMinutes("");
      }}
    >
      <label className={styles.field}>
        Ещё потрачено, мин
        <input
          type="number"
          className={styles.input}
          min={1}
          max={1440}
          step={1}
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
          required
        />
      </label>
      <button
        type="submit"
        className={styles.button}
        disabled={busy || !minutes}
      >
        Записать
      </button>
    </form>
  );
}

function WorkEstimate({
  item,
  value,
  changed,
  busy,
  onChange,
  onSave,
  onReset,
}: {
  item: StudyPlannerWorkItem;
  value: string;
  changed: boolean;
  busy: boolean;
  onChange: (value: string) => void;
  onSave: () => Promise<void>;
  onReset: () => void;
}) {
  const hintId = `study-effort-hint-${item.id}`;
  return (
    <div>
      <form
        className={styles.progress}
        aria-label={`Оценка подготовки: ${item.title}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && changed) void onSave();
        }}
      >
        <label className={styles.field}>
          Всего на подготовку, мин
          <input
            name={`estimatedMinutes:${item.id}`}
            type="number"
            className={styles.input}
            min={Math.max(1, item.completedMinutes)}
            max={10080}
            step={1}
            value={value}
            placeholder="Неизвестно"
            aria-describedby={hintId}
            disabled={busy}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
        <button
          type="submit"
          className={styles.button}
          disabled={busy || !changed}
        >
          Сохранить оценку
        </button>
        {changed && (
          <button
            type="button"
            className={styles.button}
            disabled={busy}
            onClick={onReset}
          >
            Отменить изменение
          </button>
        )}
      </form>
      <p id={hintId} className={styles.hint}>
        Оценка для плана LifeOS включает уже потраченное время. Пустое поле —
        длительность пока неизвестна.
      </p>
    </div>
  );
}

export function StudyPlanner(props: {
  initial?: StudyPlannerWorkspace;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const owner = useContext(DraftOwnerContext);
  return <PlannerEditor key={owner ?? "current-session"} {...props} />;
}

function PlannerEditor({
  initial,
  onDirtyChange,
}: {
  initial?: StudyPlannerWorkspace;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const query = useStudyPlanner(initial);
  const save = useSaveStudyPlanner();
  const storageKey = useDraftStorageKey("study-planner");
  const [drafts, setDrafts] = useState<PlannerDrafts>(
    () =>
      readSessionDraft(storageKey, validDrafts) ?? {
        work: emptyWork(),
        commitment: emptyCommitment(),
        settings: null,
        importText: "",
      },
  );
  const [selectedDate, setSelectedDate] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<StudyPlannerWorkItem[] | null>(null);
  const dirty = Boolean(
    drafts.work.title ||
    drafts.work.sourceRef ||
    drafts.work.due ||
    drafts.work.lesson ||
    drafts.work.minutes ||
    drafts.commitment.title ||
    drafts.commitment.start ||
    drafts.commitment.end ||
    drafts.settings ||
    drafts.importText ||
    Object.keys(drafts.estimates ?? {}).length,
  );
  useEffect(() => {
    writeSessionDraft(storageKey, dirty ? drafts : undefined);
  }, [storageKey, drafts, dirty]);
  useEffect(() => {
    onDirtyChange?.(dirty || save.isPending);
  }, [dirty, save.isPending, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  const workspace = query.data;

  async function apply(action: StudyPlannerAction, message = "План обновлён.") {
    if (!workspace || save.isPending) return false;
    setError("");
    setNotice("");
    try {
      await save.mutateAsync({
        ...action,
        expectedRevision: workspace.state.revision,
      });
      setNotice(message);
      return true;
    } catch (failure) {
      setError(plannerError(failure));
      if (failure instanceof ApiError && failure.status === 409)
        await query.refetch();
      return false;
    }
  }
  if (query.isLoading) return <LoadingPanel title="Собираем учебный план…" />;
  if (!workspace)
    return (
      <ErrorPanel
        title="Не удалось загрузить учебный план"
        detail={apiErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  const data = workspace;
  const day = data.days.find((d) => d.date === selectedDate) ?? data.days[0];
  const work = drafts.work;
  const commitment = drafts.commitment;
  const settings = drafts.settings ?? data.state.settings;
  const setWork = (next: Partial<WorkDraft>) =>
    setDrafts((d) => ({ ...d, work: { ...d.work, ...next } }));
  const setCommitment = (next: Partial<CommitmentDraft>) =>
    setDrafts((d) => ({ ...d, commitment: { ...d.commitment, ...next } }));
  const setSetting = (key: keyof StudyPlannerSettings, value: number) =>
    setDrafts((d) => ({
      ...d,
      settings: { ...(d.settings ?? data.state.settings), [key]: value },
    }));
  const setEstimate = (item: StudyPlannerWorkItem, value?: string) =>
    setDrafts((draft) => {
      const estimates = { ...draft.estimates };
      const saved =
        item.estimatedMinutes === null ? "" : String(item.estimatedMinutes);
      if (value === undefined || value === saved) delete estimates[item.id];
      else estimates[item.id] = value;
      return { ...draft, estimates };
    });
  const groups = new Map<string, StudyPlannerWorkItem[]>();
  for (const item of [...data.workItems]
    .filter((i) => i.status !== "cancelled")
    .sort((a, b) =>
      (a.classStartsAt ?? a.dueAt ?? "9999").localeCompare(
        b.classStartsAt ?? b.dueAt ?? "9999",
      ),
    )) {
    const key = item.courseTitle || "Личные задачи";
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const timeline = day
    ? [
        ...day.commitments.map((event) => ({
          type: "fixed" as const,
          id: event.id,
          startsAt: event.startsAt,
          endsAt: event.endsAt,
          title: event.title,
          label: fixedLabels[event.kind] ?? "Занято",
          detail: "",
          reason: "",
        })),
        ...day.blocks.map((block) => ({
          type: "planned" as const,
          id: block.id,
          startsAt: block.startsAt,
          endsAt: block.endsAt,
          title: block.title,
          label: kindLabels[block.kind],
          detail: [
            block.courseTitle,
            `${block.minutes} мин`,
            block.estimated ? "время оценочное" : null,
          ]
            .filter(Boolean)
            .join(" · "),
          reason: block.reason,
        })),
      ].sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    : [];

  async function saveWork(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const id = work.id || crypto.randomUUID();
      setWork({ id });
      const previous = data.state.items.find((item) => item.id === id);
      const item: StudyPlannerWorkItem = {
        id,
        title: work.title.trim(),
        kind: work.kind,
        courseId: work.courseId || null,
        courseTitle:
          data.courses.find((c) => c.id === work.courseId)?.title ?? null,
        dueAt: work.due
          ? academicInputTimestamp(work.due, data.timezone)
          : null,
        classStartsAt: work.lesson
          ? academicInputTimestamp(work.lesson, data.timezone)
          : null,
        estimatedMinutes: work.minutes.trim() ? Number(work.minutes) : null,
        completedMinutes: previous?.completedMinutes ?? 0,
        status: previous?.status ?? "open",
        source: previous?.source ?? "manual",
        sourceRef: work.sourceRef.trim() || null,
      };
      if (
        await apply(
          { action: "upsert_item", item },
          "Материал добавлен в учебный план.",
        )
      )
        setDrafts((d) => ({ ...d, work: emptyWork() }));
    } catch {
      setError("Проверь дату и время в часовом поясе LifeOS.");
    }
  }
  async function saveEstimate(item: StudyPlannerWorkItem, value: string) {
    const estimatedMinutes = value.trim() ? Number(value) : null;
    if (
      estimatedMinutes !== null &&
      (!Number.isSafeInteger(estimatedMinutes) ||
        estimatedMinutes < Math.max(1, item.completedMinutes) ||
        estimatedMinutes > 10080)
    ) {
      setError(
        `Укажи общее время подготовки целым числом от ${Math.max(1, item.completedMinutes)} до 10080 минут или оставь поле пустым.`,
      );
      return;
    }
    if (
      await apply(
        { action: "estimate_item", id: item.id, estimatedMinutes },
        "Оценка времени сохранена в плане LifeOS. Подготовка перераспределена.",
      )
    )
      setDrafts((draft) => {
        const estimates = { ...draft.estimates };
        if (estimates[item.id] === value) delete estimates[item.id];
        return { ...draft, estimates };
      });
  }
  async function saveCommitment(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const id = commitment.id || crypto.randomUUID();
      setCommitment({ id });
      const startsAt = academicInputTimestamp(commitment.start, data.timezone);
      const endsAt = academicInputTimestamp(commitment.end, data.timezone);
      if (endsAt <= startsAt) throw new Error();
      if (
        await apply(
          {
            action: "upsert_commitment",
            commitment: {
              id,
              title: commitment.title.trim(),
              kind: commitment.kind,
              startsAt,
              endsAt,
            },
          },
          "Время события учтено. Подготовка перераспределена.",
        )
      )
        setDrafts((d) => ({ ...d, commitment: emptyCommitment() }));
    } catch {
      setError(
        "Проверь начало и окончание события. Окончание должно быть позже начала.",
      );
    }
  }
  return (
    <div className={styles.shell} data-study-planner="">
      <header className={styles.header}>
        <div>
          <h2>План подготовки</h2>
          <p className={styles.muted}>
            Чтение, асайменты и свободное время · {data.timezone}
          </p>
        </div>
        <button
          className={styles.button}
          type="button"
          onClick={() => void query.refetch()}
          disabled={query.isFetching || save.isPending}
        >
          <RefreshCw size={16} aria-hidden="true" />
          {query.isFetching ? "Обновляем…" : "Пересчитать"}
        </button>
      </header>
      {query.isError && (
        <ErrorPanel
          title="Не удалось обновить план"
          detail="Показана предыдущая версия. Введённые данные сохранены на экране."
          onRetry={() => void query.refetch()}
        />
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
      {data.warnings.length > 0 && (
        <div className={styles.warning}>
          <strong>Что учесть в плане</strong>
          <ul>
            {data.warnings.map((warning, i) => (
              <li key={i}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      <section className={styles.panel} aria-label="Рекомендация на день">
        <p className={styles.briefing}>
          {data.briefing ||
            "Добавь материалы и планы, чтобы распределить подготовку."}
        </p>
      </section>
      <section className={styles.panel} aria-label="План по дням">
        <div className={styles.days} aria-label="Выбор дня">
          {data.days.map((d) => (
            <button
              key={d.date}
              type="button"
              className={styles.button}
              aria-pressed={day?.date === d.date}
              onClick={() => setSelectedDate(d.date)}
            >
              {d.date === data.date ? "Сегодня" : dateLabel(d.date)}
              <small>{d.plannedMinutes} мин подготовки</small>
            </button>
          ))}
        </div>
        {day && (
          <>
            <h3>{dateLabel(day.date, true)}</h3>
            <p className={styles.hint}>
              Подготовка: {day.plannedMinutes} мин. Свободное время до
              распределения: {Math.floor(day.availableMinutes)} мин.
            </p>
          </>
        )}
        {timeline.length ? (
          <ol className={styles.timeline}>
            {timeline.map((entry) => (
              <li
                className={
                  entry.type === "fixed" ? styles.fixed : styles.planned
                }
                key={`${entry.type}:${entry.id}`}
              >
                <div className={styles.row}>
                  <span className={styles.time}>
                    {localAcademicInput(entry.startsAt, data.timezone).slice(
                      0,
                      10,
                    ) === day?.date &&
                    localAcademicInput(entry.endsAt, data.timezone).slice(
                      0,
                      10,
                    ) === day?.date
                      ? `${time(entry.startsAt, data.timezone)}–${time(entry.endsAt, data.timezone)}`
                      : `${academicDateTime(entry.startsAt, data.timezone)} — ${academicDateTime(entry.endsAt, data.timezone)}`}
                  </span>
                  <span className={styles.tag}>
                    {entry.type === "fixed"
                      ? entry.label
                      : "Подготовка · " + entry.label}
                  </span>
                </div>
                <strong>{entry.title}</strong>
                {entry.detail && <p className={styles.muted}>{entry.detail}</p>}
                {entry.reason && <p className={styles.hint}>{entry.reason}</p>}
              </li>
            ))}
          </ol>
        ) : (
          <p className={styles.muted}>
            На этот день нет записанных событий и учебных блоков.
          </p>
        )}
        <p className={styles.hint}>
          План пересчитывается по оставшейся работе. Завершение блока не
          отмечается автоматически по часам.
        </p>
      </section>
      <section className={styles.panel}>
        <h3>Материалы и задания</h3>
        <p className={styles.hint}>
          Чтение привязано к времени пары. Отметка готовности относится к
          подготовке; работу в LMS нужно отправить отдельно.
        </p>
        {!groups.size && (
          <p className={styles.muted}>
            Пока нет материалов. Добавь чтение или импортируй подготовленный
            план из силабуса.
          </p>
        )}
        {[...groups].map(([course, items]) => (
          <div key={course} className={styles.group}>
            <h4>{course}</h4>
            <ul className={styles.workList}>
              {items.map((item) => (
                <li
                  key={item.id}
                  className={item.status === "done" ? styles.done : undefined}
                >
                  <span className={styles.tag}>
                    {kindLabels[item.kind]}
                    {item.status === "done" ? " · выполнено" : ""}
                  </span>
                  <strong className={styles.workTitle}>{item.title}</strong>
                  {item.sourceRef && (
                    <p className={styles.muted}>Материал: {item.sourceRef}</p>
                  )}
                  <p className={styles.hint}>
                    {item.classStartsAt
                      ? "К паре: " +
                        academicDateTime(item.classStartsAt, data.timezone)
                      : item.dueAt
                        ? "Срок: " + academicDateTime(item.dueAt, data.timezone)
                        : "Срок пока не указан"}
                  </p>
                  <p className={styles.hint}>
                    Сделано: {item.completedMinutes} мин
                    {item.estimatedMinutes !== null
                      ? ` из ${item.estimatedMinutes}`
                      : " · длительность оценочная"}
                    .
                  </p>
                  <div className={styles.actions}>
                    <button
                      className={styles.button}
                      type="button"
                      disabled={save.isPending}
                      onClick={() =>
                        void apply(
                          {
                            action: "complete_item",
                            id: item.id,
                            done: item.status !== "done",
                          },
                          item.status === "done"
                            ? "Работа возвращена в план."
                            : "Подготовка отмечена выполненной.",
                        )
                      }
                    >
                      <Check size={15} aria-hidden="true" />
                      {item.status === "done"
                        ? "Вернуть в план"
                        : "Подготовка готова"}
                    </button>
                    {data.state.items.some((i) => i.id === item.id) && (
                      <button
                        className={styles.button}
                        type="button"
                        disabled={save.isPending}
                        onClick={() => {
                          setDrafts((d) => ({
                            ...d,
                            work: {
                              id: item.id,
                              title: item.title,
                              kind: item.kind,
                              courseId: item.courseId ?? "",
                              due: localAcademicInput(
                                item.dueAt,
                                data.timezone,
                              ),
                              lesson: localAcademicInput(
                                item.classStartsAt ?? null,
                                data.timezone,
                              ),
                              minutes:
                                item.estimatedMinutes === null
                                  ? ""
                                  : String(item.estimatedMinutes),
                              sourceRef: item.sourceRef ?? "",
                            },
                          }));
                          document
                            .getElementById("study-work-editor")
                            ?.setAttribute("open", "");
                          document
                            .getElementById("study-work-editor")
                            ?.scrollIntoView({ block: "start" });
                        }}
                      >
                        Изменить
                      </button>
                    )}
                  </div>
                  {!data.state.items.some((i) => i.id === item.id) && (
                    <WorkEstimate
                      item={item}
                      value={
                        drafts.estimates?.[item.id] ??
                        (item.estimatedMinutes === null
                          ? ""
                          : String(item.estimatedMinutes))
                      }
                      changed={Object.hasOwn(drafts.estimates ?? {}, item.id)}
                      busy={save.isPending}
                      onChange={(value) => setEstimate(item, value)}
                      onReset={() => setEstimate(item)}
                      onSave={() =>
                        saveEstimate(item, drafts.estimates?.[item.id] ?? "")
                      }
                    />
                  )}
                  {item.status === "open" && (
                    <WorkProgress
                      item={item}
                      busy={save.isPending}
                      onSave={(completedMinutes) =>
                        apply(
                          {
                            action: "complete_item",
                            id: item.id,
                            completedMinutes,
                          },
                          "Время подготовки записано.",
                        )
                      }
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <details className={styles.panel} id="study-work-editor">
        <summary>
          <BookOpen size={18} aria-hidden="true" />
          {work.id ? "Изменить материал" : "Добавить чтение или задание"}
        </summary>
        <form onSubmit={saveWork}>
          <div className={styles.fields}>
            <label className={`${styles.field} ${styles.full}`}>
              Что сделать
              <input
                className={styles.input}
                required
                maxLength={300}
                value={work.title}
                onChange={(e) => setWork({ title: e.target.value })}
                placeholder="Прочитать главу 3 и разобрать примеры"
              />
            </label>
            <label className={styles.field}>
              Тип
              <select
                className={styles.input}
                value={work.kind}
                onChange={(e) =>
                  setWork({ kind: e.target.value as WorkDraft["kind"] })
                }
              >
                {Object.entries(kindLabels).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              Предмет
              <select
                className={styles.input}
                value={work.courseId}
                onChange={(e) => setWork({ courseId: e.target.value })}
              >
                <option value="">Личная задача / без предмета</option>
                {data.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
            <label className={`${styles.field} ${styles.full}`}>
              Ссылка, глава или страницы
              <textarea
                className={styles.input}
                maxLength={1000}
                value={work.sourceRef}
                onChange={(e) => setWork({ sourceRef: e.target.value })}
                placeholder="Название учебника, глава 3, стр. 40–58"
              />
            </label>
            <label className={styles.field}>
              К какой паре
              <input
                className={styles.input}
                type="datetime-local"
                value={work.lesson}
                onChange={(e) => setWork({ lesson: e.target.value })}
              />
            </label>
            <label className={styles.field}>
              Дедлайн, если задан
              <input
                className={styles.input}
                type="datetime-local"
                value={work.due}
                onChange={(e) => setWork({ due: e.target.value })}
              />
            </label>
            <label className={styles.field}>
              Примерно минут на всё
              <input
                className={styles.input}
                type="number"
                min={1}
                max={10080}
                step={1}
                value={work.minutes}
                onChange={(e) => setWork({ minutes: e.target.value })}
                placeholder="Не знаю"
              />
            </label>
          </div>
          <p className={styles.hint}>
            Все даты и часы вводятся для {data.timezone}. Неизвестную
            длительность можно оставить пустой.
          </p>
          <div className={styles.actions}>
            <button
              type="submit"
              className={`${styles.button} ${styles.primary}`}
              disabled={save.isPending}
            >
              {save.isPending ? "Сохраняем…" : "Сохранить в план"}
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={save.isPending}
              onClick={() => setDrafts((d) => ({ ...d, work: emptyWork() }))}
            >
              Очистить поля
            </button>
          </div>
        </form>
      </details>
      <details className={styles.panel}>
        <summary>
          <CalendarDays size={18} aria-hidden="true" />
          Зал и личные планы
        </summary>
        <p className={styles.muted}>
          Добавь время тренировки, встречи или хакатона. Учебные блоки займут
          оставшиеся промежутки.
        </p>
        {data.state.commitments.length > 0 && (
          <ul className={styles.workList}>
            {data.state.commitments.map((entry) => (
              <li key={entry.id}>
                <strong className={styles.workTitle}>{entry.title}</strong>
                <p className={styles.hint}>
                  {academicDateTime(entry.startsAt, data.timezone)} —{" "}
                  {academicDateTime(entry.endsAt, data.timezone)}
                </p>
                <button
                  className={styles.button}
                  type="button"
                  disabled={save.isPending}
                  onClick={() =>
                    void apply(
                      { action: "remove_commitment", id: entry.id },
                      "Личный блок убран из плана.",
                    )
                  }
                >
                  Убрать из плана
                </button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={saveCommitment}>
          <div className={styles.fields}>
            <label className={`${styles.field} ${styles.full}`}>
              Событие
              <input
                className={styles.input}
                maxLength={300}
                required
                value={commitment.title}
                onChange={(e) => setCommitment({ title: e.target.value })}
                placeholder="Зал или хакатон"
              />
            </label>
            <label className={styles.field}>
              Категория
              <select
                className={styles.input}
                value={commitment.kind}
                onChange={(e) =>
                  setCommitment({
                    kind: e.target.value as CommitmentDraft["kind"],
                  })
                }
              >
                <option value="gym">Зал</option>
                <option value="personal">Личные планы</option>
                <option value="event">Хакатон / событие</option>
              </select>
            </label>
            <span />
            <label className={styles.field}>
              Начало
              <input
                className={styles.input}
                required
                type="datetime-local"
                value={commitment.start}
                onChange={(e) => setCommitment({ start: e.target.value })}
              />
            </label>
            <label className={styles.field}>
              Окончание
              <input
                className={styles.input}
                required
                type="datetime-local"
                value={commitment.end}
                onChange={(e) => setCommitment({ end: e.target.value })}
              />
            </label>
          </div>
          <p className={styles.hint}>
            {data.timezone}. Для события на несколько дней укажи фактическую
            дату окончания.
          </p>
          <div className={styles.actions}>
            <button
              type="submit"
              className={styles.button}
              disabled={save.isPending}
            >
              Учесть занятое время
            </button>
            <button
              className={styles.button}
              type="button"
              onClick={() =>
                setDrafts((d) => ({ ...d, commitment: emptyCommitment() }))
              }
            >
              Очистить поля
            </button>
          </div>
        </form>
      </details>
      <details className={styles.panel}>
        <summary>Ритм подготовки</summary>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              await apply(
                { action: "settings", settings },
                "Ритм подготовки сохранён.",
              )
            )
              setDrafts((d) => ({ ...d, settings: null }));
          }}
        >
          <div className={styles.fields}>
            {(
              [
                ["dayStartHour", "Начинать не раньше, час", 0, 23],
                ["dayEndHour", "Заканчивать не позже, час", 1, 24],
                [
                  "maxStudyMinutesPerDay",
                  "Максимум подготовки в день, мин",
                  0,
                  720,
                ],
                ["horizonDays", "Планировать на дней", 1, 14],
                ["blockMinutes", "Длина учебного блока, мин", 15, 120],
                ["breakMinutes", "Перерыв между блоками, мин", 0, 60],
                ["transitionMinutes", "Запас до и после событий, мин", 0, 120],
                [
                  "deadlineBufferMinutes",
                  "Закончить до дедлайна за, мин",
                  0,
                  1440,
                ],
              ] as const
            ).map(([key, label, min, max]) => (
              <label className={styles.field} key={key}>
                {label}
                <input
                  className={styles.input}
                  type="number"
                  min={min}
                  max={max}
                  step={1}
                  required
                  value={settings[key]}
                  onChange={(e) => setSetting(key, Number(e.target.value))}
                />
              </label>
            ))}
          </div>
          <button
            className={styles.button}
            type="submit"
            disabled={save.isPending}
          >
            Сохранить ритм
          </button>
        </form>
      </details>
      <details className={styles.panel}>
        <summary>Импорт плана из силабуса</summary>
        <p className={styles.muted}>
          Силабус можно прислать ассистенту. Подготовленный список материалов и
          сроков добавляется здесь после просмотра.
        </p>
        <label className={styles.field}>
          Подготовленный список JSON
          <textarea
            className={styles.input}
            rows={5}
            maxLength={240000}
            value={drafts.importText}
            onChange={(e) => {
              setDrafts((d) => ({ ...d, importText: e.target.value }));
              setPreview(null);
            }}
          />
        </label>
        <div className={styles.actions}>
          <button
            className={styles.button}
            type="button"
            disabled={save.isPending || !drafts.importText.trim()}
            onClick={() => {
              setError("");
              try {
                const parsed: unknown = JSON.parse(drafts.importText);
                const reviewed = parseStudyPlannerMutation({
                  expectedRevision: data.state.revision,
                  action: "import_items",
                  items: parsed,
                });
                if (reviewed.action !== "import_items") throw new Error();
                setPreview(reviewed.items);
              } catch {
                setError(
                  "Нужен JSON-массив материалов с идентификатором, названием и типом. Проверь подготовленный список.",
                );
              }
            }}
          >
            Просмотреть список
          </button>
        </div>
        {preview && (
          <div>
            <ol className={styles.importPreview}>
              {preview.map((item, i) => (
                <li key={`${item.id}:${i}`}>
                  {item.title}
                  {item.courseTitle ? ` · ${item.courseTitle}` : ""}
                </li>
              ))}
            </ol>
            <button
              className={`${styles.button} ${styles.primary}`}
              type="button"
              disabled={save.isPending}
              onClick={async () => {
                if (
                  await apply(
                    { action: "import_items", items: preview },
                    `Добавлено материалов: ${preview.length}.`,
                  )
                ) {
                  setDrafts((d) => ({ ...d, importText: "" }));
                  setPreview(null);
                }
              }}
            >
              Добавить {preview.length} материалов
            </button>
          </div>
        )}
      </details>
      <Notifications />
      <AgataConnection />
      <EcosystemLink />
    </div>
  );
}
