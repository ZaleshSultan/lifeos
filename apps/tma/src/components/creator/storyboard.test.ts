import { describe, expect, it } from "vitest";
import type { CreatorResearchResult } from "../../../../../packages/core/src/creator.js";
import {
  appendStoryboard,
  storyboardEntry,
  StoryboardFull,
  suggestShot,
  youtubeSource,
} from "./storyboard";

const result: CreatorResearchResult = {
  kind: "ideas",
  query: "учёба",
  source: "vidiq_public",
  items: [],
  fetchedAt: "2026-11-03T00:00:00Z",
  expiresAt: "2026-11-04T00:00:00Z",
  cached: true,
  creditsUsed: 0,
};

describe("research to storyboard", () => {
  it("keeps editable suggestions separate from the source and retains attribution", () => {
    const item = {
      title: "Название чужого видео",
      url: "https://www.youtube.com/watch?v=example1234",
    };
    expect(suggestShot(result, item)).toContain("проверить на себе");
    const entry = storyboardEntry(
      result,
      item,
      " Мой первый кадр\n\nМой финал ",
    );
    expect(entry).toContain("Мой первый кадр\n\nМой финал\nИсточник: vidIQ");
    expect(entry).toContain("Название чужого видео");
    expect(entry).toContain("2026-11-03");
    expect(entry).toContain(item.url);
    const original = "Ранее записано\n";
    const combined = appendStoryboard(original, entry);
    expect(combined.startsWith(original)).toBe(true);
    expect(appendStoryboard(combined, entry)).toBe(combined);
  });
  it("attributes a text-only research fragment and the author's chosen footage", () => {
    const report = {
      presentation: "report_excerpt" as const,
      title: "Публичные примеры vidIQ",
      detail: "Второй пример из отчёта\nИсточник",
    };
    expect(suggestShot(result, report)).toContain("Второй пример");
    const entry = storyboardEntry(
      result,
      report,
      "Моя история",
      "Тренировка утром",
    );
    expect(entry).toContain(
      "Фрагмент отчёта: Второй пример из отчёта Источник",
    );
    expect(entry).toContain("Мой кадр из каталога: Тренировка утром");
  });
  it("uses the structured keyword or title when the result has a note but no URL", () => {
    const item = {
      title: "учёба без телефона",
      detail: "Примечание vidIQ о спросе",
    };
    for (const kind of ["keywords", "ideas"] as const) {
      expect(suggestShot({ ...result, kind }, item)).toContain(item.title);
      expect(suggestShot({ ...result, kind }, item)).not.toContain(item.detail);
    }
  });
  it("refuses to discard existing notes to fit a research idea", () => {
    expect(appendStoryboard("", "a".repeat(4000))).toHaveLength(4000);
    expect(() => appendStoryboard("a".repeat(3999), "b")).toThrow(
      StoryboardFull,
    );
  });
  it("only links to HTTPS YouTube sources", () => {
    for (const url of [
      "javascript:alert(1)",
      "https://youtube.com.example.org/",
      "https://x@youtube.com/",
      "http://youtu.be/example",
    ]) {
      expect(youtubeSource(url)).toBeUndefined();
    }
    expect(youtubeSource("https://youtu.be/example1234")).toBe(
      "https://youtu.be/example1234",
    );
  });
});
