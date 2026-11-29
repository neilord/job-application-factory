import type { Config } from "../config/index.js";
import { seniorityLevels } from "../config/schema.js";
import {
  effectiveWorkMode,
  hasPhrase,
  leadingCountry,
  locationCountries,
  placeCountries,
  postingGeography,
  roleFamily,
  titleQualifiers,
} from "../matching.js";
import {
  type Job,
  normalizeIdentity,
  type ScreenFinding,
} from "../store/types.js";
import {
  clearancePatterns,
  hasClearance,
  titleSeniorities,
} from "./vocabulary.js";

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
  /\b(?:preferred|desirable|optional|nice[- ]to[- ]have|a plus|bonus|not (?:a requirement|required|necessary|mandatory))\b/iu;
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

const learningWords = [
  "class",
  "classes",
  "lesson",
  "lessons",
  "course",
  "courses",
  "tutoring",
  "tuition",
];

const clausePieces = (clause: string) =>
  clause.split(/\s*(?:,|\band\b|\bor\b)\s*/iu);

// "Free Greek classes" offers the language; it does not require it. A stated
// level ("Fluent Greek to teach Greek classes") still makes it a requirement.
function offersLearning(clause: string, language: string): boolean {
  const piece =
    clausePieces(clause).find((part) => hasPhrase(part, language)) ?? clause;
  return (
    !mandatory.test(piece) &&
    !proficiency.test(piece) &&
    (["learn", "learning", "learn to speak"].some((verb) =>
      hasPhrase(piece, `${verb} ${language}`),
    ) ||
      learningWords.some(
        (word) =>
          hasPhrase(piece, `${language} ${word}`) ||
          hasPhrase(piece, `${language} language ${word}`) ||
          hasPhrase(piece, `${word} in ${language}`),
      ))
  );
}

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^$\x7b\x7d()|[\]\\]/gu, "\\$&");

// Softer optional wording than `optional`. It can qualify a language, a
// clearance, or the years wording recognized with the fit review on.
const softOptional =
  /\b(?:ideally|preferably|advantage(?:ous)?|beneficial|an asset|would be (?:great|nice|good|ideal)|is a bonus)\b/iu;

// An exemption applies only to its own clause. An independent requirement
// in any other clause still counts.
function splitClauses(text: string): string[] {
  const boundaries =
    /(\(\s*(?:[ABC][12]\+?|DV|SC|TS\/SCI)\s*\))|[;()]|\s+[-–—]\s+|(?<!\b[UA]\.[SK]\.)(?<=[.!?])\s+/giu;
  const clauses = [];
  let start = 0;
  for (const boundary of text.matchAll(boundaries)) {
    // Keep inline proficiency and clearance abbreviations with their nouns.
    if (boundary[1]) continue;
    clauses.push(text.slice(start, boundary.index));
    start = boundary.index + boundary[0].length;
  }
  clauses.push(text.slice(start));
  return clauses;
}

// Wording that offers a language rather than requiring it ("we support you to
// reach German B2").
const languageOffer =
  /\b(?:reach|achieve|attain|improve|work towards?|learn(?:ing)?|courses?|classes|lessons|support (?:you|your))\b/iu;

