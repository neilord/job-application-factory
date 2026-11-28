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
  principal: ["principal", "distinguished"],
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

export function titleSeniority(
  title: string,
  additions: PreferencesConfig["screening"]["seniority_terms"],
): Seniority | undefined {
  const normalized = title.normalize("NFC");
  return seniorityLevels.findLast((level) => {
    const extras = additions[level];
    return (
      seniorityPatterns.get(level)?.test(normalized) ||
      (extras?.length && termPattern(extras).test(normalized))
    );
  });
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
  const qualified = `(?:${words}+ ){0,4}${name}`;
  const required = `(?:security |secret |top secret |dv |sc )clearance${additions.length ? `|${alternatives(additions)}` : ""}`;
  const current = new RegExp(
    bounded(
      `(?:active|current|existing|valid) ${qualified}|(?:must (?:have|hold)|requires?) (?:an? )?${qualified}|(?:${required}) (?:is )?(?:required|mandatory)`,
    ),
    "iu",
  );
  return { current, level };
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
