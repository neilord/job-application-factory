import type { Config } from "../config/index.js";
import { seniorityLevels } from "../config/schema.js";
import {
  hasPhrase,
  leadingCountry,
  locationCountries,
  matchesGeography,
  roleFamily,
  unrestrictedRemote,
} from "../matching.js";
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
  const pieces = clause.split(/\s*(?:,|\band\b|\bor\b)\s*/iu);
  const meets = (language: string) => {
    const ownPiece = pieces.find((piece) => hasPhrase(piece, language));
    const requiredLevel = (ownPiece && languageLevel(ownPiece)) || level;
    return profile.languages.some(
      (entry) =>
        normalizeIdentity(entry.language) === normalizeIdentity(language) &&
        languageLevel(entry.level) >= requiredLevel,
    );
  };
  return /\b(?:or|either)\b/iu.test(clause)
    ? !mentioned.some(meets)
    : !mentioned.every(meets);
}

const applicationHeading =
  /^(?:how to apply|apply|applying|(?:the )?application(?: (?:instructions|process|guidelines|requirements|policy))?|(?:candidate|applicant) (?:instructions|guidelines)|(?:hiring|recruitment|interview|selection) process|(?:technical |take-home )?assessments?)$/iu;
const optionalHeading =
  /^(?:nice to haves?|preferred(?: qualifications| skills)?|bonus(?: points)?|desirable(?: skills)?)$/iu;
