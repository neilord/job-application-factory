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

// Words that may not be inserted into a spaced match, because they change the
// role rather than qualify it: "Software Test Engineer" is not a "Software
// Engineer", "Product Marketing Manager" is not a "Product Manager", and
// "Account Management Executive" is not an "Account Executive". Seniority,
// languages, stacks and product areas ("Senior", "Python", "Full Stack",
// "Payments", "Platform", "Development") stay insertable. Deliberately left
// out because they are usually still the same role: "automation",
// "integration", "systems", "ml", "growth", "technical". The list is lowercase
// and matched against whole tokens after normalization, so "Pre-Sales" is
// caught by "sales" and "Help Desk" by "help".
export const ROLE_CHANGING_WORDS: ReadonlySet<string> = new Set([
  // Testing and quality
  "qa",
  "qc",
  "quality",
  "assurance",
  "test",
  "testing",
  "tester",
  "sdet",
  // Sales, accounts and customer-facing
  "sales",
  "presales",
  "solution",
  "solutions",
  "customer",
  "success",
  "account",
  "accounts",
  "partner",
  "partners",
  "partnerships",
  "business",
  "consulting",
  // Support and delivery
  "support",
  "help",
  "helpdesk",
  "desk",
  "service",
  "services",
  "field",
  "implementation",
  "operations",
  "ops",
  // Facilities and other engineering disciplines
  "center",
  "centre",
  "entry",
  "network",
  "networking",
  "hardware",
  "electrical",
  "mechanical",
  "manufacturing",
  "it",
  "security",
  // Compliance, legal and finance
  "compliance",
  "license",
  "licensing",
  "legal",
  "risk",
  "audit",
  "finance",
  "financial",
  "accounting",
  // Management
  "management",
  "manager",
  "director",
  "program",
  "project",
  // Other functions
  "data",
  "analytics",
  "analyst",
  "research",
  "design",
  "ux",
  "marketing",
  "content",
  "recruiting",
  "recruitment",
  "recruiter",
  "talent",
  "hr",
  "people",
]);

// Like hasPhrase, but the phrase's words may be spread out, in order, with at
// most `maxInserted` extra words between them in total, within one title
// segment, and no inserted word may be in ROLE_CHANGING_WORDS. Words must
// match whole: "Senior Backend Python Developer" contains "Senior Backend
// Developer", but "Senior Data Engineer" does not contain "Senior Backend
// Engineer", "Backend Lead / Data Engineer" does not contain "Backend
// Engineer", and "Software Test Engineer" does not contain "Software
// Engineer".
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
        else if (ROLE_CHANGING_WORDS.has(tokens[i] as string)) return false;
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
