import type { PreferencesConfig } from "../config/index.js";
import { singularWord } from "../matching.js";
import { normalizeIdentity } from "../store/identity.js";
import type { ScreenFinding } from "../store/types.js";

export const ROLE_FAMILY_GATE = "FIT/no_role_family";
export const NEAR_MISS_LIMIT = 25;
export const NEAR_MISS_MAX = 200;

export interface GateCount {
  /** Parked postings with at least one failing finding for this gate. */
  parked: number;
  /** Parked postings for which this is the only failing gate. */
  alone: number;
}

export interface NearMiss {
  title: string;
  count: number;
  sample_job_id: number;
  /** Words the title shares with a role family title or synonym. */
  relevance: string[];
}

interface ParkedRow {
  job_id: number;
  findings: readonly ScreenFinding[];
}

type RoleFamily = PreferencesConfig["role_families"][number];

export interface SummaryOptions {
  /** Role families whose words rank near misses (see relevanceWords). */
  families?: readonly RoleFamily[];
  /** Maximum near misses to return. Defaults to NEAR_MISS_LIMIT. */
  limit?: number;
}

// Words that say nothing about the role: grammatical function words in the
// languages postings commonly use, and seniority or level words (as in
// prescreen/vocabulary, where "manager" and "director" are levels). "Senior
// Barkeeper" must not look relevant to "Senior Software Engineer".
const IGNORED_WORDS: ReadonlySet<string> = new Set(
  [
    "a an and at for in of on or the to with", // English
    "der die das und für im mit von zu", // German
    "de het een en van voor met op", // Dutch
    "le la les des du et y el del", // French and Spanish
    "senior sr junior jr mid level intermediate lead principal staff chief",
    "head intern internship trainee i ii iii iv 1 2 3",
    "manager director executive vp", // seniority levels in prescreen/vocabulary
  ].flatMap((line) => line.split(" ")),
);

// A title's role words: normalized, split on anything but letters, digits,
// "+", "#" and "-", folded to singular (see singularWord) and without
// IGNORED_WORDS. A hyphenated compound stays one word with its hyphens
// dropped, so "Front-end" and "Frontend" share "frontend" while "Back-end"
// does not share "end" with "Front-end". "Senior AI Engineers" ->
// ["ai", "engineer"]; short words such as "ai" and "qa" count.
function relevanceWords(value: string): string[] {
  return normalizeIdentity(value)
    .split(/[^\p{L}\p{N}+#-]+/u)
    .map((word) => word.replace(/-/gu, ""))
    .filter(Boolean)
    .map(singularWord)
    .filter((word) => !IGNORED_WORDS.has(word));
}

const familyWordsCache = new WeakMap<readonly RoleFamily[], Set<string>>();

function familyWords(families: readonly RoleFamily[]): Set<string> {
  let words = familyWordsCache.get(families);
  if (!words) {
    words = new Set(
      families.flatMap(({ titles, synonyms }) =>
        [...titles, ...synonyms].flatMap(relevanceWords),
      ),
    );
    familyWordsCache.set(families, words);
  }
  return words;
}

// The title before its first " - ", ",", "(" or "|", which usually starts a
// location, level or team qualifier: "Solution Engineer - Berlin" and
// "Solution Engineer (EMEA)" group as "Solution Engineer".
function baseTitle(title: string): string {
  return title.split(/\s[-–—]\s|[,(|]/u, 1)[0]?.trim() || title.trim();
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Tallies parked postings by failing gate, and groups postings whose only
 * failing gate is FIT/no_role_family by base title. Near misses sharing more
 * role words with the configured families come first, then by count, so a
 * relevant title is not pushed below the cut by high-volume unrelated ones.
 * Uses findings already produced by the run; it makes no further calls.
 */
export function summarizeParked(
  parked: readonly ParkedRow[],
  titles: ReadonlyMap<number, string>,
  { families = [], limit = NEAR_MISS_LIMIT }: SummaryOptions = {},
): { gate_summary: Record<string, GateCount>; near_misses: NearMiss[] } {
  const counts = new Map<string, GateCount>();
  const groups = new Map<
    string,
    { count: number; sample: number; spellings: Map<string, number> }
  >();
  for (const { job_id, findings } of parked) {
    const gates = new Set(
      findings
        .filter(({ result }) => result === "fail")
        .map(({ gate }) => gate),
    );
    for (const gate of gates) {
      const count = counts.get(gate) ?? { parked: 0, alone: 0 };
      count.parked++;
      if (gates.size === 1) count.alone++;
      counts.set(gate, count);
    }
    const title = titles.get(job_id);
    if (gates.size !== 1 || !gates.has(ROLE_FAMILY_GATE) || !title) continue;
    const display = baseTitle(title);
    const key = normalizeIdentity(display);
    const group = groups.get(key) ?? {
      count: 0,
      sample: job_id,
      spellings: new Map<string, number>(),
    };
    group.count++;
    group.spellings.set(display, (group.spellings.get(display) ?? 0) + 1);
    groups.set(key, group);
  }
  const byCount = <T>(entries: [string, T][], count: (value: T) => number) =>
    entries.sort(([a, x], [b, y]) => count(y) - count(x) || compareText(a, b));
  const gate_summary = Object.fromEntries(
    byCount([...counts], ({ parked }) => parked),
  );
  const wanted = familyWords(families);
  const near_misses = [...groups.values()]
    .map(({ count, sample, spellings }): NearMiss => {
      const title = byCount([...spellings], (n) => n)[0]?.[0] ?? "";
      const relevance = [
        ...new Set(relevanceWords(title).filter((word) => wanted.has(word))),
      ].sort(compareText);
      return { title, count, sample_job_id: sample, relevance };
    })
    .sort(
      (a, b) =>
        b.relevance.length - a.relevance.length ||
        b.count - a.count ||
        compareText(a.title, b.title),
    )
    .slice(0, limit);
  return { gate_summary, near_misses };
}