const standardHeading =
  /^(?:requirements|(?:minimum|required) qualifications|qualifications|what you bring|what you(?:'|’)ll (?:do|bring)|must haves?|(?:key |job )?responsibilities|(?:about (?:the role|us|you)|benefits|perks|equal opportunity|job description))$/iu;
const organizationSubject =
  /^(?:(?:(?:join|meet|work with) )?(?:our|the) (?:[\p{L}-]+ ){0,3}(?:team|company|organization|business|client|founders?)\b|we (?:have|bring|boast|offer)\b)/iu;
const newQualification =
  /^(?:an? |the )?(?:(?:ability|eligibility) to obtain|(?:must|you (?:must|need|have|bring|possess)|we require)\b)/iu;

function postingClauses(description: string) {
  let section = "";
  const clauses: {
    text: string;
    optional: boolean;
    applicationSection: boolean;
  }[] = [];
  for (const line of description.split(/\r?\n/u)) {
    const value = line.trim().replace(/^(?:[-*•]\s+|#+\s+)/u, "");
    const colon = value.indexOf(":");
    const heading = (colon < 0 ? value : value.slice(0, colon)).trim();
    const recognized =
      applicationHeading.test(heading) ||
      optionalHeading.test(heading) ||
      standardHeading.test(heading);
    if (
      recognized ||
      (colon === value.length - 1 &&
        /^[\p{L}][\p{L} &/-]{1,60}$/u.test(heading))
    ) {
      section = heading;
      if (colon < 0 || colon === value.length - 1) continue;
    }
    const content = recognized && colon >= 0 ? value.slice(colon + 1) : value;
    for (const sentence of content.split(
      /(?<!\b[UA]\.[SK]\.)(?<=[.!?])\s+(?=[\p{Lu}\d])|;\s*/u,
    )) {
      const parts = sentence.split(/(,?\s+\b(?:and|but)\s+|,\s+)/iu);
      let clause = parts[0] ?? "";
      const push = () => {
        const text = clause.trim();
        if (text)
          clauses.push({
            text,
            optional:
              optional.test(text) ||
              (optionalHeading.test(section) && !mandatory.test(text)),
            applicationSection: applicationHeading.test(section),
          });
      };
      for (let i = 1; i < parts.length; i += 2) {
        const separator = parts[i] ?? "";
        const part = parts[i + 1] ?? "";
        // Keep lists together but isolate clauses with their own qualification.
        if (
          newQualification.test(part) ||
          organizationSubject.test(part) ||
          ((mandatory.test(clause) || proficiency.test(clause)) &&
            optional.test(part)) ||
          (optional.test(clause) && mandatory.test(part))
        ) {
          push();
          clause = part;
        } else {
          clause += separator + part;
        }
      }
      push();
    }
  }
  return clauses;
}

const seniorityTokens: Record<(typeof seniorityLevels)[number], RegExp> = {
  intern: /\bintern(?:ship)?\b/iu,
  junior: /\b(?:junior|jr)\b/iu,
  mid: /\bmid(?:[- ]level)?\b/iu,
  senior: /\b(?:senior|sr)\b/iu,
  staff: /\bstaff\b/iu,
  principal: /\bprincipal\b/iu,
  lead: /\blead\b/iu,
  manager: /\bmanager\b/iu,
  director: /\b(?:director|head\s+of)\b/iu,
  executive:
    /\b(?:executive|chief|(?:[es]vp|vp)|(?:vice[- ]president)|c[efimost]o|cto)\b/iu,
};

function yearsRequired(clause: string): number {
  if (
    organizationSubject.test(clause) &&
    !/\b(?:requires?|expects?|(?:looking|searching) for|seeks?)\b/iu.test(
      clause,
    )
  )
    return 0;
  const yearsPattern =
    /\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*\d{1,2})?\s*(?:\+\s*)?years?(?:['’])?\s+(?:of\s+)?(?:[\p{L}-]+\s+){0,3}experience\b/giu;
  const equivalent =
    /\b(?:equivalent|comparable|degree|diploma|certification|bachelor(?:['’]s)?|master(?:['’]s)?|ph\.?d\.?)\b/iu;
  const alternatives = clause.split(/\bor\b/iu).map((part) => {
    const years = Array.from(part.matchAll(yearsPattern), (match) =>
      Number(match[1]),
    );
    if (years.length) return Math.max(...years);
    return equivalent.test(part) ? 0 : null;
  });
  const minima = alternatives.filter((years) => years !== null);
  return minima.length ? Math.min(...minima) : 0;
}

const forbidSponsorship =
  /\b(?:without (?:(?:employment|employer|visa) )?sponsorship|(?:unable to|cannot|can['’]t|do not|does not|will not|won['’]t) (?:offer|provide|support) (?:[\w-]+ ){0,4}(?:sponsorship|visas?)|(?:visa )?sponsorship (?:is |will )?not (?:be )?(?:available|provided|offered|supported)|(?:unable to|cannot|can['’]t|do not|does not|will not|won['’]t) sponsor|no (?:visa )?sponsorship(?=\s*(?:[.!?,;]|$)|\s+(?:in|for|available|offered|provided|will be (?:offered|provided)|is (?:available|offered|provided))\b))\b/iu;
const sponsorshipPaperwork =
  /\b(?:sponsorship|visa) (?:documents?|paperwork|forms?|fees?|letters?)\b/iu;
const authorization =
  /\b(?:must (?:be |have )(?:legally )?(?:authori[sz](?:ed|ation)|(?:the )?right to work)|(?:work autho(?:ri[sz]ation|risation)|right to work) (?:is )?required)\b/iu;
const currentClearance =
  /\b(?:(?:active|current|existing|valid) (?:[\w/-]+ ){0,4}(?:security )?clearance|(?:must (?:have|hold)|requires?) (?:an? )?(?:[\w/-]+ ){0,4}(?:security )?clearance|(?:security |secret |top secret |dv |sc )clearance (?:is )?(?:required|mandatory))\b/iu;
const obtainClearance =
  /\b(?:(?:ability|able|eligible|willing) to|must) (?:obtain|acquire|pass|qualify for)\b/iu;
const clearanceLevel = /\b(top secret(?:\/sci)?|secret|public trust|dv|sc)\b/iu;
const residency =
  /\b(?:must (?:currently )?(?:reside|live|be (?:currently )?(?:based|located)) in|only (?:consider|accept) (?:applicants|candidates) (?:currently )?(?:based|located|residing) in|(?:current )?residency in)\s*/iu;
const requiredRelocation =
  /\b(?:must (?:be willing to )?relocate to|(?:be willing to )?relocate to)\s*/iu;
const relocation =
  /\b(?:or (?:be willing|agree|be able|plan) to relocate|(?:by|before) (?:the |your )?(?:start(?: date)?|first day|starting(?: work)?))\b/iu;
const aiPolicy =
  /\b(?:do not|must not|may not|no) (?:use |using )?(?:generative )?(?:ai|chatgpt|artificial intelligence)(?: (?:tools|assistance|generated (?:answers|responses|content)))?\b|\bwithout (?:any )?ai(?:[- ]generated)? (?:assistance|help|tools)\b|\b(?:use of )?(?:generative )?(?:ai|chatgpt|artificial intelligence)(?:[- ](?:generated (?:answers|responses|content)|tools|assistance))?(?: (?:in|during|for) (?:the |your )?(?:application|recruitment|hiring|interview|assessment|submission)(?: process)?)? (?:is |are )?(?:prohibited|forbidden|not (?:permitted|allowed|accepted))\b/iu;
const candidateScope =
  /\b(?:(?:applicants?|candidates?) (?:must|should|may|are|do not|cannot|can['’]t)|when (?:applying|you apply)|(?:in|during|for|on|with) (?:an? |the |your |this |our )?(?:job applications?|applications?|(?:application|hiring|recruitment|selection) process|(?:job |technical )?interviews?|(?:take-home |technical )?assessments?|résumés?|resumes?|cover letters?)|(?:your|the) (?:job application|cover letter|résumé|resume|interview answers?)|(?:job )?applications? (?:must|should) be (?:completed|written|submitted)|(?:complete|write|prepare|submit|draft|generate) (?:an? |the |your |this )?(?:job application|application(?: (?:responses?|answers?))?|your (?:responses?|answers?)))\b/iu;
const applicantAnswers =
  /\b(?:do not|must not) use ai\b[^.!?;]*\byour (?:responses?|answers?)\b/iu;
const workplaceScope =
  /\b(?:for|to|when|while|in) (?:[\w-]+ ){0,3}(?:customers?|clients?|production|workplace|customer support|day-to-day work)\b/iu;

function allowedCountries(value: string): string[] {
  const countries = [];
  let rest = value;
  while (true) {
    const next = leadingCountry(rest);
    if (!next) break;
    countries.push(next.code);
    const separator = /^\s*(?:,\s*(?:(?:or|and)\b)?|(?:or|and)\b|\/)\s*/iu.exec(
      next.rest,
    );
    if (!separator) break;
    rest = next.rest.slice(separator[0].length);
  }
  return countries;
}

function authorizationCountries(
  clause: string,
  restriction: RegExpExecArray,
): string[] {
  const before = clause.slice(0, restriction.index).trim();
  const preposition = /^in\s+/iu.exec(before);
  if (preposition) {
    const countries = allowedCountries(before.slice(preposition[0].length));
    if (countries.length) return countries;
  }
  const prefix = leadingCountry(before);
  if (prefix && !prefix.rest.trim()) return [prefix.code];

  const after = clause.slice(restriction.index + restriction[0].length);
  const qualifier =
    /^\s*(?:(?:to work|visas?|for (?:this|the) (?:job|role|position)|(?:is |will be )?(?:available|offered|provided))\s+)*(?:in|within|for)\s+/iu.exec(
      after,
    );
  return qualifier ? allowedCountries(after.slice(qualifier[0].length)) : [];
}

function hasApplicationAiPolicy(
  clause: string,
  applicationSection: boolean,
): boolean {
  const rule = aiPolicy.exec(clause);
  if (
    !rule ||
    /\b(?:we|our team|interviewers?|recruiters?)\s*$/iu.test(
      clause.slice(0, rule.index),
    )
  )
    return false;
  return (
    candidateScope.test(clause) ||
    (applicantAnswers.test(clause) && !workplaceScope.test(clause)) ||
    (applicationSection && !workplaceScope.test(clause))
  );
}

export function screenJob(
  job: Job,
  description: string,
  { profile, preferences }: Pick<Config, "profile" | "preferences">,
): ScreenFinding[] {
  const findings = new Map<string, ScreenFinding>();
  const add = (gate: string, evidence: string, result: "fail" | "flag") => {
    const existing = findings.get(gate);
    if (!existing || (existing.result === "flag" && result === "fail")) {
      findings.set(gate, { gate, result, evidence: evidence.slice(0, 500) });
    }
  };
  const block = (gate: string, evidence: string) => add(gate, evidence, "fail");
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
  const level = seniorityLevels.findLast((candidate) =>
    seniorityTokens[candidate].test(job.title),
  );
  const { min, max } = preferences.seniority;
  const levelIndex = level === undefined ? -1 : seniorityLevels.indexOf(level);
  if (
    levelIndex >= 0 &&
    ((min && levelIndex < seniorityLevels.indexOf(min)) ||
      (max && levelIndex > seniorityLevels.indexOf(max)))
  ) {
    block("seniority", `Title indicates ${level} seniority: ${job.title}`);
  }

  if (
    !preferences.allow_unmatched_roles &&
    !roleFamily(job.title, preferences.role_families)
  ) {
    block("FIT/no_role_family", "The title matches no configured role family.");
  }

  const location = job.location ?? "";
  const countriesAtLocation = locationCountries(location);
  const remoteAnywhere = unrestrictedRemote(location, job.work_mode);
  const authorizationFor = (country: string) =>
    profile.work_authorization[country] ??
    (country === "GB" ? profile.work_authorization.UK : undefined);
  if (!remoteAnywhere && countriesAtLocation.length) {
    const statuses = countriesAtLocation.map(authorizationFor);
    if (!statuses.some((status) => status?.authorized)) {
      const evidence = `No work authorization on file for the posting location: ${location}.`;
      const hasAuthorizationDetails =
        Object.keys(profile.work_authorization).length > 0;
      const canDetermineSponsorship =
        hasAuthorizationDetails &&
        statuses.every((status) => status?.requires_sponsorship !== false);
      add("authorization", evidence, canDetermineSponsorship ? "fail" : "flag");
    }
  }
  if (
    preferences.geography_mode === "require" &&
    preferences.geographies.length &&
    !remoteAnywhere &&
    !preferences.geographies.some((place) => matchesGeography(location, place))
  ) {
    block(
      "geography",
      `Posting location does not match a required geography: ${location || "unspecified"}.`,
    );
  }

  const languages = [
    ...new Map(
      [
        ...languageNames,
        ...profile.languages.map(({ language }) => language),
      ].map((language) => [normalizeIdentity(language), language]),
    ).values(),
  ];
  for (const { text: clause, optional, applicationSection } of postingClauses(
    description,
  )) {
    if (hasApplicationAiPolicy(clause, applicationSection))
      block("ai_policy", clause);
    if (optional) continue;
    if (languageRequirement(clause, profile, languages))
      block("language", clause);
    const maxYears = preferences.max_years_required;
    if (maxYears !== null && yearsRequired(clause) > maxYears)
      block("years", clause);

    const sponsorshipRule = forbidSponsorship.exec(clause);
    const sponsorship =
      !sponsorshipPaperwork.test(clause) &&
      (!sponsorshipRule?.[0].toLowerCase().startsWith("without ") ||
        mandatory.test(clause))
        ? sponsorshipRule
        : null;
    const authorizationRule = authorization.exec(clause);
    const restriction = sponsorship ?? authorizationRule;
    if (restriction) {
      const explicit = authorizationRule
        ? authorizationCountries(clause, authorizationRule)
        : [];
      if (!explicit.length)
        explicit.push(...authorizationCountries(clause, restriction));
      const countries = explicit.length ? explicit : countriesAtLocation;
      const gate = sponsorship ? "sponsorship" : "authorization";
      const statuses = countries.map(authorizationFor);
      const eligible = statuses.some(
        (status) =>
          status?.authorized && (!sponsorship || !status.requires_sponsorship),
      );
      if (!eligible) {
        if (!countries.length || statuses.some((status) => !status)) {
          add(
            gate,
            `Jurisdiction or work authorization requires review. ${clause}`,
            "flag",
          );
        } else {
          block(gate, clause);
        }
      }
    }

    const moving = mandatory.test(clause)
      ? requiredRelocation.exec(clause)
      : null;
    const residence = residency.exec(clause) ?? moving;
    if (
      residence &&
      (!/\bresidency in\b/iu.test(residence[0]) || mandatory.test(clause))
    ) {
      const countries = allowedCountries(
        clause.slice(residence.index + residence[0].length),
      );
      const permitsRelocation =
        !/\bcurrently\b|\bcurrent residency\b/iu.test(clause) &&
        (moving !== null || relocation.test(clause));
      if (
        countries.length &&
        !countries.includes(profile.location.country) &&
        !(permitsRelocation && profile.availability.willing_to_relocate)
      ) {
        block("residency", clause);
      }
    }

    const clearance = currentClearance.exec(clause);
    if (clearance) {
      const obtain = obtainClearance.exec(clause);
      const obtainableAlternative =
        obtain &&
        (obtain.index < clearance.index + clearance[0].length ||
          /\bor\b/iu.test(clause.slice(clearance.index, obtain.index)));
      const requirement = clearanceLevel.exec(clearance[0])?.[0];
      if (
        !obtainableAlternative &&
        !profile.security_clearances.some(
          (entry) => !requirement || hasPhrase(entry, requirement),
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
