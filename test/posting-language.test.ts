import { expect, it } from "vitest";
import {
  confidentLanguage,
  detectLanguage,
} from "../src/prescreen/language.js";
import { postings } from "./fixtures/posting-languages.js";

it.each(Object.entries(postings))("detects %s postings", (language, text) => {
  const detected = detectLanguage(text);
  expect(detected.language).toBe(language);
  expect(detected.language_confidence).toBeGreaterThanOrEqual(
    confidentLanguage,
  );
  expect(detected.language_confidence).toBeLessThanOrEqual(1);
});

it.each([
  "",
  "1234567890 ".repeat(10),
  "Wir arbeiten in der Bibliothek.",
  "remote senior developer hybrid opportunity software engineering developer remote hybrid",
])("assigns low confidence to %j", (text) => {
  expect(detectLanguage(text).language_confidence).toBeLessThan(
    confidentLanguage,
  );
});
