"use client";
import { useState } from "react";
import Link from "next/link";
import {
  draftSponsorshipQuestions,
  type CreatorCapabilities,
} from "../../../../packages/core/src/creator.js";
import {
  emptyIdealHumanDay,
  IDEAL_HUMAN_CONFIG,
  idealHumanDate,
  idealHumanLocalDate,
  type IdealHumanDay,
} from "../../../../packages/core/src/ideal-human.js";
import { CreatorResearch } from "../../../tma/src/components/creator/CreatorResearch";
import { appendStoryboard } from "../../../tma/src/components/creator/storyboard";
import { request } from "@/lib/browser-transport";
import { SectionPanel } from "@/components/SectionPanel";
import {
  Notice,
  buttonClass,
  inputClass,
  rowClass,
} from "@/components/WorkspaceUI";
export function CreatorWorkspace({
  capabilities,
  days,
}: {
  capabilities: CreatorCapabilities | null;
  days: IdealHumanDay[] | null;
}) {
  const [company, setCompany] = useState("");
  const [questions, setQuestions] = useState("");
  const [draft, setDraft] = useState<{ subject: string; body: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [records, setRecords] = useState(days);
  const [date, setDate] = useState(() => {
    const today = idealHumanLocalDate(new Date());
    return today < IDEAL_HUMAN_CONFIG.startDate
      ? IDEAL_HUMAN_CONFIG.startDate
      : today > IDEAL_HUMAN_CONFIG.endDate
        ? IDEAL_HUMAN_CONFIG.endDate
        : today;
  });
  async function saveShot(entry: string) {
    const path = "/api/tma/ideal-human/days";
    const latest = await request<IdealHumanDay[]>(path);
    const day =
      latest.find((record) => record.date === date) ?? emptyIdealHumanDay(date);
    const storyboard = appendStoryboard(day.storyboard ?? "", entry);
    if (storyboard === day.storyboard) {
      setRecords(latest);
      return `Этот замысел уже в раскадровке за ${date}.`;
    }
    const saved = await request<IdealHumanDay>(path, {
      method: "PUT",
      body: JSON.stringify({
        day: { ...day, storyboard },
        expectedRevision: day.revision,
      }),
    });
    setRecords(
      [...latest.filter((record) => record.date !== date), saved].sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
    );
    return `Замысел сохранён в раскадровке IDEAL HUMAN за ${date}.`;
  }
  return (
    <div className="space-y-5">
      <SectionPanel title="Исследование vidIQ">
        <CreatorResearch
          initialStatus={capabilities?.vidiq ?? null}
          footage={records?.find((day) => day.date === date)?.footage}
          actionLabel="Сохранить в раскадровку"
          onPlan={saveShot}
          destination={
            <label className="block text-sm text-zinc-300">
              День съёмки
              <select
                className={inputClass}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              >
                {Array.from({ length: IDEAL_HUMAN_CONFIG.length }, (_, i) => (
                  <option key={i} value={idealHumanDate(i + 1)}>
                    День {i + 1} · {idealHumanDate(i + 1)}
                  </option>
                ))}
              </select>
            </label>
          }
        />
      </SectionPanel>
      <Notice>
        {capabilities
          ? "Для просмотра удержания и времени просмотра в LifeOS требуется отдельная авторизация YouTube владельца канала. Ящик для спонсорских писем не подключён."
          : "Доступ к приватной статистике YouTube и ящику для спонсорских писем пока не подтверждён."}
      </Notice>
      <SectionPanel title="Сохранённый материал и структура">
        <div className="space-y-3">
          {records === null ? (
            <p role="status" className="text-sm text-zinc-400">
              Не удалось загрузить каталог IDEAL HUMAN. Открой дневник, чтобы
              повторить загрузку.
            </p>
          ) : records.some((day) => day.storyboard || day.footage?.length) ? (
            records
              .filter((day) => day.storyboard || day.footage?.length)
              .map((day) => (
                <article key={day.date} className={rowClass}>
                  <h3 className="text-sm font-semibold text-white">
                    {day.date}
                  </h3>
                  {day.storyboard ? (
                    <p className="mt-2 whitespace-pre-wrap break-words text-sm text-zinc-300">
                      {day.storyboard}
                    </p>
                  ) : null}
                  {day.footage?.map((clip) => (
                    <p
                      key={clip.id}
                      className="mt-2 break-words text-xs text-zinc-400"
                    >
                      {clip.label} · {clip.kind} · монтаж: {clip.editingStatus}{" "}
                      · копия:{" "}
                      {clip.backupStatus === "user_confirmed"
                        ? "подтверждена тобой"
                        : "не подтверждена"}
                    </p>
                  ))}
                </article>
              ))
          ) : (
            <p className="text-sm text-zinc-400">
              Каталог кадров и структура пока не сохранены. Добавь реальные
              материалы в документальный раздел Ideal Human.
            </p>
          )}
        </div>
        <Link href="/ideal-human" className={`${buttonClass} mt-4`}>
          Открыть каталог и план фильма
        </Link>
        <p className="mt-3 text-xs text-zinc-400">
          Файлы остаются у тебя. Имена и статусы — личные записи; LifeOS не
          подтверждает существование или копирование файлов автоматически.
        </p>
      </SectionPanel>
      <SectionPanel title="Черновик вопросов для обсуждения">
        <p className="mb-4 text-sm leading-relaxed text-zinc-300">
          Можно подготовить текст для ручного просмотра без доступа к почте и
          без AI-запроса. Ничего не отправляется и условия не принимаются.
        </p>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              setDraft(draftSponsorshipQuestions({ company, questions }));
              setError(null);
            } catch {
              setError("Проверь длину названия и вопросов.");
            }
          }}
        >
          <label className="block text-sm text-zinc-300">
            Компания, если известна
            <input
              className={inputClass}
              maxLength={120}
              value={company}
              onChange={(event) => setCompany(event.target.value)}
            />
          </label>
          <label className="block text-sm text-zinc-300">
            Что нужно уточнить
            <textarea
              className={inputClass}
              maxLength={2000}
              rows={4}
              value={questions}
              onChange={(event) => setQuestions(event.target.value)}
            />
          </label>
          <button type="submit" className={buttonClass}>
            Подготовить черновик для просмотра
          </button>
        </form>
        {error ? (
          <div className="mt-3">
            <Notice error>{error}</Notice>
          </div>
        ) : null}
        {draft ? (
          <div className="mt-4 space-y-3">
            <label className="block text-sm text-zinc-300">
              Тема черновика
              <input
                className={inputClass}
                value={draft.subject}
                onChange={(event) =>
                  setDraft({ ...draft, subject: event.target.value })
                }
              />
            </label>
            <label className="block text-sm text-zinc-300">
              Редактируемый текст
              <textarea
                className={inputClass}
                rows={12}
                value={draft.body}
                onChange={(event) =>
                  setDraft({ ...draft, body: event.target.value })
                }
              />
            </label>
            <p className="text-xs text-zinc-400">
              Текст существует только на этом экране. Скопируй его после
              проверки; кнопки отправки и подключения почты нет.
            </p>
          </div>
        ) : null}
      </SectionPanel>
    </div>
  );
}
