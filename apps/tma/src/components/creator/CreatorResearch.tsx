import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  CreatorCapabilities,
  CreatorResearchItem,
  CreatorResearchKind,
  CreatorResearchResult,
} from "../../../../../packages/core/src/creator.js";
import { request } from "../../api/client";
import { ApiError, apiErrorMessage } from "../../api/errors";
import { buttonClass, inputClass, TextField } from "../ideal-human/Fields";
import {
  researchLabels,
  storyboardEntry,
  StoryboardFull,
  suggestShot,
  youtubeSource,
} from "./storyboard";

const errors: Record<string, string> = {
  vidiq_not_configured:
    "Для этого профиля LifeOS исследование vidIQ пока не настроено.",
  daily_limit:
    "Свежий запрос превысит дневной лимит LifeOS. Ранее полученные данные доступны до истечения кеша.",
  research_in_progress:
    "Такое исследование уже выполняется. Запроси результат чуть позже.",
  research_storage_unavailable:
    "LifeOS временно не может проверить расход кредитов. Попробуй позже.",
  invalid_input: "Проверь тему и вид исследования.",
  provider_auth: "vidIQ отклонил ключ. Проверь конфигурацию на сервере LifeOS.",
  provider_quota: "Для запроса не хватает кредитов vidIQ.",
  provider_rate_limit: "vidIQ временно ограничил запросы. Попробуй позже.",
  provider_timeout:
    "vidIQ не успел ответить. Перед новым запросом проверь расход кредитов.",
  provider_unavailable: "vidIQ сейчас недоступен.",
  provider_format: "Не удалось прочитать ответ vidIQ.",
  tool_unavailable: "Этот вид исследования сейчас недоступен через vidIQ.",
};

function researchError(error: unknown) {
  if (error instanceof StoryboardFull)
    return "Раскадровка вмещает 4 000 символов. Сократи замысел или выбери другой день.";
  if (error instanceof ApiError) {
    try {
      const code = JSON.parse(error.message)?.error;
      if (typeof code === "string" && Object.hasOwn(errors, code))
        return errors[code];
    } catch {
      /* Only known error codes are shown. */
    }
  }
  return apiErrorMessage(error);
}

type Status = CreatorCapabilities["vidiq"];

