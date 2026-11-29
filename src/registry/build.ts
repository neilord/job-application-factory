import { fetchBoard, limiterKey } from "../discovery/adapters.js";
import type { PublicHttp } from "../discovery/http.js";
import {
  type ConcurrencyLimits,
  feedConcurrency,
} from "../discovery/limiter.js";
import { JafError } from "../errors.js";
import { locationCountries } from "../geography/index.js";
import type { DiscoveredJob } from "../store/types.js";
import { type BoardProgress, providerCompanyName, runBoards } from "./index.js";
import { type BoardSpec, boardSchema } from "./schema.js";
import {
  type RegistryEntry,
  type RegistryFile,
  registryFileSchema,
} from "./shipped.js";

/** Providers from the dataset that jaf can read. */
const supported = new Set(["ashby", "greenhouse", "lever", "recruitee"]);

export interface Candidate {
  spec: BoardSpec;
  /** The provider-reported employer name the dataset carries, if any. */
  name: string | null;
}

export interface DatasetSkips {
  provider: number;
  status: number;
  blocklisted: number;
  invalid: number;
  duplicate: number;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** `provider:slug` pairs, compared case-insensitively; `#` starts a comment. */
export function parseBlocklist(source: string): Set<string> {
  return new Set(
    source
      .split(/\r?\n/u)
      .map((line) => line.replace(/#.*/u, "").trim().toLowerCase())
      .filter((line) => /^[a-z0-9_-]+:\S+$/u.test(line)),
  );
}

/**
 * Supported, live, non-blocklisted rows of an ats-directory `companies.jsonl`,
 * normalized to jaf board specs and deduplicated by ATS and slug.
 */
export function parseDataset(jsonl: string, blocklist: string) {
  const blocked = parseBlocklist(blocklist);
  const skipped: DatasetSkips = {
    provider: 0,
    status: 0,
    blocklisted: 0,
    invalid: 0,
    duplicate: 0,
  };
  const candidates = new Map<string, Candidate>();
  for (const [index, line] of jsonl.split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line);
    } catch {
      throw new JafError("INVALID_INPUT", "Dataset line is not valid JSON.", {
        line: index + 1,
      });
    }
    const provider = text(row.provider);
    const slug = text(row.slug);
    if (!provider || !supported.has(provider)) {
      skipped.provider++;
      continue;
    }
    if (row.status !== "ok") {
      skipped.status++;
      continue;
    }
    if (slug && blocked.has(`${provider}:${slug.toLowerCase()}`)) {
      skipped.blocklisted++;
      continue;
    }
    const name = text(row.name);
    const parsed = boardSchema.safeParse({
      ats: provider,
      slug,
      // Placeholder; the builder resolves the employer name when probing.
      company: name?.slice(0, 200) ?? slug ?? "-",
      ...(provider === "lever" && row.region === "eu" ? { region: "eu" } : {}),
    });
    if (!parsed.success) {
      skipped.invalid++;
      continue;
    }
    const key = `${parsed.data.ats}:${parsed.data.slug}`;
    if (candidates.has(key)) {
      skipped.duplicate++;
      continue;
    }
    candidates.set(key, { spec: parsed.data, name });
  }
  return { candidates: [...candidates.values()], skipped };
}

const remoteLabel = /\bremote\b/iu;

/**
 * Open postings, the most frequent countries named in their locations, and
 * whether any is remote. Labels naming more than three countries, such as
 * "EMEA", describe a region rather than a place and are not counted.
 */
export function summarizePostings(jobs: DiscoveredJob[]) {
  const counts = new Map<string, number>();
  let remote = false;
  for (const job of jobs) {
    if (job.work_mode === "remote" || remoteLabel.test(job.location ?? ""))
      remote = true;
    const countries = job.location ? locationCountries(job.location) : [];
    if (countries.length > 3) continue;
    for (const code of countries) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  const countries = [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([code]) => code);
  return { postings: jobs.length, countries, remote };
}

/** "acme-labs" → "Acme Labs", the last-resort display name. */
export function companyFromSlug(slug: string): string {
  return slug
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
}

export type NameSource = "feed" | "dataset" | "provider" | "slug";

export interface BuildOptions {
  candidates: Candidate[];
  source: RegistryFile["source"];
  http: Pick<PublicHttp, "json" | "html" | "xml">;
  limits?: ConcurrencyLimits;
  onProgress?: (progress: BoardProgress) => void;
  now?: Date;
}

/**
 * Probes each candidate's public feed and keeps boards with at least one open
 * posting. The employer name comes from the feed's metadata, then the
 * dataset's provider-reported name, then the provider's board metadata, and
 * only then from the slug.
 */
export async function buildRegistry({
  candidates,
  source,
  http,
  limits = feedConcurrency,
  onProgress,
  now = new Date(),
}: BuildOptions) {
  const { results, failures } = await runBoards(
    candidates.map((candidate) => ({
      ...candidate,
      ats: candidate.spec.ats,
      slug: candidate.spec.slug,
    })),
    async ({ spec, name: datasetName }) => {
      const { jobs, companyNames } = await fetchBoard(spec, http);
      if (!jobs.length) return { entry: null, nameSource: null };
      let nameSource: NameSource = "feed";
      let company = companyNames[0] ?? null;
      if (!company && datasetName) {
        company = datasetName;
        nameSource = "dataset";
      }
      if (!company) {
        company = await providerCompanyName(spec, http).catch(
          (error: unknown) => {
            if (error instanceof JafError) return null;
            throw error;
          },
        );
        nameSource = "provider";
      }
      if (!company) {
        company = companyFromSlug(spec.slug);
        nameSource = "slug";
      }
      const entry: RegistryEntry = {
        ats: spec.ats as RegistryEntry["ats"],
        slug: spec.slug,
        ...(spec.region === "eu" ? { region: "eu" as const } : {}),
        company: company.replace(/\s+/gu, " ").trim().slice(0, 200),
        ...summarizePostings(jobs),
      };
      return { entry, nameSource };
    },
    {
      limits,
      host: ({ spec }) => limiterKey(spec),
      ...(onProgress ? { onProgress } : {}),
    },
  );
  const boards = results
    .flatMap(({ entry }) => (entry ? [entry] : []))
    .sort((a, b) => a.ats.localeCompare(b.ats) || a.slug.localeCompare(b.slug));
  const names: Record<NameSource, number> = {
    feed: 0,
    dataset: 0,
    provider: 0,
    slug: 0,
  };
  for (const { nameSource } of results) if (nameSource) names[nameSource]++;
  const file = registryFileSchema.parse({
    version: 1,
    source,
    builtAt: now.toISOString(),
    boards,
  });
  return {
    file,
    report: {
      candidates: candidates.length,
      kept: boards.length,
      empty: results.length - boards.length,
      failed: failures.length,
      postings: boards.reduce((sum, { postings }) => sum + postings, 0),
      names,
      failures,
    },
  };
}
