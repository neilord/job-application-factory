import type { Job } from "../store/types.js";

type WorkMode = NonNullable<Job["work_mode"]>;

// Explicit statements that a role is remote. Culture phrases ("remote-friendly",
// "distributed company") are deliberately absent: they do not say this role
// can be done remotely.
// LinkedIn's "#LI-Remote" tag is a recruiter's label for the role itself.
const remoteTag = /#LI-Remote\b/iu;
const remoteMarkers = [
  /\b100\s?% remote\b/iu,
  /\bfully[- ]remote\b/iu,
  /\bremote[- ]first\b/iu,
  /\bremote[- ]only (?:company|organi[sz]ation|team|role|position)\b/iu,
  /\bthis (?:role|position|job) is (?:fully |100\s?% )?remote\b/iu,
  /\bthis is a (?:fully |100\s?% )?remote (?:role|position|job)\b/iu,
  /\bwork remotely from anywhere in\b/iu,
];
const hybridMarkers = [
  /#LI-Hybrid\b/iu,
  // "Hybrid role" also describes roles that mix disciplines ("a hybrid role at
  // the intersection of engineering and data"), so it counts only beside a
  // statement about the office.
  /\bhybrid (?:role|position)\b.*\b(?:office|days? (?:a|per) week|based (?:in|out of|at))\b/iu,
];
// Required office days ("3 days per week in our Example City office") infer
// hybrid, unless the clause makes the office optional or the days are spent
// at home ("work from home 5 days a week, optional office").
const officeDays = [
  /\b(?:\d|one|two|three|four|five)\s+days?\s+(?:a|per|each|every)\s+week\b.*\boffice\b/iu,
  /\boffice\b.*\b(?:\d|one|two|three|four|five)\s+days?\s+(?:a|per|each|every)\s+week\b/iu,
];
const optionalOffice =
  /\b(?:optional|from home|remote(?:ly)?|if you (?:want|wish|like))\b/iu;
const onsiteMarkers = [
  /#LI-Onsite\b/iu,
  /\b(?:on[- ]?site|in[- ]office|office[- ]based) (?:role|position)\b/iu,
  // Required relocation ("Relocation to Example City required").
  // "No relocation required" says the opposite.
  /(?<!\bno\s+)\brelocation (?:to \S+(?: \S+)? )?(?:is )?required\b/iu,
  /\b(?:must|required to|need to|will need to) relocate\b/iu,
];
// A clause that denies remote work, such as Adyen's "we do not offer
// remote-only roles". Its remote words are never read as a remote marker. A
// negation word up to four words before "remote", with no comma or colon in
// between ("we don't offer fully remote roles", "we are unable to hire fully
// remote employees", "no fully remote applicants", "isn't 100% remote", "not
// eligible for remote"), counts as a denial, as does a negated verb shortly
// after a remote role or application ("fully remote applications will not be
// considered"). "No matter", "whether or not", "no commute, fully remote" and
// "remote doesn't mean alone" are not denials. A false denial only withholds
// an inferred mode, so the net is wide on purpose.
const negationWord = String.raw`(?:(?<!\bor\s+)\b(?:not|no|never|cannot|unable|nor)\b(?!\s+matter\b)|\S*n['’]t\b)`;
const remoteNegations = [
  new RegExp(
    String.raw`${negationWord}(?:\s+[^\s,;:]+){0,4}?\s+(?:\S*-)?remote`,
    "iu",
  ),
  /\bremote\S*\s+(?:roles?|positions?|jobs?|applications?|applicants?|candidates?|work|working|employees?|employment|hires?|options?)\b(?:\s+\S+){0,2}?\s+(?:\S*n['’]t\b|cannot\b|(?:is|are|was|were|will|would|can|could|may|must|should)\s+not\b)/iu,
  /\bnon[- ]remote\b/iu,
];
// A remote marker in the same clause as one of these is qualified ("a
// remote-first company, but ... hybrid in practice"; "hybrid and fully remote
// options"), so it says nothing about this role.
const remoteQualifier =
  /\b(?:but|however|except|although|unless|hybrid|on[- ]?site|in[- ]office|office)\b/iu;
// A remote marker beside one of these describes the candidate's experience or
// the company's customers ("experience in a fully remote environment is a
// plus", "tools for remote-first teams"), not this role.
// Words about working in the role ("ability to thrive in a fully remote
// organization") stay a remote marker.
const remoteContext =
  /\b(?:experience (?:working|in|with|of)|familiar(?:ity)? with|is a plus|(?:customers|clients) (?:include|are|range)|for (?:fully |100\s?% )?remote)\b/iu;

function clauses(description: string): string[] {
  return description
    .split(/(?<=[.!?])\s+|\n+|\s+[*•·]\s+/u)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

/**
 * Infers a work mode from explicit statements in a posting description, for
 * feeds such as Greenhouse that never give one. Returns null when the text has
 * no marker, when markers disagree, or when the posting denies remote work.
 * Callers use it only when the ATS gives no work mode; the stored `work_mode`
 * stays what the feed said.
 */
export function inferWorkMode(description: string): WorkMode | null {
  const found = new Set<WorkMode>();
  let deniesRemote = false;
  for (const clause of clauses(description)) {
    if (remoteNegations.some((negation) => negation.test(clause)))
      deniesRemote = true;
    else if (
      remoteTag.test(clause) ||
      (remoteMarkers.some((marker) => marker.test(clause)) &&
        !remoteQualifier.test(clause) &&
        !remoteContext.test(clause))
    )
      found.add("remote");
    if (
      hybridMarkers.some((marker) => marker.test(clause)) ||
      (officeDays.some((marker) => marker.test(clause)) &&
        !optionalOffice.test(clause))
    )
      found.add("hybrid");
    if (onsiteMarkers.some((marker) => marker.test(clause)))
      found.add("onsite");
  }
  if (deniesRemote && found.has("remote")) return null;
  return found.size === 1 ? ([...found][0] ?? null) : null;
}

/** The ATS work mode when the feed gave one, otherwise the inferred mode. */
export function effectiveWorkMode(
  job: Pick<Job, "work_mode">,
  description: string,
): Job["work_mode"] {
  return job.work_mode ?? inferWorkMode(description);
}
