import { francAll } from "franc";
import { iso6393To1 } from "iso-639-3/iso6393-to-1.js";

export interface PostingLanguage {
  language: string | null;
  language_confidence: number;
}

export const confidentLanguage = 0.2;

export function detectLanguage(description: string): PostingLanguage {
  const sample = description
    .replace(/https?:\/\/\S+/giu, " ")
    .normalize("NFC")
    .trim()
    .slice(0, 2048);
  const unknown = { language: null, language_confidence: 0 };
  if ((sample.match(/\p{L}/gu)?.length ?? 0) < 40) return unknown;

  const [best, second] = francAll(sample);
  if (!best || best[0] === "und") return unknown;
  const language = iso6393To1[best[0]] ?? new Intl.Locale(best[0]).language;
  if (!/^[a-z]{2}$/u.test(language)) return unknown;

  // Franc always ranks its first match at 1. Use the separation from the
  // next model as a routing heuristic, not a probability.
  const margin = best[1] - (second?.[1] ?? 0);
  return { language, language_confidence: Math.min(1, margin / 0.1) };
}
