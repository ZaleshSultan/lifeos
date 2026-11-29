import { useState } from "react";
import { request } from "../../api/client";

type Event = {
  id: string;
  occurredAt: string;
  kind: string;
  payload: {
    title?: string;
    nextLesson?: { title: string } | null;
    correct?: number;
    total?: number;
    actualMinutes?: number;
    dueCards?: number;
  };
};
function describe(event: Event) {
  const data = event.payload;
  switch (event.kind) {
    case "lesson.completed":
      return "Завершён урок";
    case "quiz.graded":
      return `Самопроверка · ${data.correct} из ${data.total}`;
    case "session.recorded":
      return `Фактически потрачено ${data.actualMinutes} мин`;
    case "study.plan.updated":
      return (
        "Следующий урок: " +
        (data.nextLesson?.title ?? "нет") +
        " · карточек к повторению: " +
        data.dueCards
      );
    case "study.recommended":
      return `Следующий шаг · карточек к повторению: ${data.dueCards}`;
    default:
      return "Учебное событие";
  }
}
export function EcosystemLink() {
  const [installation, setInstallation] = useState("");
  const [token, setToken] = useState("");
  const [events, setEvents] = useState<Event[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(action: "issue" | "summary" | "revoke") {
    setBusy(true);
    setToken("");
    const resource =
      "/api/tma/ecosystem/" + encodeURIComponent(installation.trim());
    try {
      if (action === "summary") {
        const result = await request<{
          events: Event[];
          connection: "active" | "revoked" | "unlinked";
        }>(resource + "/summary");
        setEvents(result.events);
        setMessage(
          {
            active: "Ключ действует.",
            revoked: "Ключ отозван.",
            unlinked: "Эта установка ещё не привязана к вашему профилю.",
          }[result.connection] +
            (result.events.length
              ? " Полученные события показаны ниже."
              : " Учебных событий нет."),
        );
      } else if (action === "issue") {
        const grant = await request<{ token: string }>(resource + "/grant", {
          method: "POST",
          body: JSON.stringify({ confirm: true }),
        });
        setToken(grant.token);
        setMessage(
          "Скопируйте ключ в «Подключения» Ecosystem. Предыдущий ключ этой установки отозван.",
        );
      } else {
        await request(resource + "/grant", { method: "DELETE" });
        setMessage("Доступ этой установки отключён.");
      }
    } catch {
      setMessage(
        "Не удалось выполнить операцию. Проверьте ID установки и версию сервера.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="space-y-3 rounded-xl border border-white/20 p-4">
      <summary>Личное обучение · Ecosystem</summary>
      <label className="block">
        ID установки из экрана «Подключения»
        <input
          className="block w-full bg-transparent p-2"
          value={installation}
          disabled={busy}
          onChange={(e) => {
            setInstallation(e.target.value);
            setEvents([]);
            setMessage("");
            setToken("");
          }}
        />
      </label>
      <p>
        Привязка разрешает этой установке отправлять учебные результаты и
        предлагать уроки и повторение карточек в учебном плане LifeOS.
      </p>
      <div className="flex flex-wrap gap-3">
        {(
          [
            ["issue", "Выдать новый ключ"],
            ["summary", "Прочитать события"],
            ["revoke", "Отозвать ключ"],
          ] as const
        ).map(([action, label]) => (
          <button
            key={action}
            type="button"
            className="min-h-11 rounded-lg border p-2"
            disabled={busy || !installation.trim()}
            onClick={() => void run(action)}
          >
            {label}
          </button>
        ))}
      </div>
      <p role="status">{message}</p>
      {token && (
        <label className="block">
          Одноразовый показ ключа
          <input
            className="block w-full bg-transparent"
            readOnly
            value={token}
            onFocus={(e) => e.target.select()}
          />
        </label>
      )}
      <ul>
        {events.map((e) => (
          <li key={e.id}>
            {e.payload.title && e.payload.title + " — "}
            {describe(e)} ·{" "}
            <time dateTime={e.occurredAt}>
              {new Date(e.occurredAt).toLocaleString("ru")}
            </time>
          </li>
        ))}
      </ul>
    </details>
  );
}
