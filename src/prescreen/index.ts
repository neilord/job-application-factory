import type { Config } from "../config/index.js";
import { seniorityLevels } from "../config/schema.js";
import { hasPhrase, namedCountries } from "../matching.js";
import {
  type Job,
  normalizeIdentity,
  type ScreenFinding,
} from "../store/types.js";

const languageNames = [
  "Arabic",
  "Bengali",
  "Cantonese",
  "Chinese",
  "Czech",
  "Danish",
  "Dutch",
  "English",
  "Finnish",
  "French",
  "German",
  "Greek",
  "Hebrew",
  "Hindi",
  "Indonesian",
  "Italian",
  "Japanese",
  "Korean",
  "Malay",
  "Mandarin",
  "Norwegian",
  "Polish",
  "Portuguese",
  "Romanian",
  "Russian",
  "Spanish",
  "Swedish",
  "Tagalog",
  "Thai",
  "Turkish",
  "Ukrainian",
  "Vietnamese",
];

const proficiency =
  /\b(?:native|mother tongue|near-native|bilingual|fluen\w*|professional|business(?:[- ]level)?|advanced|intermediate|conversational|basic|[ABC][12])\b/iu;
const optional =
  /\b(?:preferred|desirable|optional|nice to have|a plus|bonus|not (?:a requirement|required|necessary|mandatory))\b/iu;
const mandatory =
  /\b(?:must|required|mandatory|essential|minimum|need(?:ed)? to)\b/iu;
const technical =
  /\b(?:programming languages?|coding languages?|language models?)\b/iu;

function languageLevel(value: string): number {
  const level = value.match(proficiency)?.[0].toLowerCase();
  if (level === undefined) return 0;
  if (/native|mother tongue|bilingual|c2/u.test(level)) return 4;
  if (/fluen|professional|business|advanced|c1/u.test(level)) return 3;
  return /intermediate|conversational|b[12]/u.test(level) ? 2 : 1;
}

function languageRequirement(
  clause: string,
  profile: Config["profile"],
  languages: string[],
): boolean {
  if (technical.test(clause)) return false;
  const mentioned = languages.filter((language) => hasPhrase(clause, language));
  if (mentioned.length === 0) return false;
  const level = languageLevel(clause);
  const normalized = normalizeIdentity(clause).replace(/[.!?;:]+$/u, "");
  const prefix = proficiency.exec(normalized);
  const afterLevel =
    prefix?.index === 0
      ? normalized.slice(prefix[0].length).trimStart().replace(/^in /u, "")
      : "";
  if (
    !/\b(?:language|speaking|written|spoken|write|speak|proficiency|command of)\b/iu.test(
      clause,
    ) &&
    !mentioned.some((language) => {
      const name = normalizeIdentity(language);
      return (
        (mandatory.test(clause) &&
          (normalized.endsWith(` ${name}`) ||
            normalized.includes(`${name} is required`) ||
            normalized.includes(`${name} required`))) ||
        (level > 0 && normalized.startsWith(`${name} (`)) ||
        (afterLevel.startsWith(name) &&
          !/^[\p{L}\p{N}]/u.test(afterLevel.slice(name.length)))
      );
    })
  )
    return false;
  const meets = (language: string) =>
    profile.languages.some(
      (entry) =>
        normalizeIdentity(entry.language) === normalizeIdentity(language) &&
        (level === 0 || languageLevel(entry.level) >= level),
    );
  return /\b(?:or|either)\b/iu.test(clause)
    ? !mentioned.some(meets)
    : !mentioned.every(meets);
}

function postingClauses(description: string) {
  let optionalSection = false;
  const clauses: { text: string; optional: boolean }[] = [];
  for (const line of description.split(/\r?\n/u)) {
    const heading = line.trim().replace(/:\s*$/u, "");
    if (
      /^(?:nice to have|preferred(?: qualifications| skills)?|bonus(?: points)?|desirable(?: skills)?)$/iu.test(
        heading,
      )
    ) {
      optionalSection = true;
      continue;
    }
    if (
      /^(?:requirements|(?:minimum|required) qualifications|qualifications|what you bring|must haves?|responsibilities|benefits)$/iu.test(
        heading,
      )
    ) {
      optionalSection = false;
      continue;
    }
    for (const clause of line.split(
      /(?<!\b[UA]\.[SK]\.)(?<=[.!?;])\s+(?=[\p{Lu}\d])/u,
    )) {
      const value = clause.trim().replace(/^[-*•]\s+/u, "");
      if (value)
        clauses.push({
          text: value,
          optional:
            optional.test(value) || (optionalSection && !mandatory.test(value)),
        });
    }
  }
  return clauses;
}

