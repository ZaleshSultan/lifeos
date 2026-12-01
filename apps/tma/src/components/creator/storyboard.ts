import type {
  CreatorResearchItem,
  CreatorResearchKind,
  CreatorResearchResult,
} from "../../../../../packages/core/src/creator.js";

export const researchLabels: Record<CreatorResearchKind, string> = {
  trends: "Тренды",
  keywords: "Ключевые слова",
  competitors: "Каналы в нише",
  ideas: "Идеи для съёмки",
};

// The journal is never sent to vidIQ. This editable suggestion is composed locally.
export function suggestShot(
  result: CreatorResearchResult,
  item: CreatorResearchItem,
) {
  const reference =
    (item.presentation === "report_excerpt" && item.detail
      ? item.detail.trim().split("\n")[0].slice(0, 120)
      : item.title) || item.title;
  if (result.kind === "keywords")
    return `Как я отвечу на «${reference}» одним эпизодом из своего дня? Снять действие и записать, что получилось.`;
  if (result.kind === "competitors")
    return `Что мне интересно в подходе канала «${item.title}» к теме «${result.query}»? Выбрать один эпизод IDEAL HUMAN и рассказать о нём от первого лица.`;
  return `После примера «${reference}» какой вопрос о теме «${result.query}» я могу проверить на себе? Снять один момент до и после действия, затем записать своё наблюдение.`;
}

export function youtubeSource(url?: string) {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      ["www.youtube.com", "youtube.com", "youtu.be"].includes(parsed.host)
    )
      return parsed.href;
  } catch {
    // A result without a usable link can still be attributed by title.
  }
  return undefined;
}

export function storyboardEntry(
  result: CreatorResearchResult,
  item: CreatorResearchItem,
  shot: string,
  clipLabel?: string,
) {
  const url = youtubeSource(item.url);
  return [
    shot.trim(),
    clipLabel && `Мой кадр из каталога: ${clipLabel}`,
    `Источник: vidIQ · ${researchLabels[result.kind]} · «${item.title}» · запрос «${result.query}» · ${result.fetchedAt.slice(0, 10)}`,
    url,
    item.presentation === "report_excerpt" &&
      item.detail &&
      `Фрагмент отчёта: ${item.detail.replace(/\s+/g, " ").trim().slice(0, 260)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export class StoryboardFull extends Error {}

export function appendStoryboard(current: string, entry: string) {
  if (`\n\n${current}\n\n`.includes(`\n\n${entry}\n\n`)) return current;
  const next = current ? `${current}\n\n${entry}` : entry;
  if (next.length > 4000) throw new StoryboardFull();
  return next;
}