export function CreatorResearch({
  initialStatus,
  footage = [],
  destination,
  actionLabel,
  onPlan,
}: {
  initialStatus?: Status | null;
  footage?: readonly { id: string; label: string }[];
  destination: ReactNode;
  actionLabel: string;
  onPlan: (entry: string) => string | Promise<string>;
}) {
  const [status, setStatus] = useState<Status | null>(initialStatus ?? null);
  const [loading, setLoading] = useState(initialStatus === undefined);
  const [attempt, setAttempt] = useState(0);
  const [kind, setKind] = useState<CreatorResearchKind>("trends");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<CreatorResearchResult | null>(null);
  const [selected, setSelected] = useState<CreatorResearchItem | null>(null);
  const [shot, setShot] = useState("");
  const [clipId, setClipId] = useState("");
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) editor.current?.focus();
  }, [selected]);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!attempt && initialStatus !== undefined) return;
    let active = true;
    setLoading(true);
    request<CreatorCapabilities>("/api/tma/creator/capabilities")
      .then((data) => {
        if (active) setStatus(data?.vidiq ?? null);
      })
      .catch(() => {
        if (active) setStatus(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialStatus, attempt]);

  function resetSelection() {
    setResult(null);
    setSelected(null);
    setClipId("");
    setMessage("");
    setError("");
  }
  async function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(researchError(cause));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const search = () =>
    run(async () => {
      resetSelection();
      setResult(
        await request<CreatorResearchResult>("/api/tma/creator/research", {
          method: "POST",
          body: JSON.stringify({ kind, query: query.trim() }),
        }),
      );
    });

  if (loading)
    return (
      <p role="status" className="text-sm text-zinc-400">
        Проверяем доступ к vidIQ…
      </p>
    );
  if (!status)
    return (
      <div className="space-y-2">
        <p role="status" className="text-sm text-zinc-300">
          Не удалось подтвердить доступ к исследованиям vidIQ.
        </p>
        <button
          type="button"
          className={buttonClass}
          onClick={() => setAttempt(attempt + 1)}
        >
          Проверить доступ
        </button>
      </div>
    );
  if (status.state !== "configured")
    return (
      <p className="text-sm text-zinc-300">
        Для этого профиля LifeOS vidIQ пока не настроен. Нужен серверный ключ
        владельца.
      </p>
    );

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4" aria-busy={busy}>
      <p className="text-sm text-zinc-300">
        vidIQ исследует публичные данные YouTube по указанной теме. Дневной
        лимит LifeOS — {status.dailyLimit} кр.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm text-zinc-300">
          Вид исследования
          <select
            className={inputClass}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as CreatorResearchKind);
              resetSelection();
            }}
          >
            {Object.entries(researchLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm text-zinc-300">
          Тема или ниша
          <input
            type="text"
            className={inputClass}
            value={query}
            maxLength={120}
            placeholder="Например, дневник тренировок"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (query.trim()) void search();
              }
            }}
            onChange={(e) => {
              setQuery(e.target.value);
              resetSelection();
            }}
          />
        </label>
      </div>
      <p className="text-xs text-zinc-400">
        {
          {
            trends:
              "Полноформатные ролики по теме, отсортированные по недавней скорости просмотров.",
            keywords: "Поисковый спрос и конкуренция по оценке vidIQ.",
            competitors:
              "Похожие каналы по нише и доступные публичные показатели аудитории.",
            ideas:
              "Примеры роликов, которые выделились на своём канале. Выбери пример для собственного замысла IDEAL HUMAN.",
          }[kind]
        }
      </p>
      <button
        type="button"
        className={buttonClass}
        disabled={!query.trim()}
        onClick={() => void search()}
      >
        Искать в vidIQ · {status.creditsPerRequest} кр., из кеша бесплатно
      </button>
      {busy && (
        <p role="status" className="text-sm text-zinc-400">
          Выполняется запрос…
        </p>
      )}
      {result && (
        <div className="space-y-3">
          <p className="text-xs text-zinc-400">
            {result.cached ? "Из кеша LifeOS" : "Данные vidIQ"} ·{" "}
            {new Date(result.fetchedAt).toLocaleString("ru-RU", {
              timeZone: "Asia/Almaty",
            })}{" "}
            (Алматы)
            {" · "}
            {result.creditsUsed === null
              ? "расход кредитов неизвестен"
              : `за этот запрос ${result.creditsUsed} кр.`}
          </p>
          {!result.items.length && (
            <p className="text-sm text-zinc-300">
              По этой теме vidIQ не вернул результатов.
            </p>
          )}
          {result.items.map((item, index) => {
            const url = youtubeSource(item.url);
            return (
              <article
                key={index}
                className="min-w-0 space-y-2 rounded-lg border border-white/[0.08] p-3"
              >
                <h4 className="break-words text-sm font-semibold text-white">
                  {item.title}
                </h4>
                {item.detail && (
                  <p className="whitespace-pre-line break-words text-sm text-zinc-300">
                    {item.detail}
                  </p>
                )}
                {item.metrics?.map((metric, i) => (
                  <p key={i} className="break-words text-xs text-zinc-300">
                    {metric.label} · {metric.value.toLocaleString("ru-RU")}{" "}
                    {metric.unit}
                  </p>
                ))}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={buttonClass}
                    aria-pressed={selected === item}
                    onClick={() => {
                      if (selected !== item) setShot(suggestShot(result, item));
                      setSelected(item);
                      setMessage("");
                      setError("");
                    }}
                  >
                    Взять в план
                  </button>
                  {url && (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center px-2 text-sm text-cyan-200 underline"
                    >
                      Источник на YouTube
                    </a>
                  )}
                </div>
              </article>
            );
          })}
          {selected && (
            <div
              ref={editor}
              tabIndex={-1}
              className="space-y-3 border-t border-white/10 pt-3"
            >
              <p className="break-words text-sm text-zinc-300">
                Ориентир из vidIQ · {selected.title}
              </p>
              <TextField
                title="Замысел для съёмки"
                multiline
                maxLength={1200}
                value={shot}
                onChange={(text) => {
                  setShot(text);
                  setMessage("");
                }}
              />
              {destination}
              {footage.some((clip) => clip.label.trim()) && (
                <label className="block text-sm text-zinc-300">
                  Кадр из каталога этого дня
                  <select
                    className={inputClass}
                    value={
                      footage.some((clip) => clip.id === clipId) ? clipId : ""
                    }
                    onChange={(event) => {
                      setClipId(event.target.value);
                      setMessage("");
                    }}
                  >
                    <option value="">Без привязки к кадру</option>
                    {footage
                      .filter((clip) => clip.label.trim())
                      .map((clip) => (
                        <option key={clip.id} value={clip.id}>
                          {clip.label}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <button
                type="button"
                disabled={!shot.trim()}
                className={buttonClass}
                onClick={() =>
                  void run(async () => {
                    setMessage(
                      await onPlan(
                        storyboardEntry(
                          result,
                          selected,
                          shot,
                          footage.find((clip) => clip.id === clipId)?.label,
                        ),
                      ),
                    );
                  })
                }
              >
                {actionLabel}
              </button>
            </div>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="text-sm text-emerald-200">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-200">
          {error}
        </p>
      )}
    </fieldset>
  );
}