// A CEFR level written next to a language name, as in "German (C1+)",
// "German C2" or "C1 German", states a required level on its own unless the
// clause offers the language or speaks about the company.
function cefrNextTo(normalized: string, name: string): boolean {
  if (/^(?:we|our)\b/u.test(normalized) || languageOffer.test(normalized))
    return false;
  const language = escapeRegex(name);
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${language}\\s*\\(?\\s*[abc][12]\\+?(?![\\p{L}\\p{N}])|[abc][12]\\+?\\)?\\s+${language}(?![\\p{L}\\p{N}]))`,
    "u",
  ).test(normalized);
}

// "Fluent in <language>" or "fluency in <language>" is a requirement when the
// candidate is its subject: the clause opens with it ("Fluency in German"),
// addresses the candidate ("You are fluent in German"), or uses requirement
// wording. "The team is fluent in German" or "clients who are fluent in
// German" describes other people.
function fluentIn(normalized: string, name: string): boolean {
  const match = new RegExp(
    `\\bfluen(?:t|cy) in (?:both |the )?${escapeRegex(name)}(?![\\p{L}\\p{N}])`,
    "u",
  ).exec(normalized);
  if (!match) return false;
  const before = normalized.slice(0, match.index).trim();
  return (
    /^(?:(?:full|professional|business|native|complete|strong|excellent|proven|high|very|highly|truly) ){0,2}$/u.test(
      before,
    ) ||
    /^(?:you(?:'re|’re| are| have| should be| must be| will be)|candidates? (?:must|should|will) be|applicants? (?:must|should|will) be|(?:must|should|need to) be|being)\b/u.test(
      before,
    ) ||
    (mandatory.test(normalized) && !/\b(?:who|that) (?:is|are)\b/u.test(before))
  );
}

function languageRequirement(
  clause: string,
  profile: Config["profile"],
  languages: string[],
  extended: boolean,
): boolean {
  if (technical.test(clause)) return false;
  const candidates = languages.filter((language) =>
    hasPhrase(clause, language),
  );
  if (candidates.length === 0) return false;
  const pieces = clausePieces(clause);
  const optionalLead = /^(?:ideally|preferably)\s*,/iu.test(clause);
  const requiredPieces = pieces.filter(
    (piece) =>
      mandatory.test(piece) || (!optionalLead && !softOptional.test(piece)),
  );
  const mentioned = candidates.filter(
    (language) =>
      requiredPieces.some((piece) => hasPhrase(piece, language)) &&
      !offersLearning(clause, language),
  );
  if (mentioned.length === 0) return false;
  const level = languageLevel(requiredPieces.join(" "));
  const normalized = normalizeIdentity(clause).replace(/[.!?;:]+$/u, "");
  const prefix = proficiency.exec(normalized);
  const afterLevel =
    prefix?.index === 0
      ? normalized.slice(prefix[0].length).trimStart().replace(/^in /u, "")
      : "";
  if (
    !/\b(?:languages?|speaking|written|spoken|write|speak|proficiency|command of)\b/iu.test(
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
        (extended &&
          (cefrNextTo(normalized, name) || fluentIn(normalized, name))) ||
        (afterLevel.startsWith(name) &&
          !/^[\p{L}\p{N}]/u.test(afterLevel.slice(name.length)))
      );
    })
  )
    return false;
  const meets = (language: string) => {
    const ownPiece = requiredPieces.find((piece) => hasPhrase(piece, language));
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
  /^(?:requirements|(?:minimum|required) qualifications|qualifications|what you bring|what you(?:'|’)ll (?:do|bring)|must haves?|(?:key |job )?responsibilities|(?:about (?:the role|us|you)|equal opportunity|job description)|your profile|who you are|what we(?:'|’)re looking for|what we are looking for|what you(?:'|’)ll need|what you need)$/iu;
// Benefit headings, including free-form ones such as "The perks of being a
// payabl.er". The tail is capped so a sentence is not mistaken for a heading.
const benefitHeading =
  /^(?:(?:the |our |your )?(?:(?:employee |additional )?(?:perks|benefits)(?: (?:&|and) (?:perks|benefits))?)(?: (?:of (?:being|joining|working)\b[^!?;]{0,40}|include|we offer|for you|package))?|(?:compensation|salary|pay|rewards?|total rewards) (?:&|and) (?:benefits|perks)|what we offer(?: you)?|what you(?:'|’)ll get|what(?:'|’)?s in it for you|why (?:join|work (?:with|for|at))\b[^!?;]{0,40}|was wir (?:dir|ihnen|euch) bieten|(?:deine |ihre |unsere )?vorteile|(?:lo )?qu[eé] ofrecemos|beneficios|o que oferecemos|benef[ií]cios|ce que nous (?:offrons|proposons)|(?:nos )?avantages)$/iu;

function isBenefitHeading(heading: string): boolean {
  return benefitHeading.test(heading.replace(/[?!.]+$/u, ""));
}
const organizationSubject =
  /^(?:(?:(?:join|meet|work with) )?(?:our|the) (?:[\p{L}-]+ ){0,3}(?:team|company|organization|business|client|founders?)\b|we (?:have|bring|boast|offer)\b)/iu;
const colleagueExperience =
  /^\s*(?:(?:(?:you(?:['’]ll| will) )?(?:join|work (?:with|alongside)) (?:our |the |an? )?|(?:our|the) )(?:(?:experienced|senior|expert|technical|engineering|leadership|dedicated|global) ){0,3}(?:team|company|organization|business|engineers|developers|colleagues|mentors)(?: (?:includes?|has) (?!.*\b(?:candidates?|applicants?|you|requir\w*|hir\w*)\b)[\p{L}-]+(?: [\p{L}-]+){0,6} with| (?:with|(?:who |that )?(?:has|have|brings?|combines?)))|we (?:have|bring|boast))\s+(?:(?:a combined|over|more than)\s+)?$/iu;
const combinedEngineerExperience =
  /^\s*(?:(?:our|the) )?(?:engineers|developers|colleagues|mentors) with\s*$/iu;
const exclusiveHiringLevel =
  /\b(?:hir(?:e|ing)|recruit(?:ing)?|fill(?:ing)?|(?:role|position|opening) (?:is|will be))\b.*?\b(?:(?:only at) ([\p{L}\p{M}\s-]+?) level|at ([\p{L}\p{M}\s-]+?) level only)\b/iu;
const specificOpeningTitle =
  /^this (?:particular|specific) (?:opening|position|role|vacancy) is for (?:an? )?([\p{L}\p{M}-]+(?: [\p{L}\p{M}-]+){0,4})[.!]?$/iu;
const newQualification =
  /^(?:an? |the )?(?:ability to obtain|eligibility (?:to obtain|for)|(?:must|you (?:must|need|have|bring|possess)|we require)\b)/iu;

// A list item: a bullet glyph or a number ("1." / "2)") followed by a space.
const listItem = /^\s*(?:[-*•◦▪]|\d{1,2}[.)])\s+/u;
// A list item that opens with a requirement heading phrase, such as
// "- What you need to succeed" or "2. Requirements (must-have)", reads as a
// heading and ends a benefit section even though it is not an exact match.
const requirementHeadingStart = new RegExp(
  `${standardHeading.source.replace(/\$$/u, "")}(?![\\p{L}])`,
  "iu",
);

function postingClauses(description: string) {
  let section = "";
  const clauses: {
    text: string;
    optional: boolean;
    applicationSection: boolean;
    benefitItem: boolean;
  }[] = [];
  for (const line of description.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const value = line
      .trim()
      .replace(/^(?:[-*•◦▪]\s+|\d{1,2}[.)]\s+|#+\s+)/u, "");
    const colon = value.indexOf(":");
    const heading = (colon < 0 ? value : value.slice(0, colon)).trim();
    const recognized =
      applicationHeading.test(heading) ||
      optionalHeading.test(heading) ||
      standardHeading.test(heading) ||
      isBenefitHeading(heading);
    // A benefit heading only covers the list items directly under it. Any
    // other line, including a list item that reads as a heading, ends the
    // section, so a requirement after the perks is screened normally.
    const benefitItem =
      isBenefitHeading(section) &&
      listItem.test(line) &&
      !recognized &&
      !requirementHeadingStart.test(heading) &&
      !value.endsWith(":");
    if (isBenefitHeading(section) && !benefitItem) section = "";
    if (
      recognized ||
      (colon === value.length - 1 &&
        /^[\p{L}][\p{L} &/-]{1,60}$/u.test(heading))
    ) {
      section = heading;
      if (colon < 0 || colon === value.length - 1) continue;
    }
    const content = recognized && colon >= 0 ? value.slice(colon + 1) : value;
    for (const sentence of splitClauses(content)) {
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
            // Perks such as "Free Greek classes" mention a language without
            // requiring it; only the language gate is relaxed for them.
            benefitItem: benefitItem && !mandatory.test(text),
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

function yearsRequired(clause: string, extended: boolean): number {
  const yearsPattern =
    /\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*\d{1,2})?\s*(?:\+\s*)?years?(?:['’])?\s+(?:of\s+)?(?:[\p{L}-]+\s+){0,3}experience\b/giu;
  const bareYearsPattern =
    /(?:\b(minimum|at least)\s+(?:of\s+)?)?\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*\d{1,2})?\s*(\+\s*)?years?\s+(?:of\s+)?(?:in|as|on|across|building|developing|designing|leading|working|managing|hands-on)\b/giu;
  const explicitYearsPattern =
    /\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*\d{1,2})?\s*\+?\s*years?\s+(?:(?:is|are) )?(?:required|mandatory)\b/giu;
  const hiringYearsPattern =
    /\b(?:hir(?:e|es|ing)|interview(?:s|ing)|recruit(?:s|ing)) (?:[\p{L}-]+ ){0,4}(?:engineers|developers|candidates|applicants) with (\d{1,2})\s*\+\s*years?\b/giu;
  const requiredForRole =
    /^\s+(?:(?:is|are) )?(?:required|mandatory) for (?:this|the) (?:role|position|job|opening|vacancy)\b/iu;
  const equivalent =
    /\b(?:equivalent|comparable|degree|diploma|certification|bachelor(?:['’]s)?|master(?:['’]s)?|ph\.?d\.?)\b/iu;
  // Without the word "experience" ("8+ years in solutions architecture", "a
  // minimum of 8 years in software"), a number of years counts only with the
  // fit review on, with a "+", a minimum cue or requirement wording, and only
  // when the candidate is its subject: it opens the clause or follows
  // candidate or requirement wording. "A leader with 12+ years in product",
  // "engineers who have 10+ years" and company copy ("with 20+ years in the
  // market, we ...") describe someone else, and soft optional wording
  // ("ideally", "is an advantage") is never decisive.
  const requirementWording =
    mandatory.test(clause) ||
    /\byou(?:['’]ve| have| bring| will have)\b/iu.test(clause);
  const candidateLead =
    /^(?:(?:you(?:['’]ve| have| bring| will have| should have| need| must have)|candidates? with|applicants? with|(?:must|should) (?:have|bring)|requires?|requiring|need(?:s|ed)?|having)\s+)?(?:(?:a|an)\s+)?(?:(?:proven|solid|strong|demonstrated|relevant)\s+)?$/iu;
  const leadsCandidate = (before: string) => {
    const lead = before.replace(/^[\s(,:-]+/u, "").trimEnd();
    return lead === "" || candidateLead.test(`${lead} `);
  };
  const bareCounts = extended && !softOptional.test(clause);
  const alternatives = clause.split(/\bor\b/iu).map((part) => {
    const years = [...part.matchAll(hiringYearsPattern)].map((match) =>
      Number(match[1]),
    );
    for (const match of part.matchAll(yearsPattern)) {
      const subject = part.slice(0, match.index).split(":").at(-1) ?? "";
      if (
        requiredForRole.test(part.slice(match.index + match[0].length)) ||
        (!colleagueExperience.test(subject) &&
          !(
            combinedEngineerExperience.test(subject) &&
            /\bcombined experience\b/iu.test(match[0])
          ))
      )
        years.push(Number(match[1]));
    }
    for (const match of part.matchAll(explicitYearsPattern))
      if (leadsCandidate(part.slice(0, match.index)))
        years.push(Number(match[1]));
    if (bareCounts)
      for (const match of part.matchAll(bareYearsPattern))
        if (
          (match[1] || match[3] || requirementWording) &&
          leadsCandidate(part.slice(0, match.index ?? 0)) &&
          !/^\s*(?:the\s+)?(?:business|market)\b/iu.test(
            part.slice((match.index ?? 0) + match[0].length),
          )
        )
          years.push(Number(match[2]));
    if (years.length) return Math.max(...years);
    return equivalent.test(part) ? 0 : null;
  });
  const minima = alternatives.filter((years) => years !== null);
  return minima.length ? Math.min(...minima) : 0;
}

const forbidSponsorship =
  /\b(?:without (?:(?:employment|employer|visa) )?sponsorship|(?:unable to|not able to|cannot|can['’]t|do not|does not|will not|won['’]t) (?:offer|provide|support) (?:[\w-]+ ){0,4}(?:sponsorship|visas?)|(?:visa )?sponsorship (?:is |will )?not (?:be )?(?:available|provided|offered|supported)|(?:unable to|not able to|cannot|can['’]t|do not|does not|will not|won['’]t) sponsor|not eligible for (?:(?:visa|employment|employer|work permit) )?sponsorship|no (?:visa )?sponsorship(?=\s*(?:[.!?,;]|$)|\s+(?:in|for|available|offered|provided|will be (?:offered|provided)|is (?:available|offered|provided))\b))\b/iu;
const sponsorshipPaperwork =
  /\b(?:sponsorship|visa) (?:documents?|paperwork|forms?|fees?|letters?)\b/iu;
const authorization =
  /\b(?:must (?:already )?(?:be |have |hold )(?:legally )?(?:authori[sz](?:ed|ation)|(?:the )?right to work)|must (?:already )?(?:have|hold|possess) (?:a |an )?(?:valid |current )?(?:work|residence)(?: and residence)? (?:permit|visa)s?|must (?:already )?(?:have|hold|possess) (?:valid |current )?work authori[sz]ation|must (?:already )?be (?:legally )?eligible to work|(?:work autho(?:ri[sz]ation|risation)|right to work) (?:is )?required)\b/iu;
// With the fit review on, "right to work in <place> is required" also counts.
// The span before "required" holds no verb of its own, so "candidates with the
// right to work in the UK are required to bring ID" or "... is essential to
// our mission" is not a requirement.
const authorizationExtended =
  /\b(?:must (?:already )?(?:be |have |hold )(?:legally )?(?:authori[sz](?:ed|ation)|(?:the )?right to work)|must (?:already )?(?:have|hold|possess) (?:a |an )?(?:valid |current )?(?:work|residence)(?: and residence)? (?:permit|visa)s?|must (?:already )?(?:have|hold|possess) (?:valid |current )?work authori[sz]ation|must (?:already )?be (?:legally )?eligible to work|(?:work autho(?:ri[sz]ation|risation)|right to work) (?:is )?required|(?:work autho(?:ri[sz]ation|risation)|right to work)(?= in (?:(?!\b(?:are|were|will|must|should|can)\b)[^.;!?]){1,60}? (?:is )?(?:required|mandatory|essential)\b(?!\s+to\s+(?:our|the|its|their|your|this|a|an)\b)))\b/iu;
const obtainSameClearance =
  /^\s*,?\s*or\s+(?:(?:the )?(?:ability|eligibility)|be (?:able|eligible|willing)) to (?:obtain|acquire) (?:one|it)\b/iu;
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

// Statements that list where eligible candidates live: "we are looking for
// candidates in the UK, Ireland or Spain", "we would be interested in
// applications from Germany and Sweden", "this role is open to residents of
// Canada". Only the list right after the phrase counts, and only while each
// item names a place, so "applications from everyone" or "customers in 40
// countries" never restrict residence. The phrase must name candidates
// (candidates, applicants, applications, residents): a company "hiring
// engineers in Berlin" or helping customers "hire talent in Germany" says
// where it has teams or customers, not where candidates must live.
const residencyList =
  /(?:^|\b(?:only|exclusively)\s+)(?:applications|applicants|candidates)\s+(?:are\s+)?(?:only\s+)?(?:(?:accepted|considered)\s+)?from\s+|\b(?:looking for|interested in|seeking|hiring|welcome|welcoming|accept|accepting|consider|considering|open to|recruiting|searching for)\s+(?:[\p{L}-]+\s+){0,2}?(?:candidates|applicants|applications|residents)\s+(?:who (?:are|live|reside)\s+)?(?:currently\s+)?(?:(?:based|located|residing|living)\s+)?(?:in|from|of)\s+/iu;
const listNegation =
  /\b(?:not|no|never|cannot|unable|nor|except|excluding|without)\b|n['’]t\b/iu;
// The people a list names before its places, as in "applications from
// candidates (based) in the UK and Switzerland".
const residencyListPeople =
  /^(?:the\s+)?(?:candidates|applicants|residents|people|individuals)\s+(?:who (?:are|live|reside)\s+)?(?:currently\s+)?(?:(?:based|located|residing|living)\s+)?(?:in|from|of)\s+/iu;
const listSeparator = /^\s*(?:,\s*(?:(?:or|and)\s+)?|[/&]\s*|(?:or|and)\s+)/iu;
const placeItem = /^.*?(?=\s*(?:[,/&;:.!?()]|\b(?:or|and)\b|$))/iu;
// Bare two-letter codes other than these read as words ("candidates in IT").
const codeAliases = new Set(["UK", "US", "EU"]);

function placeName(value: string, aliases: Record<string, readonly string[]>) {
  const name = value.trim();
  if (!name || (/^[A-Z]{2}$/u.test(name) && !codeAliases.has(name)))
    return undefined;
  return placeCountries(name, aliases);
}

// The countries in a list of places, such as "the UK, Ireland, Spain and
// Germany" or "the EU or Switzerland". Regions and cities resolve to their
// countries. The list ends at the first item that is not a place.
function residenceList(
  value: string,
  aliases: Record<string, readonly string[]>,
): string[] {
  const countries: string[] = [];
  let rest = value;
  while (true) {
    rest = rest.trimStart().replace(/^the\s+/iu, "");
    const item = placeItem.exec(rest)?.[0] ?? "";
    const named = placeName(item, aliases);
    let after: string;
    if (named) {
      countries.push(...named);
      after = rest.slice(item.length);
    } else {
      // A country followed by more words, such as "Germany who can travel".
      const next = leadingCountry(rest);
      const token = next && rest.slice(0, rest.length - next.rest.length);
      if (!next || !token || !placeName(token, aliases)) break;
      countries.push(next.code);
      after = next.rest;
    }
    const separator = listSeparator.exec(after);
    if (!separator) break;
    rest = after.slice(separator[0].length);
  }
  return [...new Set(countries)];
}

// The places a remote title is scoped to, such as "Germany" in
// "Software Engineer | Germany | Remote".
function titleRemoteScope(
  title: string,
  aliases: Record<string, readonly string[]>,
): string[] {
  const parts = title.split("|").map((part) => part.trim());
  if (!parts.some((part) => /^remote$/iu.test(part))) return [];
  return parts.flatMap((part) => placeName(part, aliases) ?? []);
}

// Title parts, split like role-family matching: "/", "|", ",", "(", ")" and a
// spaced hyphen or dash.
const titleSegment = /\s+[-–—]\s+|[/|,()]/u;
const titleMove = /\brelocat(?:ion|e|ing) to\s+(\S.*)$/iu;
const titleRelocationOnly =
  /^(?:relocation|relocate)(?: (?:required|mandatory|needed))?$/iu;
// Relocation offered as a benefit, or remote as an alternative, does not
// require a move: "(Relocation Package)", "Relocation support to Cyprus",
// "Remote or Relocation to Berlin".
const titleRelocationOptional =
  /\b(?:support|package|assistance|assisted|bonus|allowance|budget|stipend|help|offered|available|provided|paid|covered|included|optional|possible|remote)\b/iu;

// The destination a title requires the candidate to move to, such as
// "Cyprus" in "Backend Engineer - Relocation to Cyprus", "" for a bare
// "(Relocation)", or undefined when the title requires no move.
function titleRelocation(title: string): string | undefined {
  for (const part of title.split(titleSegment)) {
    const segment = part.trim().replace(/\s+/gu, " ");
    if (!/\brelocat/iu.test(segment) || titleRelocationOptional.test(segment))
      continue;
    const move = titleMove.exec(segment);
    if (move) return move[1] ?? "";
    if (titleRelocationOnly.test(segment)) return "";
  }
  return undefined;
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

const unknownSponsorship = "screening/unknown_sponsorship";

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
  // Additional requirement wording is recognized when fit review is on.
  const extended = preferences.screening.fit_review !== "off";
  const seniorityTerms = preferences.screening.seniority_terms;
  const terms = extended
    ? {
        ...seniorityTerms,
        principal: [...(seniorityTerms.principal ?? []), "distinguished"],
      }
    : seniorityTerms;
  const levels = titleSeniorities(job.title, terms);
  const { min, max } = preferences.seniority;
  const outsideSeniorityBand = (level: (typeof seniorityLevels)[number]) => {
    const index = seniorityLevels.indexOf(level);
    return (
      (min !== null && index < seniorityLevels.indexOf(min)) ||
      (max !== null && index > seniorityLevels.indexOf(max))
    );
  };
  if (levels.length && levels.every(outsideSeniorityBand))
    block(
      "seniority",
      `Title indicates ${levels.join(" or ")} seniority: ${job.title}`,
    );

  if (
    !preferences.allow_unmatched_roles &&
    !roleFamily(
      job.title,
      preferences.role_families,
      titleQualifiers(preferences),
    )
  ) {
    block("FIT/no_role_family", "The title matches no configured role family.");
  }

  const location = job.location ?? "";
  // Geography reads the ATS work mode, or one inferred from explicit statements
  // in the description when the feed gives none (Greenhouse never does).
  const workMode = effectiveWorkMode(job, description);
  const inferred = job.work_mode ? "" : workMode;
  const geography = postingGeography(
    { location: job.location, work_mode: workMode },
    preferences,
    {
      country: profile.location.country,
      willing_to_relocate: profile.availability.willing_to_relocate,
    },
  );
  const countriesAtLocation = geography.countries;
  // With a populated map, an unlisted country requires sponsorship. With an
  // empty map, nothing is known and the status stays undefined.
  const hasAuthorizationDetails =
    Object.keys(profile.work_authorization).length > 0;
  const authorizationFor = (country: string) =>
    profile.work_authorization[country] ??
    (country === "GB" ? profile.work_authorization.UK : undefined) ??
    (hasAuthorizationDetails
      ? { authorized: false, requires_sponsorship: true }
      : undefined);
  if (!geography.unrestricted && countriesAtLocation.length) {
    const statuses = countriesAtLocation.map(authorizationFor);
    if (!statuses.some((status) => status?.authorized)) {
      const evidence = `No work authorization on file for the posting location: ${location}.`;
      const needsSponsorship =
        hasAuthorizationDetails &&
        statuses.every((status) => status?.requires_sponsorship !== false);
      if (!needsSponsorship) add("authorization", evidence, "flag");
      else if (preferences.screening.unknown_sponsorship === "park")
        block("authorization", evidence);
      // In queue mode, a posting that does not rule out sponsorship stays
      // eligible; posting text that rules it out still parks below.
      else
        add(
          unknownSponsorship,
          `The candidate needs sponsorship in ${countriesAtLocation.join(", ")} and the posting does not rule it out. Confirm on the live posting.`,
          "flag",
        );
    }
  }
  if (
    preferences.geography_mode === "require" &&
    geography.required &&
    !geography.matches
  ) {
    block(
      "geography",
      `Posting location does not match a required geography: ${location || "unspecified"}.${inferred ? ` Work mode inferred from the description: ${inferred}.` : ""}`,
    );
  }

  // A title that requires a move, such as "- Relocation to Cyprus", fails
  // residency for a candidate who will not relocate, unless the destination is
  // the candidate's own country or city.
  const destination = titleRelocation(job.title);
  if (
    destination !== undefined &&
    !profile.availability.willing_to_relocate &&
    !allowedCountries(destination).includes(profile.location.country) &&
    !hasPhrase(destination, profile.location.city)
  ) {
    block("residency", `Title requires relocation: ${job.title}`);
  }

  // A remote role for people who live in listed places ("Engineer | Germany |
  // Remote", "we are looking for candidates in the UK or Spain") is not open
  // to a candidate who lives elsewhere and will not relocate.
  const homeCountry = profile.location.country;
  const outsideResidence = (places: string[]) =>
    homeCountry !== "" &&
    places.length > 0 &&
    !places.includes(homeCountry) &&
    !profile.availability.willing_to_relocate;
  if (
    outsideResidence(titleRemoteScope(job.title, preferences.geography_aliases))
  )
    block("residency", `Title limits the remote role to: ${job.title}`);
  // Description lists of candidate locations restrict roles that may be
  // remote. An explicitly onsite or hybrid role, or one whose location already
  // names the home country, decides residence by its location, and company
  // copy that names other places must not park it.
  const remotePosting =
    (workMode !== "onsite" && workMode !== "hybrid") ||
    /\bremote\b/iu.test(location);
  const namesHome = location.split(";").some((segment) => {
    const countries = locationCountries(segment, preferences.geography_aliases);
    return countries.length === 1 && countries[0] === homeCountry;
  });
  const listsResidence = remotePosting && !namesHome;

  const languages = [
    ...new Map(
      [
        ...languageNames,
        ...profile.languages.map(({ language }) => language),
      ].map((language) => [normalizeIdentity(language), language]),
    ).values(),
  ];
  const clearanceRules = clearancePatterns(
    preferences.screening.clearance_terms,
  );
  for (const {
    text: clause,
    optional,
    applicationSection,
    benefitItem,
  } of postingClauses(description)) {
    if (hasApplicationAiPolicy(clause, applicationSection))
      block("ai_policy", clause);
    if (optional) continue;
    const exclusiveLevel =
      exclusiveHiringLevel.exec(clause) ?? specificOpeningTitle.exec(clause);
    if (exclusiveLevel) {
      const hiringLevels = titleSeniorities(
        exclusiveLevel[1] ?? exclusiveLevel[2] ?? "",
        terms,
      );
      if (hiringLevels.length && hiringLevels.every(outsideSeniorityBand))
        block("seniority", clause);
    }
    if (
      !benefitItem &&
      languageRequirement(clause, profile, languages, extended)
    )
      block("language", clause);
    const maxYears = preferences.max_years_required;
    if (maxYears !== null && yearsRequired(clause, extended) > maxYears)
      block("years", clause);

    const sponsorshipRule = forbidSponsorship.exec(clause);
    const sponsorship =
      !sponsorshipPaperwork.test(clause) &&
      (!sponsorshipRule?.[0].toLowerCase().startsWith("without ") ||
        mandatory.test(clause))
        ? sponsorshipRule
        : null;
    const authorizationMatch = (
      extended ? authorizationExtended : authorization
    ).exec(clause);
    // "Right to work in <span> is required" restricts only when the span
    // names a place or the country of application, not "the right to work in
    // a team where ownership is essential".
    const authorizationRule =
      authorizationMatch &&
      /^(?:work autho(?:ri[sz]ation|risation)|right to work)$/iu.test(
        authorizationMatch[0],
      ) &&
      !/^\s*in\s+(?:the\s+|your\s+)?(?:country|countries|jurisdiction)\b/iu.test(
        clause.slice(authorizationMatch.index + authorizationMatch[0].length),
      ) &&
      !authorizationCountries(clause, authorizationMatch).length
        ? null
        : authorizationMatch;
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
      const rest = clause.slice(residence.index + residence[0].length);
      // Explicit wording also accepts bare country codes ("must reside in CA").
      const listedPlaces = residenceList(rest, preferences.geography_aliases);
      const countries = listedPlaces.length
        ? listedPlaces
        : allowedCountries(rest);
      // "Must live in A" and "must be based in A" admit a candidate willing
      // to move there; "currently" and "residency in A" do not, unless the
      // clause itself offers relocation.
      const permitsRelocation =
        !/\bcurrently\b|\bcurrent residency\b/iu.test(clause) &&
        (moving !== null ||
          relocation.test(clause) ||
          /^must\b/iu.test(residence[0]));
      if (
        countries.length &&
        !countries.includes(profile.location.country) &&
        !(permitsRelocation && profile.availability.willing_to_relocate)
      ) {
        block("residency", clause);
      }
    }
    // A list of places eligible candidates live in. A candidate willing to
    // relocate may move into the list, unless it says "currently".
    const listed = listsResidence ? residencyList.exec(clause) : null;
    // "We can't consider candidates in Germany or the UK" excludes places
    // rather than listing the only ones allowed.
    const negated =
      listed !== null &&
      listNegation.test(
        clause.slice(
          Math.max(0, listed.index - 60),
          listed.index + listed[0].length,
        ),
      );
    if (listed && !negated) {
      let rest = clause.slice(listed.index + listed[0].length);
      const people = residencyListPeople.exec(rest)?.[0] ?? "";
      rest = rest.slice(people.length);
      const places = residenceList(rest, preferences.geography_aliases);
      if (
        outsideResidence(places) ||
        (/\bcurrently\b/iu.test(listed[0] + people) &&
          places.length > 0 &&
          !places.includes(homeCountry))
      )
        block("residency", clause);
    }

    const clearanceText = clause.normalize("NFC");
    // Eligibility to transfer a clearance presupposes holding it.
    const eligibility = [
      ...clearanceText.matchAll(clearanceRules.eligibility),
    ].filter(
      (match) =>
        !/\btransfer of\b/iu.test(match[0]) &&
        !(
          match[0].search(clearanceRules.current) >= 0 &&
          /^\s+transfer\b/iu.test(
            clearanceText.slice(match.index + match[0].length),
          )
        ),
    );
    if (eligibility.length)
      add(
        "clearance",
        `Eligibility to obtain clearance requires review. ${clause}`,
        "flag",
      );
    for (const clearance of clearanceText.matchAll(clearanceRules.current)) {
      if (
        obtainSameClearance.test(
          clearanceText.slice(clearance.index + clearance[0].length),
        )
      ) {
        add(
          "clearance",
          `Eligibility to obtain clearance requires review. ${clause}`,
          "flag",
        );
        continue;
      }
      // A requirement can refer to obtaining the credential, or offer it
      // as a direct alternative. A conjunction elsewhere cannot connect them.
      const end = clearance.index + clearance[0].length;
      const obtainableAlternative = eligibility.some(
        (obtain) =>
          (obtain.index < end &&
            clearance.index < obtain.index + obtain[0].length) ||
          /^\s*,?\s*or\s+(?:(?:be|the)\s+)?$/iu.test(
            clearanceText.slice(end, obtain.index),
          ),
      );
      const requirement = clearanceRules.level.exec(clearance[0])?.[0];
      if (
        !obtainableAlternative &&
        !profile.security_clearances.some(
          (entry) => !requirement || hasClearance(entry, requirement),
        )
      ) {
        const piece =
          clausePieces(clearanceText).find((part) =>
            part.includes(clearance[0]),
          ) ?? clearanceText;
        if (
          !mandatory.test(piece) &&
          (softOptional.test(piece) ||
            /^(?:ideally|preferably),/iu.test(clearanceText))
        )
          add("clearance", clause, "flag");
        else block("clearance", clause);
      }
    }
  }

  // Posting text that blocks on sponsorship or authorization supersedes the
  // note that the posting did not mention it.
  if (
    ["authorization", "sponsorship"].some(
      (gate) => findings.get(gate)?.result === "fail",
    )
  )
    findings.delete(unknownSponsorship);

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
