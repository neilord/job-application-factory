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
const onsiteMarkers = [
  /#LI-Onsite\b/iu,
  /\b(?:on[- ]?site|in[- ]office|office[- ]based) (?:role|position)\b/iu,
];
// A clause that denies remote work, such as Adyen's "we do not offer
// remote-only roles". Its remote words are never read as a remote marker.
const remoteNegation =
  /\b(?:not (?:a |an |offer(?:ing)? |possible to work )?(?:fully |100\s?% )?remote|(?:do|does|will) not (?:offer|support|allow|consider) (?:fully |100\s?% )?remote|no remote|non[- ]remote|remote (?:work )?is not (?:possible|available|an option|offered))\b/iu;
// A remote marker in the same clause as one of these is qualified ("a
// remote-first company, but ... hybrid in practice"; "hybrid and fully remote
// options"), so it says nothing about this role.
const remoteQualifier =
  /\b(?:but|however|except|although|unless|hybrid|on[- ]?site|in[- ]office|office)\b/iu;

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
    if (remoteNegation.test(clause)) deniesRemote = true;
    else if (
      remoteTag.test(clause) ||
      (remoteMarkers.some((marker) => marker.test(clause)) &&
        !remoteQualifier.test(clause))
    )
      found.add("remote");
    if (hybridMarkers.some((marker) => marker.test(clause)))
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
