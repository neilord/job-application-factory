import type { PreferencesConfig } from "./config/index.js";
import { normalizeIdentity } from "./store/types.js";

// Screening asks hasPhrase about the same clause or description for dozens of
// phrases in a row (every language name, every term), so remember recent
// results instead of normalizing the same text again for each phrase.
const recentWords = new Map<string, string>();
const recentWordsLimit = 256;

/** words(value) wrapped in single spaces, for whole-phrase searches. */
function paddedWords(value: string): string {
  const cached = recentWords.get(value);
  if (cached !== undefined) return cached;
  const result = ` ${normalizeIdentity(value)
    .replace(/\.(?=$|[^\p{L}\p{N}])/gu, "")
    .replace(/[^\p{L}\p{N}+#.]+/gu, " ")
    .trim()} `;
  if (recentWords.size >= recentWordsLimit)
    recentWords.delete(recentWords.keys().next().value as string);
  recentWords.set(value, result);
  return result;
}

function words(value: string): string {
  return paddedWords(value).slice(1, -1);
}

export function hasPhrase(value: string, phrase: string): boolean {
  const target = words(phrase);
  return target !== "" && paddedWords(value).includes(` ${target} `);
}

// Title separators: a spaced match may not span two parts of a title such as
// "Backend Lead / Data Engineer". A bare hyphen ("Front-end") is not one.
const TITLE_SEGMENT = /\s+[-\u2013\u2014]\s+|[/|,()]/u;

// Words a spaced match may insert between a term's own words, because they
// qualify the role without changing it: seniority and level, and major cloud
// platforms. Anything else inserted, such as "Category" in "Product Category
// Manager", "Safety" in "Software Safety Engineer" or "Payable" in "Account
// Payable Executive", fails the match. "Software" and "Development" are
// allowed only after a software discipline (see SOFTWARE_DISCIPLINES). The
// user's own ranking_terms.stack and ranking_terms.domain terms are allowed
// too, unless they name a different function (see FUNCTION_WORDS).
// Programming languages, runtimes and frameworks are deliberately not built
// in: "Senior Backend Python Engineer" is a Python role, so it matches "Senior
// Backend Engineer" only when the user lists Python in ranking_terms.stack
// (spellings in STACK_ALIASES count as the same term). "Head" is left out
// because "Head of" is a different role. Entries go through words().
export const TITLE_QUALIFIERS: readonly string[] = [
  // Seniority and level
  "senior",
  "sr",
  "junior",
  "jr",
  "mid",
  "mid level",
  "intermediate",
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
  // Cloud platforms
  "cloud",
  "aws",
  "gcp",
  "azure",
  "kubernetes",
  "k8s",
];

// Spellings of one stack term. A user's stack or domain term that matches any
// spelling in a group allows every spelling in it as an inserted word, so
// stack ["Go"] lets "Senior Golang Backend Engineer" match and stack
// ["Node.js"] lets "Backend NodeJS Engineer" match. Entries go through
// words(), so ".NET", "C++" and "Node.js" keep their symbols.
const STACK_ALIASES: readonly (readonly string[])[] = [
  ["go", "golang"],
  ["node", "nodejs", "node.js"],
  ["typescript", "ts"],
  ["javascript", "js"],
  [".net", "dotnet"],
  ["postgresql", "postgres"],
  ["ruby", "ruby on rails", "rails", "ror"],
  ["c#", "csharp"],
  ["c++", "cpp"],
  ["react", "reactjs", "react.js"],
  ["vue", "vuejs", "vue.js"],
];

// "Software" qualifies a term word that names a software discipline:
// "Backend Software Engineer" is a backend engineer and "Platform Software
// Engineer" a platform engineer, but "Systems Software Engineer", "Network
// Software Engineer" and "Security Software Engineer" are software engineers,
// not systems, network or security engineers. The word before the insertion
// point decides, so "Senior Backend Software Developer" matches "Senior
// Backend Developer".
const SOFTWARE_DISCIPLINES: ReadonlySet<string> = new Set([
  "software",
  "backend",
  "frontend",
  "full",
  "fullstack",
  "web",
  "mobile",
  "ios",
  "android",
  "ml",
  "ai",
  "data",
  "platform",
]);

