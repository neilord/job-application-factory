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

// Title separators: a spaced match may not span two parts of a title such as
// "Backend Lead / Data Engineer". A bare hyphen ("Front-end") is not one.
const TITLE_SEGMENT = /\s+[-\u2013\u2014]\s+|[/|,()]/u;

// Like hasPhrase, but the phrase's words may be spread out, in order, with at
// most `maxInserted` extra words between them in total, within one title
// segment. Words must match whole: "Senior Backend Python Developer" contains
// "Senior Backend Developer", but "Senior Data Engineer" does not contain
// "Senior Backend Engineer", and "Backend Lead / Data Engineer" does not
// contain "Backend Engineer".
export function hasSpacedPhrase(
  value: string,
  phrase: string,
  maxInserted = 2,
): boolean {
  const target = words(phrase).split(" ").filter(Boolean);
  if (!target.length) return false;
  const span = target.length + maxInserted;
  return value.split(TITLE_SEGMENT).some((segment) => {
    const tokens = words(segment).split(" ").filter(Boolean);
    return tokens.some((token, start) => {
      if (token !== target[0]) return false;
      // Greedy in-order match inside the longest allowed window.
      let next = 1;
      const limit = Math.min(tokens.length, start + span);
      for (let i = start + 1; i < limit && next < target.length; i++) {
        if (tokens[i] === target[next]) next++;
      }
      return next === target.length;
    });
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
