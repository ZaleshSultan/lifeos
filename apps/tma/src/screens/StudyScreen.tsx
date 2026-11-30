import { ChevronRight, Menu, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import {
  useConfigureStudyCalculatorMutation,
  useSaveStudyCalculatorMutation,
  useStudyQuery,
  type StudyWorkspace,
} from "../api/study";
import { ErrorPanel, LoadingPanel } from "../components/AsyncState";
import { StudyCalculator } from "../components/study/StudyCalculator";
import { StudyCampusMap } from "../components/study/StudyCampusMap";
import { CourseReportsScreen } from "./CourseReportsScreen";
import { StudyGrades } from "../components/study/StudyGrades";
import { StudySchedule } from "../components/study/StudySchedule";
import { StudyPlanner } from "../components/study/StudyPlanner";
import { StudySyllabi } from "../components/study/StudySyllabi";
import { StudyLmsOverview } from "../components/study/StudyLmsOverview";
import { AcademicConciergeScreen } from "../components/study/AcademicConciergeScreen";
import {
  createStudyDraft,
  isStudyDrafts,
  reconcileStudyDraft,
  studyDraftIsDirty,
  studyDraftHasBaseline,
  type StudyDraft,
} from "../components/study/model";
import {
  readSessionDraft,
  useDraftStorageKey,
  writeSessionDraft,
} from "../lib/session-draft";
import { matchSyllabusProfile } from "../components/study/syllabus-profiles";
import { useStudySyllabusProfiles } from "../components/study/useStudySyllabusProfiles";
import {
  studySyllabusAutoApplication,
  studySyllabusDefinitionMatches,
} from "../../../../packages/core/src/study-syllabi.js";

const tabs = [
  { id: "planner", label: "План подготовки" },
  { id: "schedule", label: "Расписание" },
  { id: "work", label: "Задания и LMS" },
  { id: "concierge", label: "Экзамены" },
  { id: "calculator", label: "Калькулятор" },
  { id: "grades", label: "Оценки" },
  { id: "syllabi", label: "Силабус" },
  { id: "map", label: "Карта" },
] as const;

type StudyTabId = (typeof tabs)[number]["id"];

function initialStudyTab(): StudyTabId {
  const requested = new URLSearchParams(window.location.search).get("studyTab");
  return tabs.some((tab) => tab.id === requested)
    ? (requested as StudyTabId)
    : "grades";
}

interface StudyScreenProps {
  onOpenLms: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  embeddedCalculator?: {
    initial: StudyWorkspace;
    courseId?: string;
    onCourseChange: (courseId: string) => void;
  };
}

export function StudyScreen(props: StudyScreenProps) {
  const [showReports, setShowReports] = useState(
    () =>
      !props.embeddedCalculator &&
      new URLSearchParams(window.location.search).get("studyTab") === "reports",
  );
  function openReports(open: boolean) {
    const url = new URL(window.location.href);
    url.searchParams.set("screen", "study");
    url.searchParams.set("studyTab", open ? "reports" : "grades");
    url.searchParams.delete("moodleCourseId");
    window.history.replaceState(null, "", url);
    setShowReports(open);
    window.scrollTo({ top: 0 });
  }
  if (!props.embeddedCalculator && showReports)
    return <CourseReportsScreen onBack={() => openReports(false)} />;
  return (
    <StudyWorkspaceScreen {...props} onOpenReports={() => openReports(true)} />
  );
}

function StudyWorkspaceScreen({
  onOpenLms,
  onDirtyChange,
  onOpenReports,
  embeddedCalculator,
}: StudyScreenProps & {
  onOpenReports: () => void;
}) {
  const query = useStudyQuery({
    initialData: embeddedCalculator?.initial,
    refreshOnOpen: Boolean(embeddedCalculator),
  });
  const syllabi = useStudySyllabusProfiles(query.data, !embeddedCalculator);
  const save = useSaveStudyCalculatorMutation();
  const configure = useConfigureStudyCalculatorMutation();
  const [pendingProfile, setPendingProfile] = useState<string | null>(null);
  const [tab, setTab] = useState<StudyTabId>(() =>
    embeddedCalculator ? "calculator" : initialStudyTab(),
  );
  const [openedWork, setOpenedWork] = useState(tab === "work");
  const [academicDirty, setAcademicDirty] = useState(false);
  const reportButton = (
    <button
      type="button"
      onClick={onOpenReports}
      className="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.04] px-4 text-left text-sm font-semibold text-white"
    >
      Итоги по предметам <ChevronRight aria-hidden="true" size={18} />
    </button>
  );
  function selectStudyTab(next: StudyTabId) {
    if (
      next !== tab &&
      academicDirty &&
      !window.confirm(
        "Отменить несохранённые правки учебных событий и открыть другой раздел?",
      )
    )
      return false;
    if (next !== tab) {
      setAcademicDirty(false);
      onDirtyChange?.(false);
    }
    if (next === "work") setOpenedWork(true);
    setTab(next);
    return true;
  }
  const [courseId, setCourseId] = useState<string | null>(() =>
    embeddedCalculator
      ? (embeddedCalculator.courseId ?? null)
      : new URLSearchParams(window.location.search).get("courseId"),
  );
  const isEmbedded = Boolean(embeddedCalculator);
  const navigationCourseId = embeddedCalculator?.courseId;
  useEffect(() => {
    if (isEmbedded) setCourseId(navigationCourseId ?? null);
  }, [isEmbedded, navigationCourseId]);
  const storageKey = useDraftStorageKey("study");
  const [drafts, setDrafts] = useState<Record<string, StudyDraft>>(
    () => readSessionDraft(storageKey, isStudyDrafts) ?? {},
  );
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [savedCourse, setSavedCourse] = useState<string | null>(null);

  useEffect(() => {
    const unsaved = Object.fromEntries(
      Object.entries(drafts).filter(([, draft]) => studyDraftIsDirty(draft)),
    );
    writeSessionDraft(
      storageKey,
      Object.keys(unsaved).length ? unsaved : undefined,
    );
  }, [storageKey, drafts]);

  useEffect(() => {
    if (embeddedCalculator) return;
    const url = new URL(window.location.href);
    url.searchParams.set("screen", "study");
    url.searchParams.set("studyTab", tab);
    if (courseId) url.searchParams.set("courseId", courseId);
    window.history.replaceState(null, "", url);
  }, [tab, courseId, embeddedCalculator]);

  useEffect(() => {
    setDrafts((current) => {
      const updated = { ...current };
      for (const course of syllabi.courses) {
        if (course.calculator)
          updated[course.id] = reconcileStudyDraft(
            current[course.id],
            course.calculator,
          );
      }
      return updated;
    });
  }, [syllabi.courses]);

  if (query.isLoading)
    return (
      <div className="min-w-0 space-y-4">
        <LoadingPanel title="Загружаем учёбу…" />
      </div>
    );
  if (!query.data)
    return (
      <div className="min-w-0 space-y-4">
        <StudyLmsOverview key="lms-overview" onOpenConnection={onOpenLms} />
        {!embeddedCalculator && reportButton}
        <ErrorPanel
          title="Не удалось загрузить учёбу"
          detail="Проверь подключение и попробуй ещё раз."
          onRetry={() => void query.refetch()}
        />
      </div>
    );

  const data = { ...query.data, courses: syllabi.courses };
  const course =
    data.courses.find((item) => item.id === courseId) ??
    data.courses.find((item) => item.calculator) ??
    data.courses[0];
  const draft = course?.calculator
    ? (drafts[course.id] ?? createStudyDraft(course.calculator))
    : null;
  const dirtyCount = Object.values(drafts).filter(studyDraftIsDirty).length;
  const syllabusProfile = course
    ? matchSyllabusProfile(course.title, course.code)
    : null;
  const profileApplied = Boolean(
    syllabusProfile &&
    course?.calculator &&
    studySyllabusDefinitionMatches(
      course.calculator.definition,
      syllabusProfile.definition,
    ),
  );
  const storedCourse = query.data.courses.find(
    (item) => item.id === course?.id,
  );
  const autoApplication = storedCourse
    ? studySyllabusAutoApplication(storedCourse)
    : null;
  return (
    <div className="min-w-0 space-y-4">
      {!embeddedCalculator && (
        <header className="flex items-start justify-between gap-3">
          <h1 className="text-[26px] font-semibold text-white">
            {tabs.find((item) => item.id === tab)?.label}
          </h1>
          <div className="flex items-center gap-1">
            <label className="relative grid h-11 w-11 place-items-center rounded-lg text-zinc-300 focus-within:ring-2 focus-within:ring-blue-400">
              <Menu size={22} aria-hidden="true" />
              <select
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                aria-label="Разделы учёбы"
                value={tab}
                onChange={(event) => {
                  if (event.target.value === "reports") {
                    if (selectStudyTab("grades")) onOpenReports();
                  } else selectStudyTab(event.target.value as StudyTabId);
                }}
              >
                {tabs.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
                <option value="reports">Итоги по предметам</option>
              </select>
            </label>
            <button
              type="button"
              onClick={() => void query.refetch()}
              disabled={
                query.isFetching ||
                save.isPending ||
                configure.isPending ||
                syllabi.pending
              }
              aria-label="Обновить учёбу"
              className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-lg border border-white/[0.08] text-zinc-300 hover:bg-white/[0.05] active:scale-[0.98] disabled:opacity-50"
            >
              <RefreshCw className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </header>
      )}
      {syllabi.pending ? (
        <p role="status" className="text-xs text-emerald-200">
          Сохраняем формулы из силабусов для найденных предметов…
        </p>
      ) : null}
      {Object.keys(syllabi.errors).length > 0 ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-400/20 bg-amber-400/[0.06] p-4 text-sm text-amber-100"
        >
          <p>
            Формулы показаны на экране, но ещё не сохранены для{" "}
            {Object.keys(syllabi.errors).length} курсов.
          </p>
          <p className="mt-1 text-xs">{Object.values(syllabi.errors)[0]}</p>
          <button
            type="button"
            onClick={syllabi.retry}
            disabled={syllabi.pending}
            className="mt-2 min-h-11 rounded-lg border border-white/10 px-3 hover:bg-white/5 active:scale-[0.98] disabled:opacity-50"
          >
            Повторить сохранение формул
          </button>
        </div>
      ) : null}
      {query.isError ? (
        <ErrorPanel
          title="Не удалось обновить данные"
          detail="Показаны ранее загруженные данные. Несохранённые значения калькулятора сохранены на экране."
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {dirtyCount ? (
        <p className="text-xs text-amber-200" role="status">
          Есть несохранённые сценарии: {dirtyCount}. Черновики восстанавливаются
          после обновления страницы в этой вкладке. Сохрани их для постоянного
          хранения.
        </p>
      ) : null}
      {openedWork && (
        <div hidden={tab !== "work"}>
          <StudyLmsOverview key="lms-overview" onOpenConnection={onOpenLms} />
        </div>
      )}
      <div id="study-panel">
        {tab === "planner" ? (
          <StudyPlanner
            onDirtyChange={(value) => {
              setAcademicDirty(value);
              onDirtyChange?.(value);
            }}
          />
        ) : null}
        {tab === "schedule" ? (
          <StudySchedule courses={data.courses} timezone={data.timezone} />
        ) : null}
        {tab === "concierge" ? (
          <AcademicConciergeScreen
            onDirtyChange={(value) => {
              setAcademicDirty(value);
              onDirtyChange?.(value);
            }}
          />
        ) : null}
        {tab === "grades" ? (
          <>
            {reportButton}
            <StudyGrades records={data.records} courses={data.courses} />
          </>
        ) : null}
        {tab === "syllabi" ? (
          <StudySyllabi courses={data.courses} initialCourseId={courseId} />
        ) : null}
        {tab === "map" ? <StudyCampusMap /> : null}
        {tab === "calculator" ? (
          <div className="space-y-4">
            {!data.courses.length ? (
              <p className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-4 text-sm text-zinc-400">
                Курсы пока не добавлены. Импортируй учебный план, затем обнови
                этот экран.
              </p>
            ) : (
              <label className="block text-sm text-zinc-300">
                Предмет
                <select
                  className="mt-2 min-h-11 w-full min-w-0 max-w-full rounded-lg border border-white/[0.12] bg-graphite-900 px-3 py-3 text-base text-white"
                  value={course?.id}
                  onChange={(event) => {
                    setCourseId(event.target.value);
                    embeddedCalculator?.onCourseChange(event.target.value);
                  }}
                >
                  {data.courses.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                      {drafts[item.id] && studyDraftIsDirty(drafts[item.id])
                        ? " • не сохранено"
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {course && syllabusProfile && !profileApplied ? (
              <section className="rounded-2xl border border-emerald-300/20 bg-emerald-300/[0.06] p-4">
                <div className="text-[11px] font-bold uppercase tracking-widest text-emerald-200">
                  Схема найдена в силабусе
                </div>
                <h2 className="mt-1 text-base font-bold text-white">
                  {syllabusProfile.title}
                </h2>
                <p className="mt-2 text-xs text-zinc-300">
                  {syllabusProfile.source} · стр. {syllabusProfile.sourcePage}.
                  У курса сохранена собственная формула. Она сохранена без
                  изменений. По подтверждению можно заменить её формулой из
                  силабуса. Сохранятся только оценки с теми же идентификаторами
                  работ.
                </p>
                {pendingProfile === course.id ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={configure.isPending || save.isPending}
                      onClick={() => {
                        configure.mutate(
                          {
                            courseId: course.id,
                            definition: syllabusProfile.definition,
                            target: course.calculator?.target ?? 70,
                            expectedState: storedCourse?.calculator ?? null,
                          },
                          {
                            onSuccess: (state) => {
                              setDrafts((current) => ({
                                ...current,
                                [course.id]: createStudyDraft(state),
                              }));
                              setPendingProfile(null);
                              setSavedCourse(null);
                            },
                            onError: () => setPendingProfile(null),
                          },
                        );
                      }}
                      className="min-h-11 rounded-xl bg-emerald-200 px-3 text-sm font-bold text-graphite-950 disabled:opacity-50"
                    >
                      {configure.isPending
                        ? "Применяем…"
                        : "Подтвердить: применить веса"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingProfile(null)}
                      className="min-h-11 rounded-xl border border-white/10 text-sm text-zinc-300"
                    >
                      Отмена
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={configure.isPending || save.isPending}
                    onClick={() => setPendingProfile(course.id)}
                    className="mt-3 min-h-11 w-full rounded-xl bg-emerald-200 px-3 text-sm font-bold text-graphite-950 disabled:opacity-50"
                  >
                    Использовать формулу из силабуса
                  </button>
                )}
              </section>
            ) : null}
            {configure.isError ? (
              <p role="alert" className="text-sm text-rose-200">
                Не удалось применить схему. Проверь соединение и попробуй снова.
              </p>
            ) : null}
            {course && draft ? (
              <StudyCalculator
                key={course.id}
                course={embeddedCalculator ? course : (storedCourse ?? course)}
                records={data.records}
                draft={draft}
                onChange={(next) => {
                  setDrafts((current) => ({ ...current, [course.id]: next }));
                  setSavedCourse(null);
                  setErrors((current) => ({ ...current, [course.id]: null }));
                }}
                onReset={() => {
                  if (course.calculator)
                    setDrafts((current) => ({
                      ...current,
                      [course.id]: createStudyDraft(course.calculator!),
                    }));
                  setErrors((current) => ({ ...current, [course.id]: null }));
                }}
                onSave={(state) => {
                  const baseline = storedCourse?.calculator;
                  if (
                    embeddedCalculator &&
                    (!storedCourse ||
                      !course.calculator ||
                      !studyDraftHasBaseline(draft, course.calculator))
                  ) {
                    setErrors((current) => ({
                      ...current,
                      [course.id]:
                        "Данные изменились. Обнови курс и сбрось черновик, чтобы использовать сохранённые оценки.",
                    }));
                    return;
                  }
                  setErrors((current) => ({ ...current, [course.id]: null }));
                  save.mutate(
                    {
                      courseId: course.id,
                      state,
                      expectedState: embeddedCalculator
                        ? (baseline ?? null)
                        : undefined,
                    },
                    {
                      onSuccess: (stored) => {
                        setDrafts((current) => ({
                          ...current,
                          [course.id]: createStudyDraft(stored),
                        }));
                        setSavedCourse(course.id);
                      },
                      onError: (error) =>
                        setErrors((current) => ({
                          ...current,
                          [course.id]:
                            error instanceof ApiError && error.status === 409
                              ? "Данные курса изменились. Обнови их и попробуй сохранить ещё раз. Твои введённые значения останутся на экране."
                              : "Не удалось сохранить сценарий. Проверь подключение и повтори сохранение.",
                        })),
                    },
                  );
                }}
                saving={
                  save.isPending ||
                  configure.isPending ||
                  Boolean(autoApplication && syllabi.pending)
                }
                syllabusUnpersisted={
                  !embeddedCalculator && Boolean(autoApplication)
                }
                saved={savedCourse === course.id}
                saveError={errors[course.id] ?? null}
                onRefresh={() => void query.refetch()}
              />
            ) : course ? (
              <p className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-4 text-sm text-zinc-400">
                Для этого предмета ещё нет схемы расчёта. Добавь её в учебный
                план и обнови экран. Оценки Moodle доступны на вкладке «Оценки».
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