// "Development" qualifies the same disciplines, minus "data" and "platform",
// and only before "engineer" or "developer": "Software Development Engineer"
// is a software engineer, but "Product Development Engineer" (often a
// mechanical role), "Platform Development Engineer" (often hardware) and
// "Sales Development Engineer" are not product, platform or sales engineers.
const DEVELOPMENT_DISCIPLINES: ReadonlySet<string> = new Set(
  [...SOFTWARE_DISCIPLINES].filter(
    (word) => word !== "data" && word !== "platform",
  ),
);
const DEVELOPMENT_ROLES: ReadonlySet<string> = new Set([
  "engineer",
  "developer",
]);

// Words that name a different function. A user's ranking term containing one
// is not allowed as an inserted word, so domain ["marketing"] does not make
// "Product Marketing Manager" a product manager, nor domain ["security"]
// "Software Security Engineer" a software engineer. Testing words
// (TEST_ROLE_WORDS) are refused the same way.
const FUNCTION_WORDS: ReadonlySet<string> = new Set([
  "marketing",
  "sales",
  "operations",
  "ops",
  "support",
  "analytics",
  "security",
  "data",
  "design",
  "finance",
  "legal",
  "hr",
  "program",
  "project",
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

const ALIAS_GROUPS = STACK_ALIASES.map((group) =>
  group.map((alias) => tokens(alias).join(" ")),
);

// The given terms plus every other spelling of each (see STACK_ALIASES).
function withAliases(qualifiers: readonly string[]): string[] {
  const expanded = [...qualifiers];
  for (const qualifier of qualifiers) {
    const key = tokens(qualifier).join(" ");
    const group = ALIAS_GROUPS.find((spellings) => spellings.includes(key));
    if (group) expanded.push(...group);
  }
  return expanded;
}

// Screening passes the same qualifiers for every posting and term, so keep
// the last expanded list instead of rebuilding it on each call.
let lastQualifiers: { key: string; allowed: string[][] } | undefined;

// TITLE_QUALIFIERS plus the user's `qualifiers` and their STACK_ALIASES
// spellings, as token lists, longest first; a user qualifier containing a
// FUNCTION_WORDS or TEST_ROLE_WORDS word is dropped.
function allowedQualifiers(qualifiers: readonly string[]): string[][] {
  if (!qualifiers.length) return BUILT_IN_QUALIFIERS;
  const key = qualifiers.join("\u0000");
  if (lastQualifiers?.key === key) return lastQualifiers.allowed;
  const userQualifiers = normalizeQualifiers(withAliases(qualifiers)).filter(
    (qualifier) =>
      !qualifier.some(
        (word) =>
          FUNCTION_WORDS.has(word) ||
          TEST_ROLE_WORDS.has(word.replace(/\./g, "")),
      ),
  );
  const allowed = userQualifiers.length
    ? [...BUILT_IN_QUALIFIERS, ...userQualifiers].sort(
        (a, b) => b.length - a.length,
      )
    : BUILT_IN_QUALIFIERS;
  lastQualifiers = { key, allowed };
  return allowed;
}

// Like hasPhrase, but the phrase's words may be spread out, in order, within
// one title segment, with at most `maxInserted` words inserted between them in
// total. Every inserted word must belong to an allowed qualifier: one of
// TITLE_QUALIFIERS or `qualifiers` and their STACK_ALIASES spellings (each
// word of a multi-word qualifier counts; a qualifier containing a
// FUNCTION_WORDS or TEST_ROLE_WORDS word is ignored), "software" after a SOFTWARE_DISCIPLINES word, or "development"
// after a DEVELOPMENT_DISCIPLINES word and before "engineer" or "developer".
// Words before or after the matched words are not checked, except that the
// title may not contain a testing word (TEST_ROLE_WORDS) outside the phrase's
// own words. With qualifiers ["Python"], "Senior Backend Python Developer"
// contains "Senior Backend Developer"; without them it does not. "Senior
// Data Engineer" does not contain "Senior Backend Engineer", "Backend Lead /
// Data Engineer" does not contain "Backend Engineer", "Product Category
// Manager" does not contain "Product Manager", and "Software Development
// Engineer in Test" does not contain "Software Engineer". With `plurals`,
// title and phrase words compare by singularWord, for roleFamily's fallback.
export function hasSpacedPhrase(
  value: string,
  phrase: string,
  qualifiers: readonly string[] = [],
  maxInserted = 2,
  plurals = false,
): boolean {
  const target = tokens(phrase);
  if (!target.length) return false;
  // With `plurals`, a title word equals a term word when their singular forms
  // match (see singularWord). Qualifier and guard lookups keep raw words.
  const same = plurals
    ? (a: string | undefined, b: string | undefined) =>
        a !== undefined &&
        b !== undefined &&
        singularWord(a) === singularWord(b)
    : (a: string | undefined, b: string | undefined) => a === b;
  const own = new Set(target);
  const ownSingular = new Set(target.map(singularWord));
  if (
    tokens(value).some(
      (token) =>
        !own.has(token) &&
        !(plurals && ownSingular.has(singularWord(token))) &&
        TEST_ROLE_WORDS.has(token.replace(/\./g, "")),
    )
  )
    return false;
  const allowed = allowedQualifiers(qualifiers);
  // Length of the allowed qualifier starting at segment[at], or 0. The term's
  // previous and next words decide whether "software" and "development" count;
  // with `plurals` they compare in singular form, so "Software Engineers"
  // allows "development" as "Software Engineer" does.
  const qualifierAt = (
    segment: string[],
    at: number,
    previousTermWord: string,
    nextTermWord: string,
  ) => {
    const previousWord = plurals
      ? singularWord(previousTermWord)
      : previousTermWord;
    const nextWord = plurals ? singularWord(nextTermWord) : nextTermWord;
    if (segment[at] === "software" && SOFTWARE_DISCIPLINES.has(previousWord))
      return 1;
    if (
      segment[at] === "development" &&
      DEVELOPMENT_DISCIPLINES.has(previousWord) &&
      DEVELOPMENT_ROLES.has(nextWord)
    )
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
      if (!same(token, target[0])) return false;
      let next = 1;
      let inserted = 0;
      let at = start + 1;
      while (next < target.length && at < segment.length) {
        if (same(segment[at], target[next])) {
          next++;
          at++;
          continue;
        }
        const length = qualifierAt(
          segment,
          at,
          target[next - 1] ?? "",
          target[next] ?? "",
        );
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
  placeCountries,
  postingGeography,
  unrestrictedRemote,
} from "./geography/index.js";
export { effectiveWorkMode, inferWorkMode } from "./geography/work-mode.js";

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

// Words that end in "s" but are not plurals of a role word, or whose
// singular would name something else: "Sales" is not "Sale", "Operations" and
// "Systems" are kept apart from "Operation" and "System" on purpose, and
// "Kubernetes", "Rails", "Windows" and "Jenkins" are names. Words ending in "ss", "us", "is", "ics" or "ops"
// ("Business", "Status", "Analysis", "Analytics", "DevOps") are kept too.
const NOT_PLURAL: ReadonlySet<string> = new Set([
  "sales",
  "systems",
  "operations",
  "kubernetes",
  "rails",
  "windows",
  "jenkins",
  "series",
  "news",
  "species",
]);

/**
 * The singular form of one words() token for role-family comparison: a
 * trailing "s" is dropped from words of five or more letters, except words
 * in NOT_PLURAL and words ending in "ss", "us", "is", "ics" or "ops".
 * "Solutions" -> "solution", "Specialists" -> "specialist".
 */
export function singularWord(word: string): string {
  if (
    word.length < 5 ||
    !word.endsWith("s") ||
    NOT_PLURAL.has(word) ||
    /(?:ss|us|is|ics|ops)$/u.test(word)
  )
    return word;
  return word.slice(0, -1);
}

interface FoldedTerm {
  term: string;
  /** The term's words in singular form (see singularWord). */
  singular: string;
  /** Whether folding changes any of the term's words. */
  folds: boolean;
}

// Folded terms per families array. Screening calls roleFamily once per
// posting with the same preferences.role_families, so fold each term once.
const foldedFamilies = new WeakMap<
  readonly RoleFamily[],
  { family: RoleFamily; terms: FoldedTerm[] }[]
>();

function foldFamilies(families: readonly RoleFamily[]) {
  let folded = foldedFamilies.get(families);
  if (!folded) {
    folded = families.map((family) => ({
      family,
      terms: [...family.titles, ...family.synonyms].map((term) => {
        const raw = tokens(term);
        const singular = raw.map(singularWord);
        return {
          term,
          singular: singular.join(" "),
          folds: singular.some((word, index) => word !== raw[index]),
        };
      }),
    }));
    foldedFamilies.set(families, folded);
  }
  return folded;
}

/**
 * The first family whose title or synonym matches `title`: an exact
 * normalized match, then a whole phrase, then a spaced match (see
 * hasSpacedPhrase). When none matches, the same three passes run again with
 * simple English plurals folded on both sides (see singularWord), so
 * "Solution Engineer" matches "Solutions Engineer" and every title that
 * matched before keeps its family.
 */
export function roleFamily(
  title: string,
  families: readonly RoleFamily[],
  qualifiers: readonly string[] = [],
): RoleFamily | undefined {
  return (
    exactRoleFamily(title, families, qualifiers) ??
    pluralRoleFamily(title, families, qualifiers)
  );
}

function pluralRoleFamily(
  title: string,
  families: readonly RoleFamily[],
  qualifiers: readonly string[],
): RoleFamily | undefined {
  const raw = tokens(title);
  if (!raw.length) return undefined;
  const singularTokens = raw.map(singularWord);
  const titleFolds = singularTokens.some((word, index) => word !== raw[index]);
  const singular = singularTokens.join(" ");
  const padded = ` ${singular} `;
  // When neither the title nor a term changes under folding, the folded
  // passes compare the same words the unfolded passes already rejected, so
  // only terms that fold need checking, unless the title folds.
  const candidates = foldFamilies(families)
    .map(({ family, terms }) => ({
      family,
      terms: titleFolds ? terms : terms.filter((term) => term.folds),
    }))
    .filter(({ terms }) => terms.length > 0);
  return (
    candidates.find(({ terms }) =>
      terms.some((term) => term.singular === singular),
    ) ??
    candidates.find(({ terms }) =>
      terms.some(
        (term) => term.singular !== "" && padded.includes(` ${term.singular} `),
      ),
    ) ??
    candidates.find(({ terms }) =>
      terms.some((term) =>
        hasSpacedPhrase(title, term.term, qualifiers, 2, true),
      ),
    )
  )?.family;
}

function exactRoleFamily(
  title: string,
  families: readonly RoleFamily[],
  qualifiers: readonly string[],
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

/**
 * Warnings for title exclusions that would also exclude a role family's own
 * title or synonym, using the exclusion gate's whole-phrase match.
 */
export function titleExclusionConflicts(
  preferences: Pick<PreferencesConfig, "role_families" | "exclusions">,
): string[] {
  const warnings: string[] = [];
  // A term listed as both a title and a synonym is reported once.
  const seen = new Set<string>();
  for (const exclusion of preferences.exclusions.titles)
    for (const family of preferences.role_families)
      for (const [kind, terms] of [
        ["title", family.titles],
        ["synonym", family.synonyms],
      ] as const)
        for (const term of terms)
          if (
            hasPhrase(term, exclusion) &&
            !seen.has(`${exclusion}\u0000${normalizeIdentity(term)}`)
          ) {
            seen.add(`${exclusion}\u0000${normalizeIdentity(term)}`);
            warnings.push(
              `exclusions.titles "${exclusion}" also excludes role family ${kind} "${term}".`,
            );
          }
  return warnings;
}
