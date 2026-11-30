import { ArrowLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { ApiError, apiErrorMessage } from "../api/client";
import {
  type CourseReport,
  type GradePoint,
  type GradeRecord,
  type Register,
  type ReportSource,
  type ReportStatus,
  type ReportSummary,
  useCourseReports,
} from "../api/course-reports";
import { ErrorPanel, LoadingPanel } from "../components/AsyncState";
import { isMoodleCourseId } from "../lib/study-launch";

const statuses: Record<ReportStatus, string> = {
  reported: "Отчёт отправлен в Telegram",
  ready: "Итоговый отчёт готов",
  awaiting_exam: "Ожидаем окончания экзамена",
  awaiting_grades: "Ожидаем Final и Total",
  unconfirmed: "Завершение пока не подтверждено",
};
const registers: [Register, string][] = [
  ["regmid", "RegMid"],
  ["regend", "RegEnd"],
  ["regterm", "RegTerm"],
  ["final", "Final"],
  ["total", "Total"],
];
const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Almaty",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const pointsFormat = new Intl.NumberFormat("ru-RU", {
  maximumFractionDigits: 10,
});
function date(value?: string | null) {
  if (!value || !/(Z|[+-]\d\d:\d\d)$/i.test(value)) return null;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? dateFormat.format(ts) : null;
}
function points(point?: GradePoint | null) {
  if (
    point?.value == null ||
    (typeof point.value === "string" && !point.value.trim())
  )
    return null;
  const value =
    typeof point.value === "number"
      ? pointsFormat.format(point.value)
      : point.value;
  if (point.unit === "percent") return value + " %";
  return point.max != null && point.max > 0
    ? value + " / " + pointsFormat.format(point.max)
    : value;
}
function Source({ syncedAt, coverage }: ReportSource) {
  const stamp = date(syncedAt);
  return (
    <div className="space-y-1 text-xs leading-relaxed text-zinc-400">
      <p>
        {stamp
          ? "Синхронизация Moodle · " + stamp + " по Алматы"
          : "Время синхронизации Moodle неизвестно."}
      </p>
      {coverage === "partial" && (
        <p className="text-amber-300">Получена часть ведомости.</p>
      )}
      {coverage === "unknown" && <p>Полнота ведомости пока не подтверждена.</p>}
    </div>
  );
}
function GradeRow({
  title,
  record,
}: {
  title: string;
  record?: GradeRecord | null;
}) {
  const history = (record?.history ?? []).filter((event) => date(event.at));
  const dates = [
    ["Выставлено в Moodle", date(record?.graded_at)],
    ["Впервые замечено LifeOS", date(record?.first_seen_at)],
    ["Изменение замечено LifeOS", date(record?.changed_at)],
    ["Работа отслеживается с", date(record?.tracked_at)],
  ].filter(([, value]) => value);
  const body = (
    <>
      <span className="min-w-0 flex-1 break-words">{title}</span>
      <span className="text-right font-medium tabular-nums text-white">
        {points(record) ?? "Нет балла"}
      </span>
    </>
  );
  if (!dates.length && !history.length && !record?.history_truncated) {
    return (
      <div className="flex min-h-12 items-center gap-3 px-3 py-2 text-sm text-zinc-300">
        {body}
      </div>
    );
  }
  return (
    <details className="group">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm text-zinc-300">
        {body}
        <ChevronRight
          size={16}
          aria-hidden="true"
          className="shrink-0 text-zinc-400 group-open:rotate-90"
        />
      </summary>
      <div className="space-y-2 bg-black/15 px-3 pb-3 pt-2 text-xs leading-relaxed text-zinc-300">
        {dates.map(([label, value]) => (
          <p key={label}>
            {label} · {value}
          </p>
        ))}
        {history.length > 0 && (
          <>
            <h3 className="font-semibold text-zinc-200">История оценки</h3>
            <ul className="space-y-2">
              {[...history]
                .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
                .map((event, index) => (
                  <li key={event.at + index}>
                    <span className="block">
                      {event.kind === "graded"
                        ? "Запись Moodle"
                        : "Наблюдение LifeOS"}{" "}
                      · {date(event.at)}
                    </span>
                    {event.before != null
                      ? (points(event.before) ?? "Нет балла") + " → "
                      : ""}
                    {points(event.after) ?? "Нет балла"}
                  </li>
                ))}
            </ul>
          </>
        )}
        {record?.history_truncated && (
          <p>Более ранние записи истории не показаны.</p>
        )}
      </div>
    </details>
  );
}

