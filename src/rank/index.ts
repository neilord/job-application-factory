import type { PreferencesConfig } from "../config/index.js";
import { JafError } from "../errors.js";
import type { Candidate } from "../geography/index.js";
import {
  effectiveWorkMode,
  hasPhrase,
  postingGeography,
  roleFamily,
  titleQualifiers,
} from "../matching.js";
import { FIT_FLAG_GATES } from "../prescreen/agent.js";
import {
  type Job,
  normalizeIdentity,
  type ScreenFinding,
} from "../store/types.js";

export { roleFamily, titleQualifiers } from "../matching.js";

const dayMs = 86_400_000;

/**
 * Subtracted once from the score of a posting whose screen has a `skills` or
 * `role` flag from the agent fit review, so it ranks below unflagged postings
 * of similar score but stays claimable. With the example weights
 * (role_family 3, geography 2, freshness 1) it equals a full month of
 * freshness, and a flagged matching posting still ranks above one that
 * misses the role family or geography signal.
 */
export const FIT_FLAG_PENALTY = 1;

export function rankJob(
  job: Job,
  description: string,
  preferences: PreferencesConfig,
  now: Date,
  candidate?: Candidate,
  findings: readonly Pick<ScreenFinding, "gate" | "result">[] = [],
) {
  const family = roleFamily(
    job.title,
    preferences.role_families,
    titleQualifiers(preferences),
  );
  const day = (timestamp: number) => Math.floor(timestamp / dayMs);
  const age =
    day(now.getTime()) - day(Date.parse(job.posted_at ?? job.first_seen_at));
  const signals = {
    role_family: Number(Boolean(family)),
    geography: Number(
      postingGeography(
        {
          location: job.location,
          work_mode: effectiveWorkMode(job, description),
        },
        preferences,
        candidate,
      ).matches,
    ),
    work_mode: Number(
      preferences.work_modes.some((mode) => mode === job.work_mode),
    ),
    stack: Number(
      preferences.ranking_terms.stack.some((term) =>
        hasPhrase(description, term),
      ),
    ),
    domain: Number(
      preferences.ranking_terms.domain.some((term) =>
        hasPhrase(`${job.title}\n${description}`, term),
      ),
    ),
    favorite: Number(
      preferences.favorites.some(
        (company) => normalizeIdentity(company) === job.company_norm,
      ),
    ),
    freshness: Math.max(
      0,
      1 - Math.max(0, Number.isFinite(age) ? age : 30) / 30,
    ),
  };
  const components: Record<string, number> = Object.fromEntries(
    Object.entries(signals).map(([key, signal]) => [
      key,
      signal * (preferences.ranking_weights[key as keyof typeof signals] ?? 0),
    ]),
  );
  // Present only when it applies, so unflagged breakdowns are unchanged.
  if (
    findings.some(
      ({ gate, result }) => result === "flag" && FIT_FLAG_GATES.includes(gate),
    )
  )
    components.fit_flag = -FIT_FLAG_PENALTY;
  const score = Object.values(components).reduce(
    (sum, component) => sum + component,
    0,
  );
  if (!Number.isFinite(score)) {
    throw new JafError(
      "INVALID_CONFIG",
      "Ranking weights produce a score outside the numeric range.",
    );
  }
  return {
    score,
    score_breakdown: {
      ...components,
      matched_role_family: family?.name ?? null,
    },
  };
}
