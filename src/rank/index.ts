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
import { type Job, normalizeIdentity } from "../store/types.js";

export { roleFamily, titleQualifiers } from "../matching.js";

const dayMs = 86_400_000;

export function rankJob(
  job: Job,
  description: string,
  preferences: PreferencesConfig,
  now: Date,
  candidate?: Candidate,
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
  const components = Object.fromEntries(
    Object.entries(signals).map(([key, signal]) => [
      key,
      signal * (preferences.ranking_weights[key as keyof typeof signals] ?? 0),
    ]),
  );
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
