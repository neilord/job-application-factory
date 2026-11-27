import type { PreferencesConfig } from "../config/index.js";
import { JafError } from "../errors.js";
import { hasPhrase, matchesGeography } from "../matching.js";
import { type Job, normalizeIdentity } from "../store/types.js";

type RoleFamily = PreferencesConfig["role_families"][number];

export function roleFamily(
  title: string,
  families: readonly RoleFamily[],
): RoleFamily | undefined {
  const normalized = normalizeIdentity(title);
  return (
    families.find((family) =>
      [...family.titles, ...family.synonyms].some(
        (term) => normalizeIdentity(term) === normalized,
      ),
    ) ??
    families.find((family) =>
      [...family.titles, ...family.synonyms].some((term) =>
        hasPhrase(title, term),
      ),
    )
  );
}

const dayMs = 86_400_000;

export function rankJob(
  job: Job,
  description: string,
  preferences: PreferencesConfig,
  now: Date,
) {
  const family = roleFamily(job.title, preferences.role_families);
  const day = (timestamp: number) => Math.floor(timestamp / dayMs);
  const age =
    day(now.getTime()) - day(Date.parse(job.posted_at ?? job.first_seen_at));
  const signals = {
    role_family: Number(Boolean(family)),
    geography: Number(
      preferences.geographies.some((place) =>
        matchesGeography(job.location ?? "", place),
      ),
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
      signal * (preferences.ranking_weights[key] ?? 0),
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
