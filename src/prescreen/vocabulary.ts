import type { PreferencesConfig } from "../config/index.js";
import { seniorityLevels } from "../config/schema.js";

type Seniority = (typeof seniorityLevels)[number];

const seniorityTerms: Record<Seniority, string[]> = {
  intern: ["intern", "internship"],
  junior: ["junior", "jr", "júnior"],
  // "Intermediate" is a mid-level title at some employers, such as
  // "Intermediate Backend Engineer". Numbered levels ("Engineer II", "III")
  // are not mapped: the same number means junior at one company and senior at
  // another, so add them under screening.seniority_terms if needed.
  mid: ["mid", "mid-level", "mid level", "intermediate"],
  senior: ["senior", "sr", "sênior", "sénior"],
  staff: ["staff"],
  principal: ["principal"],
  lead: ["lead"],
  manager: ["manager"],
  director: ["director", "head of"],
  executive: [
    "executive",
    "chief",
    "evp",
    "svp",
    "vp",
    "vice-president",
    "vice president",
    "ceo",
    "cfo",
    "cio",
    "cmo",
    "coo",
    "cso",
    "cto",
  ],
};

const word = "[\\p{L}\\p{M}\\p{N}\\p{Pc}]";
const bounded = (pattern: string) => `(?<!${word})(?:${pattern})(?!${word})`;
const literal = (term: string) =>
  term
    .normalize("NFC")
    .split(/\s+/u)
    .map((part) => part.replace(/[.*+?^$\x7b\x7d()|[\]\\]/gu, "\\$&"))
    .join("\\s+");
const alternatives = (terms: string[]) =>
  [...terms]
    .sort((a, b) => b.length - a.length)
    .map(literal)
    .join("|");
const termPattern = (terms: string[]) =>
  new RegExp(bounded(alternatives(terms)), "iu");
const seniorityPatterns = new Map(
  seniorityLevels.map((level) => [level, termPattern(seniorityTerms[level])]),
);

const levelSeparator = /\s*\/\s*|\s+or\s+/iu;

export function titleSeniorities(
  title: string,
  additions: PreferencesConfig["screening"]["seniority_terms"],
): Seniority[] {
  const normalized = title.normalize("NFC");
  if (/\(\s*all levels\s*\)/iu.test(normalized)) return [];
  const highest = (value: string) =>
    seniorityLevels.findLast((level) => {
      const extras = additions[level];
      return (
        seniorityPatterns.get(level)?.test(value) ||
        (extras?.length && termPattern(extras).test(value))
      );
    });

  // Only separators between explicit level terms indicate alternatives.
  // A slash between roles or "Senior Staff" still uses the highest level.
  if (levelSeparator.test(normalized)) {
    const level = bounded(
      alternatives(
        seniorityLevels.flatMap((key) => [
          ...seniorityTerms[key],
          ...(additions[key] ?? []),
        ]),
      ),
    );
    const levels = new RegExp(
      `${level}(?:(?:${levelSeparator.source})${level})+`,
      "iu",
    ).exec(normalized);
    if (levels) {
      const before = normalized.slice(0, levels.index);
      const after = normalized.slice(levels.index + levels[0].length);
      return [
        ...new Set(
          levels[0]
            .split(levelSeparator)
            .map((choice) => highest(before + choice + after)),
        ),
      ].filter((choice) => choice !== undefined);
    }
  }
  const level = highest(normalized);
  return level === undefined ? [] : [level];
}

const clearanceTerms = [
  "top secret/sci",
  "top secret",
  "secret",
  "public trust",
  "dv",
  "sc",
];

function buildClearancePatterns(additions: string[]) {
  const level = termPattern([...clearanceTerms, ...additions]);
  const words = "[\\p{L}\\p{M}\\p{N}_/-]";
  const name = additions.length
    ? `(?:security clearance|clearance|${alternatives(additions)})`
    : "(?:security )?clearance";
  // Stop at the first credential so a separate requirement remains visible.
  const qualified = `(?:${words}+ ){0,4}?${name}`;
  const required = `(?:security |secret |top secret |dv |sc )clearance${additions.length ? `|${alternatives(additions)}` : ""}`;
  const current = new RegExp(
    bounded(
      `(?:active|current|existing|valid) ${qualified}|(?:must (?:have|hold)|requires?) (?:an? )?${qualified}|(?:${required}) (?:is )?(?:required|mandatory)`,
    ),
    "giu",
  );
  const eligibilityQualifier = `(?!(?:and|or|but) )${words}`;
  const eligibility = new RegExp(
    bounded(
      `(?:eligib(?:le|ility) for|(?:(?:ability|able|eligib(?:le|ility)|willing) to|must) (?:obtain|acquire|pass|qualify for)) (?:(?:${eligibilityQualifier}+|\\(${words}+\\)) ){0,5}(?:${name}|${alternatives([...clearanceTerms, ...additions])})`,
    ),
    "iu",
  );
  return { current, eligibility, level };
}

const defaultClearancePatterns = buildClearancePatterns([]);

export function clearancePatterns(additions: string[]) {
  return additions.length
    ? buildClearancePatterns(additions)
    : defaultClearancePatterns;
}

export function hasClearance(entry: string, requirement: string): boolean {
  return termPattern([requirement]).test(entry.normalize("NFC"));
}
