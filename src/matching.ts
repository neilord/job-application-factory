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

// Words a spaced match may insert between a term's own words, because they
// qualify the role without changing it: seniority and level, programming
// languages, runtimes and frontend frameworks, "software", and major cloud
// platforms. Anything else inserted,
// such as "Category" in "Product Category Manager", "Safety" in "Software
// Safety Engineer" or "Payable" in "Account Payable Executive", fails the
// match. The user's own ranking_terms.stack and ranking_terms.domain terms
// are allowed too (see titleQualifiers). "R" is left out because "R&D" splits
// into "r" and "d", and "Head" because "Head of" is a different role. Entries
// go through words(), so "Objective-C" is two words and ".NET", "Node.js",
// "C++" and "C#" keep their symbols.
export const TITLE_QUALIFIERS: readonly string[] = [
  // Seniority and level
  "senior",
  "sr",
  "junior",
  "jr",
  "mid",
  "mid level",
  "lead",
  "principal",
  "staff",
  "chief",
  "i",
  "ii",
  "iii",
  "iv",
  "1",
  "2",
  "3",
  // Languages and runtimes
  "python",
  "go",
  "golang",
  "java",
  "kotlin",
  "scala",
  "rust",
  "ruby",
  "rails",
  "node",
  "nodejs",
  "node.js",
  "typescript",
  "javascript",
  "php",
  "elixir",
  "erlang",
  "clojure",
  "haskell",
  "c",
  "c++",
  "c#",
  ".net",
  "dotnet",
  "swift",
  "objective-c",
  "dart",
  "perl",
  "sql",
  "jvm",
  // Frontend frameworks
  "react",
  "vue",
  "angular",
  // "Backend Software Engineer" is a backend engineer.
  "software",
  // Cloud platforms
  "cloud",
  "aws",
  "gcp",
  "azure",
  "kubernetes",
  "k8s",
];

// "Development" qualifies only an engineer or developer: "Software
// Development Engineer" is a software engineer, but "Product Development
// Manager" is not a product manager.
const DEVELOPMENT_ROLES: ReadonlySet<string> = new Set([
  "engineer",
  "developer",
]);

// Testing words make a title a test or QA role wherever they appear, even
// outside the matched words: "Software Development Engineer in Test" and
// "QA - Software Development Engineer" are not software engineers. Matched as
// whole tokens with dots removed, so "Q.A." counts.
const TEST_ROLE_WORDS: ReadonlySet<string> = new Set([
  "qa",
  "qc",
  "quality",
  "assurance",
  "test",
  "testing",
  "tester",
  "sdet",
  "verification",
  "validation",
]);

function tokens(value: string): string[] {
  return words(value).split(" ").filter(Boolean);
}

// Qualifiers as token lists, longest first so "mid level" wins over "mid".
function normalizeQualifiers(qualifiers: readonly string[]): string[][] {
  return qualifiers
    .map(tokens)
    .filter((qualifier) => qualifier.length > 0)
    .sort((a, b) => b.length - a.length);
}

const BUILT_IN_QUALIFIERS = normalizeQualifiers(TITLE_QUALIFIERS);

// Like hasPhrase, but the phrase's words may be spread out, in order, within
// one title segment, with at most `maxInserted` words inserted between them in
// total. Every inserted word must belong to an allowed qualifier: one of
// TITLE_QUALIFIERS or `qualifiers` (each word of a multi-word qualifier
// counts), or "development" when the phrase's next word is "engineer" or
// "developer". Words
// before or after the matched words are not checked, except that the title
// may not contain a testing word (TEST_ROLE_WORDS) outside the phrase's own
// words. "Senior Backend Python Developer" contains "Senior Backend
// Developer", but "Senior Data Engineer" does not contain "Senior Backend
// Engineer", "Backend Lead / Data Engineer" does not contain "Backend
// Engineer", "Product Category Manager" does not contain "Product Manager",
// and "Software Development Engineer in Test" does not contain "Software
// Engineer".
export function hasSpacedPhrase(
  value: string,
  phrase: string,
  qualifiers: readonly string[] = [],
  maxInserted = 2,
): boolean {
  const target = tokens(phrase);
  if (!target.length) return false;
  const own = new Set(target);
  if (
    tokens(value).some(
      (token) =>
        !own.has(token) && TEST_ROLE_WORDS.has(token.replace(/\./g, "")),
    )
  )
    return false;
  const allowed = qualifiers.length
    ? normalizeQualifiers([...TITLE_QUALIFIERS, ...qualifiers])
    : BUILT_IN_QUALIFIERS;
  // Length of the allowed qualifier starting at segment[at], or 0.
  const qualifierAt = (segment: string[], at: number, nextWord = "") => {
    if (segment[at] === "development" && DEVELOPMENT_ROLES.has(nextWord))
      return 1;
    return (
      allowed.find((qualifier) =>
        qualifier.every((word, offset) => segment[at + offset] === word),
      )?.length ?? 0
    );
  };
  return value.split(TITLE_SEGMENT).some((part) => {
    const segment = tokens(part);
    return segment.some((token, start) => {
      if (token !== target[0]) return false;
      let next = 1;
      let inserted = 0;
      let at = start + 1;
      while (next < target.length && at < segment.length) {
        if (segment[at] === target[next]) {
          next++;
          at++;
          continue;
        }
        const length = qualifierAt(segment, at, target[next]);
        if (!length || inserted + length > maxInserted) return false;
        inserted += length;
        at += length;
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

// Extra words a spaced role-family match may insert: the user's own stack and
// domain ranking terms, so domain ["payments"] lets "Senior Backend Payments
// Engineer" match "Senior Backend Engineer".
export function titleQualifiers(
  preferences: Pick<PreferencesConfig, "ranking_terms">,
): string[] {
  return [
    ...preferences.ranking_terms.stack,
    ...preferences.ranking_terms.domain,
  ];
}

export function roleFamily(
  title: string,
  families: readonly RoleFamily[],
  qualifiers: readonly string[] = [],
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
        hasSpacedPhrase(title, term, qualifiers),
      ),
    )
  );
}