export function CourseReportView({
  course,
  source,
}: {
  course: CourseReport;
  source: ReportSource;
}) {
  const exam = date(course.examEndsAt);
  return (
    <>
      <header className="space-y-2">
        <h1 className="break-words text-2xl font-semibold text-white">
          {course.title}
        </h1>
        <p className="text-sm text-zinc-300">{statuses[course.status]}</p>
        {exam && (
          <p className="text-sm text-zinc-400">
            Окончание экзамена · {exam} по Алматы
          </p>
        )}
        <Source
          syncedAt={
            course.syncedAt === undefined ? source.syncedAt : course.syncedAt
          }
          coverage={course.coverage ?? source.coverage}
        />
      </header>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-white">Ведомость</h2>
        <div className="divide-y divide-white/10 overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]">
          {registers.map(([key, label]) => (
            <GradeRow key={key} title={label} record={course.registers[key]} />
          ))}
        </div>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-white">Работы</h2>
        {course.works.length ? (
          <div className="divide-y divide-white/10 overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]">
            {course.works.map((work) => (
              <GradeRow key={work.key} title={work.title} record={work} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-zinc-400">
            В доступном снимке нет строк с работами.
          </p>
        )}
      </section>
    </>
  );
}

export function ReportListView({
  courses,
  source,
  onSelect,
}: {
  courses: ReportSummary[];
  source: ReportSource;
  onSelect: (id: string) => void;
}) {
  return (
    <>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold text-white">
          Итоги по предметам
        </h1>
        <Source {...source} />
      </header>
      {courses.length ? (
        <ul className="space-y-2">
          {courses.map((course) => (
            <li key={course.moodleCourseId}>
              <button
                type="button"
                onClick={() => onSelect(course.moodleCourseId)}
                className="flex min-h-16 w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-left"
              >
                <span className="min-w-0 space-y-1">
                  <span className="block break-words font-semibold text-white">
                    {course.title}
                  </span>
                  <span className="block text-sm tabular-nums text-zinc-200">
                    Final · {points({ value: course.final }) ?? "—"}　 Total ·{" "}
                    {points({ value: course.total }) ?? "—"}
                  </span>
                  <span className="block text-xs text-zinc-400">
                    {statuses[course.status]}
                  </span>
                  {course.syncedAt !== undefined &&
                    course.syncedAt !== source.syncedAt && (
                      <span className="block text-xs text-amber-300">
                        {date(course.syncedAt)
                          ? "Ведомость предмета · " +
                            date(course.syncedAt) +
                            " по Алматы"
                          : "Дата ведомости предмета неизвестна"}
                      </span>
                    )}
                </span>
                <ChevronRight
                  aria-hidden="true"
                  size={18}
                  className="shrink-0 text-zinc-400"
                />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-zinc-300">
          {source.syncedAt
            ? "В доступной ведомости нет записей о предметах."
            : "Ведомость с оценками пока недоступна."}
        </p>
      )}
    </>
  );
}
function accessDenied(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}
function ReportDetail({ courseId }: { courseId: string }) {
  const query = useCourseReports(courseId);
  if (!query.data && !query.isError)
    return <LoadingPanel title="Загружаем ведомость…" />;
  if (!query.data || accessDenied(query.error))
    return (
      <ErrorPanel
        title={
          query.error instanceof ApiError && query.error.status === 404
            ? "Предмет недоступен в вашей ведомости"
            : "Не удалось открыть предмет"
        }
        detail={
          query.error instanceof ApiError && query.error.status === 404
            ? undefined
            : apiErrorMessage(query.error)
        }
        onRetry={() => void query.refetch()}
      />
    );
  return (
    <>
      <CourseReportView course={query.data.course} source={query.data} />
      {query.isError && (
        <p role="status" className="text-sm text-amber-300">
          Не удалось обновить ведомость. Показаны сохранённые данные.
        </p>
      )}
      <Refresh busy={query.isFetching} onClick={() => void query.refetch()} />
    </>
  );
}
function Refresh({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm text-zinc-300 disabled:opacity-50"
    >
      <RefreshCw size={16} aria-hidden="true" />
      {busy ? "Обновляем…" : "Обновить ведомость"}
    </button>
  );
}
function ReportList({ onSelect }: { onSelect: (id: string) => void }) {
  const query = useCourseReports(null);
  if (!query.data && !query.isError)
    return <LoadingPanel title="Загружаем предметы…" />;
  if (!query.data || accessDenied(query.error))
    return (
      <ErrorPanel
        title="Не удалось загрузить предметы"
        detail={apiErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  return (
    <>
      <ReportListView
        courses={query.data.courses}
        source={query.data}
        onSelect={onSelect}
      />
      {query.isError && (
        <p role="status" className="text-sm text-amber-300">
          Не удалось обновить ведомость. Показаны сохранённые данные.
        </p>
      )}
      <Refresh busy={query.isFetching} onClick={() => void query.refetch()} />
    </>
  );
}
export function CourseReportsScreen({ onBack }: { onBack: () => void }) {
  const [courseId, setCourseId] = useState(() => {
    const raw = new URLSearchParams(window.location.search).get(
      "moodleCourseId",
    );
    return isMoodleCourseId(raw) ? raw : null;
  });
  function select(id: string | null) {
    if (id !== null && !isMoodleCourseId(id)) return;
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("moodleCourseId", id);
    else url.searchParams.delete("moodleCourseId");
    window.history.replaceState(null, "", url);
    setCourseId(id);
    window.scrollTo({ top: 0 });
  }
  return (
    <div className="min-w-0 space-y-4">
      <button
        type="button"
        onClick={courseId ? () => select(null) : onBack}
        className="flex min-h-11 items-center gap-2 rounded-lg text-sm text-zinc-300"
      >
        <ArrowLeft aria-hidden="true" size={17} />
        {courseId ? "К предметам" : "К оценкам"}
      </button>
      {courseId ? (
        <ReportDetail courseId={courseId} />
      ) : (
        <ReportList onSelect={select} />
      )}
    </div>
  );
}
