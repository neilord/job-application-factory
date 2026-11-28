import { iso6393To1 } from "iso-639-3/iso6393-to-1.js";

const codes = new Set(Object.values(iso6393To1));
const englishNames = new Intl.DisplayNames(["en"], { type: "language" });

export function isLanguageCode(value: string): boolean {
  return codes.has(value);
}

export function listedLanguageCode(value: string | undefined): string | null {
  if (!value) return null;
  const name = value.normalize("NFKC").trim().toLowerCase();
  if (isLanguageCode(name)) return name;
  for (const code of codes) {
    if (englishNames.of(code)?.toLowerCase() === name) return code;
  }
  for (const code of codes) {
    const nativeNames = new Intl.DisplayNames([code], { type: "language" });
    if (nativeNames.of(code)?.toLowerCase() === name) return code;
  }
  return null;
}
