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
import { FIT_GATE } from "../prescreen/agent.js";
import {
  type Job,
  normalizeIdentity,
  type ScreenFinding,
} from "../store/types.js";

export { roleFamily, titleQualifiers } from "../matching.js";

const dayMs = 86_400_000;

/**
 * Subtracted once from the score of a posting whose latest screen has a
 * `fit` flag (a borderline verdict from the agent fit review). Every signal
 * lies in [0, 1], so two postings that share the role-family signal differ by
 * at most the sum of the absolute values of the other weights. A penalty one
 * larger than that sum ranks every borderline posting below every apply
 * posting of the same role family, whatever their other signals. With the
 * example weights (role_family 3, geography 2, freshness 1) it is 4.
 */
export function fitFlagPenalty(preferences: PreferencesConfig): number {
  const { role_family: _family, ...others } = preferences.ranking_weights;
  return (
    Object.values(others).reduce<number>(
      (sum, weight) => sum + Math.abs(weight ?? 0),
      0,
    ) + 1
  );
}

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
    findings.some(({ gate, result }) => result === "flag" && gate === FIT_GATE)
  )
    components.fit_flag = -fitFlagPenalty(preferences);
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