function explicitSeniority(
  title: string,
): (typeof seniorityLevels)[number] | undefined {
  const level = title
    .match(
      /^(?:\W*)(intern(?:ship)?|jr\.?|junior|mid(?:[- ]level)?|sr\.?|senior|staff|principal|lead|director|executive)(?=\W|$)/iu,
    )?.[1]
    ?.toLowerCase();
  if (level?.startsWith("jr")) return "junior";
  if (level?.startsWith("sr")) return "senior";
  if (level?.startsWith("mid")) return "mid";
  if (level?.startsWith("intern")) return "intern";
  const exact = seniorityLevels.find((entry) => entry === level);
  if (exact) return exact;
  if (
    /\b(?:engineering|product|people|sales|marketing) manager\b/iu.test(title)
  )
    return "manager";
  return undefined;
}

function yearsRequired(clause: string): number {
  if (/\bor (?:an? )?(?:equivalent|comparable)\b/iu.test(clause)) return 0;
  const matchYears = (value: string) =>
    Array.from(
      value.matchAll(
        /\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*\d{1,2})?\s*(?:\+\s*)?years?(?:['’])?\s+(?:of\s+)?(?:[\p{L}-]+\s+){0,3}experience\b/giu,
      ),
      (match) => Number(match[1]),
    );
  const alternatives = clause.split(/\bor\b/iu).map(matchYears);
  return alternatives.every((years) => years.length > 0)
    ? Math.min(...alternatives.map((years) => Math.max(...years)))
    : Math.max(0, ...matchYears(clause));
}

const forbidSponsorship =
  /\b(?:without (?:(?:employment|employer|visa) )?sponsorship|(?:unable to|cannot|can't|do not|does not|will not|won't) (?:offer|provide|support|sponsor) (?:\w+ ){0,4}(?:sponsorship|visas?)|(?:visa )?sponsorship (?:is |will )?not (?:be )?(?:available|provided|offered|supported)|(?:unable to|cannot|can’t|can't|do not|does not|will not|won’t|won't) sponsor|no (?:visa )?sponsorship)\b/iu;
const authorization =
  /\b(?:must (?:be |have )(?:legally )?(?:authori[sz](?:ed|ation)|(?:the )?right to work)|(?:work autho(?:ri[sz]ation|risation)|right to work) (?:is )?required)\b/iu;
const currentClearance =
  /\b(?:(?:active|current|existing|valid) (?:[\w/-]+ ){0,4}(?:security )?clearance|(?:must (?:have|hold)|requires?) (?:an? )?(?:[\w/-]+ ){0,4}(?:security )?clearance|(?:security |secret |top secret |dv |sc )clearance (?:is )?(?:required|mandatory))\b/iu;
const obtainClearance =
  /\b(?:(?:ability|able|eligible|willing) to|must) (?:obtain|acquire|pass|qualify for)\b/iu;
const clearanceLevel = /\b(top secret(?:\/sci)?|secret|public trust|dv|sc)\b/iu;
const residency =
  /\b(?:must (?:currently )?(?:reside|live|be (?:currently )?(?:based|located)) in|(?:current )?residency (?:in .+ )?(?:is )?required|only (?:consider|accept) (?:applicants|candidates) (?:currently )?(?:based|located|residing) in)\b/iu;
const aiPolicy =
  /\b(?:do not|must not|may not|no) (?:use |using )?(?:generative )?(?:ai|chatgpt|artificial intelligence)(?: (?:tools|assistance|generated (?:answers|responses|content)))?\b|\b(?:use of )?(?:generative )?(?:ai|chatgpt|artificial intelligence)(?:[- ](?:generated (?:answers|responses|content)|tools|assistance))?(?: (?:in|during|for) (?:the |your )?(?:application|recruitment|hiring|interview|assessment|submission)(?: process)?)? (?:is |are )?(?:prohibited|forbidden|not (?:permitted|allowed|accepted))\b/iu;

export function screenJob(
  job: Job,
  description: string,
  { profile, preferences }: Pick<Config, "profile" | "preferences">,
): ScreenFinding[] {
  const findings = new Map<string, ScreenFinding>();
  const block = (gate: string, evidence: string) => {
    if (!findings.has(gate)) {
      findings.set(gate, {
        gate,
        result: "fail",
        evidence: evidence.slice(0, 500),
      });
    }
  };
  if (job.closed_at) {
    block("closed", `Posting removed from its feed at ${job.closed_at}.`);
  }
  if (!description.trim())
    block("description", "No description snapshot is available.");
  for (const [field, value] of [
    ["titles", job.title],
    ["companies", job.company_norm],
    ["specialties", `${job.title}\n${description}`],
  ] as const) {
    const term = preferences.exclusions[field].find((candidate) =>
      field === "companies"
        ? normalizeIdentity(candidate) === value
        : hasPhrase(value, candidate),
    );
    if (term) block(field, `Matches configured exclusion "${term}".`);
  }
  if (
    job.work_mode &&
    preferences.work_modes.length &&
    !preferences.work_modes.some((mode) => mode === job.work_mode)
  ) {
    block("work_mode", `Posting lists ${job.work_mode}.`);
  }
  const level = explicitSeniority(job.title);
  const { min, max } = preferences.seniority;
  const levelIndex = level === undefined ? -1 : seniorityLevels.indexOf(level);
  if (
    levelIndex >= 0 &&
    ((min && levelIndex < seniorityLevels.indexOf(min)) ||
      (max && levelIndex > seniorityLevels.indexOf(max)))
  ) {
    block("seniority", `Title indicates ${level} seniority: ${job.title}`);
  }

  const languages = [
    ...new Map(
      [
        ...languageNames,
        ...profile.languages.map(({ language }) => language),
      ].map((language) => [normalizeIdentity(language), language]),
    ).values(),
  ];
  for (const { text: clause, optional } of postingClauses(description)) {
    if (
      aiPolicy.test(clause) &&
      /\b(?:applicants?|applications?|apply|hiring|recruitment|interviews?|assessments?|submissions?|answers?|résumés?|resumes?|cover letters?|candidates?|responses?)\b/iu.test(
        clause,
      )
    ) {
      block("ai_policy", clause);
    }
    if (optional) continue;
    if (languageRequirement(clause, profile, languages))
      block("language", clause);
    const maxYears = preferences.max_years_required;
    if (maxYears !== null && yearsRequired(clause) > maxYears)
      block("years", clause);
    if (forbidSponsorship.test(clause) || authorization.test(clause)) {
      const explicit = namedCountries(clause);
      const location = job.location ?? "";
      const countries = explicit.length
        ? explicit
        : /^[A-Z]{2}$/u.test(location)
          ? [location]
          : namedCountries(location);
      const noSponsorship = forbidSponsorship.test(clause);
      if (
        countries.length &&
        countries.every((country) => {
          const status = profile.work_authorization[country];
          return status
            ? !status.authorized ||
                (noSponsorship && status.requires_sponsorship)
            : false;
        })
      )
        block(noSponsorship ? "sponsorship" : "authorization", clause);
    }
    if (residency.test(clause)) {
      const countries = namedCountries(clause);
      if (
        countries.length &&
        !/\bor\b/iu.test(clause) &&
        !countries.includes(profile.location.country)
      )
        block("residency", clause);
    }
    if (currentClearance.test(clause) && !obtainClearance.test(clause)) {
      const requirement = clearanceLevel.exec(clause)?.[0];
      if (
        !profile.security_clearances.some(
          (clearance) => !requirement || hasPhrase(clearance, requirement),
        )
      ) {
        block("clearance", clause);
      }
    }
  }

  return findings.size
    ? [...findings.values()]
    : [
        {
          gate: "eligibility",
          result: "pass",
          evidence: "No configured gate blocked this posting.",
        },
      ];
}
