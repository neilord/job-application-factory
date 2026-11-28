import type { PreferencesConfig } from "./config/index.js";
import { normalizeIdentity } from "./store/types.js";

function words(value: string): string {
  return normalizeIdentity(value)
    .replace(/\.(?=$|[^\p{L}\p{N}])/gu, "")
    .replace(/[^\p{L}\p{N}+#.]+/gu, " ")
    .trim();
}

export function hasPhrase(value: string, phrase: string): boolean {
  const target = words(phrase);
  return target !== "" && ` ${words(value)} `.includes(` ${target} `);
}

// Like hasPhrase, but the phrase's words may be spread out, in order, with at
// most `maxInserted` extra words between them in total. Words must match
// whole: "Senior Backend Python Developer" contains "Senior Backend
// Developer", but "Senior Data Engineer" does not contain "Senior Backend
// Engineer".
export function hasSpacedPhrase(
  value: string,
  phrase: string,
  maxInserted = 2,
): boolean {
  const target = words(phrase).split(" ").filter(Boolean);
  const tokens = words(value).split(" ").filter(Boolean);
  if (!target.length) return false;
  return tokens.some((token, start) => {
    if (token !== target[0]) return false;
    let end = start;
    for (const word of target.slice(1)) {
      end = tokens.indexOf(word, end + 1);
      if (end < 0) return false;
    }
    return end - start + 1 - target.length <= maxInserted;
  });
}

export {
  countryCode,
  countryName,
  leadingCountry,
} from "./geography/countries.js";
export {
  locationCountries,
  matchesGeography,
  postingGeography,
  unrestrictedRemote,
} from "./geography/index.js";

type RoleFamily = PreferencesConfig["role_families"][number];

export function roleFamily(
  title: string,
  families: readonly RoleFamily[],
): RoleFamily | undefined {
  const normalized = normalizeIdentity(title);
  return (
    families.find((family) =>
      [...family.titles, ...family.synonyms].some(
        (term) => normalizeIdentity(term) === normalized,
      ),
    ) ??
    families.find((family) =>
      [...family.titles, ...family.synonyms].some((term) =>
        hasPhrase(title, term),
      ),
    ) ??
    families.find((family) =>
      [...family.titles, ...family.synonyms].some((term) =>
        hasSpacedPhrase(title, term),
      ),
    )
  );
}
