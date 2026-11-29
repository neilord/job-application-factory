import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  createReadStream,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { WorkspacePaths } from "../config/workspace.js";
import {
  canonicalJobUrl,
  conflictingPostingIds,
  postingIdKeys,
  postingUrlKey,
} from "../discovery/posting-url.js";
import { JafError } from "../errors.js";
import {
  confirmationEvidence,
  scrubAnswer,
  scrubText,
} from "../export/privacy.js";
import {
  atsSchema,
  boardFromRow,
  type RegistryBoard,
  registeredSpec,
} from "../registry/schema.js";
import { validate } from "../validation.js";
import { claimRefusal, notEligible } from "./claim-refusal.js";
import {
  checkDatabase,
  openDatabase,
  openReadOnlyDatabase,
  transaction,
} from "./database.js";
import {
  jobFingerprint,
  normalizeCompany,
  normalizeIdentity,
} from "./identity.js";
import {
  type TimingAttempt,
  type TimingReport,
  timingReport,
} from "./timing.js";
import {
  type AddJobInput,
  type Answer,
  type AnswerInput,
  type ApplicationHistoryRow,
  type ApplicationSelector,
  type Attempt,
  addJobSchema,
  type Board,
  type Claim,
  type ClaimCaps,
  type ClaimOptions,
  type ClaimOwner,
  type CvAttachmentMode,
  type DiscoveredJob,
  type Job,
  type JobRanking,
  type JobSnapshot,
  type JsonValue,
  type ManualJob,
  type ManualJobResult,
  type OutcomeStatus,
  type PostingCheck,
  type ReclaimResult,
  type RecordInput,
  type RequiredQuestion,
  recordSchema,
  type ScoutedPosting,
  type ScoutedPostingRef,
  type ScreenDecision,
  type ScreenedPosting,
  type ScreenFinding,
  type SkipInput,
  type SkipReason,
  type StatsGroup,
  type StatsRow,
  skipSchema,
  type TimingMode,
} from "./types.js";

export * from "./timing.js";
export * from "./types.js";

type JobRow = Omit<Job, "score_breakdown"> & { score_breakdown: string };
type AttemptState = Omit<Attempt, "rehearsal" | "reason"> & {
  rehearsal: number;
  reason: SkipReason | null;
  record_reason: string | null;
  needs_rescreen: number;
  cv_attachment_pending: number;
  worker_session: string | null;
  ats_rate_limited: number;
  required_unanswered: string | null;
  form_checked_at: string | null;
  cv_attachment_scope: string | null;
};

type ActiveAttempt = AttemptState & { company_norm: string };

interface CvAttachment {
  path: string;
  sha256: string;
  mode: CvAttachmentMode;
  scope?: string | null;
}

interface Completion {
  status: OutcomeStatus;
  skip_reason?: SkipReason;
  record_reason?: string | undefined;
  evidence: string;
  answers?: AnswerInput[];
  cv_variant?: string | undefined;
  cv_path?: string | undefined;
  cv_sha256?: string;
  confirmation_url?: string | undefined;
  screenshot_path?: string | undefined;
  expected_attachment?: string | null;
  rate_limit_hold_minutes?: number;
}

function publicAttempt({
  needs_rescreen: _rescreen,
  cv_attachment_pending: _pending,
  worker_session: _session,
  ats_rate_limited: _rate_limited,
  required_unanswered: _unanswered,
  form_checked_at: _checked,
  cv_attachment_scope: _scope,
  reason,
  record_reason,
  rehearsal,
  ...attempt
}: AttemptState): Attempt {
  return {
    ...attempt,
    reason: record_reason ?? reason,
    rehearsal: Boolean(rehearsal),
  };
}

// The saved lists are keyed by the form URL each came from, so a check of
// one page (the posting overview, another step) never clears another page's
// list. A list jaf cannot read refuses the draft until a new check runs.
function requiredUnanswered(
  attempt: Pick<AttemptState, "required_unanswered">,
): RequiredQuestion[] {
  if (attempt.required_unanswered === null) return [];
  const unreadable: RequiredQuestion[] = [
    {
      kind: "unknown",
      label:
        "The saved form check could not be read. Run jaf form check on the application form again.",
      selector: null,
    },
  ];
  try {
    const parsed: unknown = JSON.parse(attempt.required_unanswered);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return unreadable;
    const lists = Object.values(parsed);
    if (!lists.every(Array.isArray)) return unreadable;
    return (lists as RequiredQuestion[][]).flat();
  } catch {
    return unreadable;
  }
}

async function hashFile(path: string): Promise<string> {
  if (!statSync(path).isFile()) throw new Error("Expected a regular CV file.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function unwrapJob(row: JobRow): Job {
  return { ...row, score_breakdown: JSON.parse(row.score_breakdown) };
}

function standaloneKeys({ url }: Pick<ManualJob, "url">): string[] {
  const canonical = canonicalJobUrl(url);
  return canonical
    ? [`url:${postingUrlKey(canonical)}`, ...postingIdKeys(canonical)]
    : [];
}

function postingMatchKeys(keys: string[]): string[] {
  // Board IDs and older scout data use the unqualified employer ID prefix.
  return [
    ...new Set(
      keys
        .filter((key) => !/^(?:json-ld-title|agent-identifier):/u.test(key))
        .map((key) => key.replace(/^json-ld-identifier:/u, "identifier:")),
    ),
  ];
}

function withoutFragment(value: string | null): string | undefined {
  const url = value === null ? null : URL.parse(value);
  if (!url) return undefined;
  url.hash = "";
  return url.href;
}

function workerCutoff(now: Date, minutes: number): string {
  const cutoff = new Date(now.getTime() - minutes * 60_000);
  if (minutes < 0 || !Number.isFinite(cutoff.getTime())) {
    throw new JafError(
      "INVALID_INPUT",
      "Expected a nonnegative duration in minutes within the supported date range.",
    );
  }
  return cutoff.toISOString();
}

const registeredAts = new Set<string>(atsSchema.options);
const managed = "EXISTS (SELECT 1 FROM screens WHERE job_id = jobs.id)";
// Use the fingerprint recorded at decision time. Older events only stored the job ID.
const dismissedFingerprints = `
  WITH decisions AS (
    SELECT e.id, j.id AS job_id, e.kind,
      COALESCE(json_extract(e.payload, '$.fingerprint'), j.fingerprint) AS fingerprint,
      json_extract(e.payload, '$.reason') AS reason
    FROM events e JOIN jobs j ON j.id = CAST(e.ref AS INTEGER)
    WHERE e.kind IN ('job.dismissed', 'job.restored')
  )
  SELECT fingerprint, job_id, reason FROM decisions
  WHERE kind = 'job.dismissed'
    AND id IN (SELECT MAX(id) FROM decisions GROUP BY fingerprint)
`;
const rateLimitReason =
  /(?:\b429\b|\brate[ _-]+limit(?:ed|ing)?\b|\btoo many requests\b)/i;
const protectsDuplicate = `(
  a.released_at IS NULL OR a.click_marker_at IS NOT NULL
  OR a.status IN ('SUBMITTED', 'SUBMIT_UNCERTAIN', 'ALREADY')
)`;
const possibleSubmission = `a.released_at IS NOT NULL AND
  (a.click_marker_at IS NOT NULL OR a.status IN ('SUBMITTED', 'SUBMIT_UNCERTAIN'))`;
export const staleClaimMinutes = 60;

// Outcomes that claim a submission happened. Rehearsal attempts never submit.
const submissionOutcomes = new Set<OutcomeStatus>([
  "SUBMITTED",
  "SUBMIT_UNCERTAIN",
]);
const rehearsalRefusal =
  "Rehearsal mode is on: never submit. Stop before the final submit, take a screenshot, run jaf form check, and record DRAFTED with evidence of the completed form once its required_unanswered list is empty.";
const postClickOutcomes = new Set<OutcomeStatus>([
  "SUBMITTED",
  "SUBMIT_UNCERTAIN",
  "ALREADY",
  "AWAITING_CODE",
]);
const companyUsage = `COALESCE(c.reserved + c.submitted, 0) + (
  SELECT count(*) FROM jobs other JOIN attempts a ON a.job_id = other.id
  WHERE other.company_norm = j.company_norm AND ${possibleSubmission}
    AND a.status IS NOT 'SUBMITTED'
)`;
// Jobs from a disabled board stay stored but never reach the queue.
const boardDisabled = (job: string) =>
  `EXISTS (SELECT 1 FROM boards b WHERE b.id = ${job}.board_id AND b.status <> 'active')`;
const readyJobFilter = `
  FROM jobs j LEFT JOIN company_caps c ON c.company_norm = j.company_norm
  WHERE j.status = 'ready' AND j.closed_at IS NULL
    AND NOT ${boardDisabled("j")}
    AND ${companyUsage} < ?
    AND j.fingerprint NOT IN (SELECT fingerprint FROM (${dismissedFingerprints}))
    AND NOT EXISTS (SELECT 1 FROM ats_holds h WHERE h.ats = j.ats AND h.until_at > ?)
    AND NOT EXISTS (
      SELECT 1 FROM attempts a
      WHERE a.claim_fingerprint = j.fingerprint AND ${protectsDuplicate}
    )
    AND NOT EXISTS (
      SELECT 1 FROM jobs other JOIN attempts a ON a.job_id = other.id
      WHERE other.fingerprint = j.fingerprint AND ${protectsDuplicate}
    )
`;
const queueOrder = "score DESC, first_seen_at, id";
const readyJobs = `SELECT j.* ${readyJobFilter} ORDER BY ${queueOrder} LIMIT ?`;
const boardColumns =
  "id, ats, slug, company, url, added_by, last_fetched_at, status";
const emptyRefreshThreshold = 3;
const goneConfirmationInterval = 24 * 60 * 60 * 1000;

export class Store {
  private constructor(
    private readonly workspace: WorkspacePaths,
    private readonly db: DatabaseSync,
  ) {}

  static open(
    workspace: WorkspacePaths,
    options: { create?: boolean } = {},
  ): Store {
    return new Store(
      workspace,
      openDatabase(workspace.db, options.create ?? false),
    );
  }

  static check(workspace: WorkspacePaths): { schema_version: number } {
    return checkDatabase(workspace.db);
  }

  static openReadOnly(workspace: WorkspacePaths): Store {
    return new Store(workspace, openReadOnlyDatabase(workspace.db));
  }

  close(): void {
    this.db.close();
  }

  addJob(input: AddJobInput): { job: Job; snapshot: JobSnapshot | null } {
    const posting = validate(addJobSchema, input, "job");
    return transaction(this.db, () =>
      this.insertJob(posting, new Date().toISOString()),
    );
  }

  addManualJobs(postings: ManualJob[]): { jobs: ManualJobResult[] } {
    return transaction(this.db, () => {
      const now = new Date().toISOString();
      const find = this.db.prepare(`
        SELECT id FROM jobs
        WHERE closed_at IS NULL AND (fingerprint = ? OR (ats = 'manual' AND ats_job_id = ?))
        ORDER BY id LIMIT 1
      `);
      const reopen = this.db.prepare(`
        UPDATE jobs SET title = ?, title_norm = ?, fingerprint = ?, apply_url = ?,
          location = ?, work_mode = ?, posted_at = ?, closed_at = NULL,
          score = CASE WHEN status IN ('claimed', 'done') THEN score ELSE 0 END,
          score_breakdown = CASE WHEN status IN ('claimed', 'done') THEN score_breakdown ELSE '{}' END,
          status = CASE WHEN status IN ('claimed', 'done') THEN status ELSE 'new' END
        WHERE ats = 'manual' AND ats_job_id = ? AND closed_at IS NOT NULL
        RETURNING id
      `);
      const jobs = postings.map(({ company, description, ...job }) => {
        const companyKey = normalizeCompany(company);
        const titleKey = normalizeIdentity(job.title);
        const fingerprint = jobFingerprint(companyKey, titleKey);
        const atsJobId = JSON.stringify([companyKey, job.url]);
        const duplicate = find.get(fingerprint, atsJobId);
        if (duplicate) return { job_id: Number(duplicate.id), duplicate: true };

        const reopened = reopen.get(
          job.title,
          titleKey,
          fingerprint,
          job.apply_url ?? null,
          job.location ?? null,
          job.work_mode ?? null,
          job.posted_at ?? null,
          atsJobId,
        );
        if (reopened) {
          const id = Number(reopened.id);
          this.saveSnapshot(id, description, "manual", now);
          this.event(now, "jobs add", "job.reopened", id, { ats: "manual" });
          return { job_id: id, duplicate: false };
        }

        const inserted = this.insertStandaloneJob(
          { company, description, ...job },
          "manual",
          atsJobId,
          now,
        );
        return { job_id: inserted.job.id, duplicate: false };
      });
      return { jobs };
    });
  }

  private insertStandaloneJob(
    { company, description, ...job }: ManualJob,
    source: "manual" | "posting-scout",
    id: string,
    now: string,
  ) {
    return this.insertJob(
      {
        board: {
          ats: source,
          slug: normalizeCompany(company),
          company,
          url: new URL(job.url).origin,
          added_by: source === "manual" ? "jobs add" : source,
        },
        job: {
          ...job,
          ats_job_id: id,
          status: "new",
          score: 0,
          score_breakdown: {},
        },
        snapshot: { source, description },
      },
      now,
    );
  }

  addScoutedPostings(postings: ScoutedPosting[]): { jobs: ManualJobResult[] } {
    if (!postings.length) return { jobs: [] };
    return transaction(this.db, () => ({
      jobs: this.saveScoutedPostings(postings, new Date().toISOString()),
    }));
  }

  private saveScoutedPostings(
    postings: ScoutedPosting[],
    now: string,
    allowFingerprint = true,
  ) {
    type IndexedPosting = {
      id: number;
      ats: string;
      closed_at: string | null;
      company_norm: string;
      title_norm: string;
      primary: string | undefined;
      ids: string[];
    };
    const strong = new Map<string, IndexedPosting[]>();
    const fingerprints = new Map<string, IndexedPosting[]>();
    const applyKeys = new Set<string>();
    const aliasOwners = new Map<string, string>();
    const sharedAliases = new Set<string>();
    const index = (
      entries: Map<string, IndexedPosting[]>,
      key: string,
      posting: IndexedPosting,
    ) => {
      const matches = entries.get(key);
      if (matches) matches.push(posting);
      else entries.set(key, [posting]);
    };
    const addApplyKey = (value: string | null | undefined) => {
      const url = value && canonicalJobUrl(value);
      if (url) applyKeys.add(`url:${postingUrlKey(url)}`);
    };
    const recordAliases = (primary: string | undefined, keys: string[]) => {
      if (!primary) return;
      for (const key of keys) {
        if (key === primary || !key.startsWith("url:")) continue;
        const owner = aliasOwners.get(key);
        if (owner && owner !== primary) sharedAliases.add(key);
        else aliasOwners.set(key, primary);
      }
    };
    for (const posting of postings) {
      addApplyKey(posting.apply_url);
      recordAliases(standaloneKeys(posting)[0], posting.identity_keys);
    }
    const locationKey = (
      fingerprint: string,
      location: string | null | undefined,
    ) =>
      JSON.stringify([
        fingerprint,
        [
          ...new Set(
            (location ?? "")
              .split(";")
              .map((part) => normalizeIdentity(part))
              .filter(Boolean),
          ),
        ].sort(),
      ]);
    const existing = this.db
      .prepare(`
      SELECT j.id, j.ats, j.ats_job_id, j.company_norm, j.title_norm, j.fingerprint, j.location, j.url, j.apply_url,
        j.closed_at, s.identity_keys FROM jobs j LEFT JOIN scouted_postings s ON s.job_id = j.id
      WHERE s.replaced IS NOT 1
      ORDER BY j.closed_at IS NULL DESC, j.id
    `)
      .iterate() as unknown as Iterable<{
      id: number;
      ats: string;
      ats_job_id: string;
      company_norm: string;
      title_norm: string;
      fingerprint: string;
      location: string | null;
      url: string;
      apply_url: string | null;
      closed_at: string | null;
      identity_keys: string | null;
    }>;
    for (const row of existing) {
      addApplyKey(row.apply_url);
      const keys = standaloneKeys(row);
      const primary = keys[0];
      if (row.identity_keys)
        keys.push(...(JSON.parse(row.identity_keys) as string[]));
      recordAliases(primary, keys);
      if (["greenhouse", "lever", "ashby", "workable"].includes(row.ats))
        keys.push(`${row.ats}:${row.ats_job_id.toLowerCase()}`);
      const matchKeys = postingMatchKeys(keys);
      const ids = matchKeys.filter((key) => !key.startsWith("url:"));
      if (registeredAts.has(row.ats))
        matchKeys.push(
          `identifier:${row.company_norm}:${normalizeIdentity(row.ats_job_id)}`,
        );
      const entry = {
        ...row,
        primary,
        ids,
      };
      for (const key of matchKeys) index(strong, key, entry);
      if (!row.closed_at && row.ats !== "posting-scout")
        index(fingerprints, locationKey(row.fingerprint, row.location), entry);
    }
    const track = this.db.prepare(`
      INSERT INTO scouted_postings (job_id, identity_keys, valid_through, checked_at)
      VALUES (?, ?, ?, ?)
    `);
    const hasAtsId = this.db.prepare(
      "SELECT 1 FROM jobs WHERE ats = 'posting-scout' AND ats_job_id = ?",
    );
    return postings.map(({ identity_keys, valid_through, ...job }) => {
      const company = normalizeCompany(job.company);
      const title = normalizeIdentity(job.title);
      const fingerprint = locationKey(
        jobFingerprint(company, title),
        job.location,
      );
      const keys = [...new Set([...standaloneKeys(job), ...identity_keys])];
      const primary = standaloneKeys(job)[0];
      const matchKeys = postingMatchKeys(keys);
      const ids = matchKeys.filter((key) => !key.startsWith("url:"));
      const compatible = (row: IndexedPosting) =>
        !conflictingPostingIds(ids, row.ids);
      const idMatches = ids.flatMap((key) =>
        (strong.get(key) ?? []).filter(compatible),
      );
      const matches = idMatches.length
        ? idMatches
        : matchKeys
            .filter((key) => key.startsWith("url:"))
            .flatMap((key) =>
              (strong.get(key) ?? []).filter((row) => {
                if (!compatible(row)) return false;
                if (key === primary && key === row.primary) return true;
                return (
                  !applyKeys.has(key) &&
                  !sharedAliases.has(key) &&
                  (key === primary || key === row.primary)
                );
              }),
            );
      const active =
        matches.find((row) => !row.closed_at)?.id ??
        (allowFingerprint && !idMatches.length
          ? fingerprints.get(fingerprint)?.find(compatible)?.id
          : undefined);
      if (active !== undefined) return { job_id: active, duplicate: true };

      const match = matches.find(
        (row) =>
          row.ats !== "posting-scout" ||
          (row.company_norm === company && row.title_norm === title),
      );
      if (match && match.ats !== "posting-scout")
        return { job_id: match.id, duplicate: true };
      // A reused page URL may already be the internal ID of a closed job.
      const atsId = hasAtsId.get(job.url) ? randomUUID() : job.url;
      const id = match
        ? match.id
        : this.insertStandaloneJob(job, "posting-scout", atsId, now).job.id;
      if (match) {
        this.updateScoutedPosting(
          id,
          { ...job, identity_keys: keys, valid_through },
          now,
        );
        this.event(now, "posting-scout", "job.reopened", id, {
          ats: "posting-scout",
        });
      } else {
        track.run(id, JSON.stringify(keys), valid_through, now);
      }
      const entry = {
        id,
        ats: "posting-scout",
        closed_at: null,
        company_norm: company,
        title_norm: title,
        primary,
        ids,
      };
      for (const key of matchKeys) index(strong, key, entry);
      return { job_id: id, duplicate: false };
    });
  }

  scoutedPostingsToCheck(limit: number): ScoutedPostingRef[] {
    const rows = this.db
      .prepare(`
      SELECT j.id AS job_id, j.url, j.title, b.company, s.identity_keys, s.checked_at,
        s.first_gone_at, s.first_http_gone_at, EXISTS (
          SELECT 1 FROM jobs other JOIN scouted_postings known ON known.job_id = other.id
          WHERE other.fingerprint = j.fingerprint AND other.url = j.url AND other.id <> j.id
        ) AS shared_url
      FROM scouted_postings s JOIN jobs j ON j.id = s.job_id
        JOIN boards b ON b.id = j.board_id
      WHERE j.closed_at IS NULL AND b.status = 'active'
      ORDER BY s.checked_at, s.job_id LIMIT ?
    `)
      .all(limit) as unknown as (Omit<
      ScoutedPostingRef,
      "identity_keys" | "shared_url"
    > & {
      identity_keys: string;
      shared_url: number;
    })[];
    return rows.map(({ identity_keys, shared_url, ...row }) => ({
      ...row,
      shared_url: Boolean(shared_url),
      identity_keys: [
        ...new Set([...standaloneKeys(row), ...JSON.parse(identity_keys)]),
      ],
    }));
  }

  checkScoutedPosting(ref: ScoutedPostingRef, check: PostingCheck) {
    return transaction(this.db, () => {
      const observedAt = Date.now();
      const now = new Date(
        Math.max(observedAt, Date.parse(ref.checked_at) + 1),
      ).toISOString();
      const claimed = this.db
        .prepare(`
        UPDATE scouted_postings SET checked_at = ? WHERE job_id = ? AND checked_at = ?
          AND EXISTS (SELECT 1 FROM jobs j JOIN boards b ON b.id = j.board_id
            WHERE j.id = scouted_postings.job_id AND j.closed_at IS NULL AND b.status = 'active')
      `)
        .run(now, ref.job_id, ref.checked_at);
      if (!claimed.changes)
        throw new JafError("CONFLICT", "Posting changed during refresh.");
      if (check.state === "failed") return "unchanged";
      if (check.state === "inconclusive") {
        this.event(now, "discover", "job.refresh_inconclusive", ref.job_id, {
          reason: check.reason,
        });
        return "unchanged";
      }
      if (check.state === "distinct") {
        const [job] = this.saveScoutedPostings([check.posting], now, false);
        return job?.duplicate === false ? "imported" : "unchanged";
      }
      if (check.state === "open")
        return this.updateScoutedPosting(ref.job_id, check.posting, now)
          ? "updated"
          : "unchanged";
      if (check.state === "gone") {
        const http = check.evidence === "http";
        const firstHttp = ref.first_http_gone_at;
        if (
          !http ||
          !firstHttp ||
          observedAt - Date.parse(firstHttp) < goneConfirmationInterval
        ) {
          const seenAt = new Date(observedAt).toISOString();
          this.db
            .prepare(`
            UPDATE scouted_postings
            SET first_gone_at = COALESCE(first_gone_at, ?),
              first_http_gone_at = COALESCE(first_http_gone_at, ?)
            WHERE job_id = ?
          `)
            .run(seenAt, http ? seenAt : null, ref.job_id);
          return "unchanged";
        }
      }
      this.db
        .prepare("UPDATE jobs SET closed_at = ? WHERE id = ?")
        .run(now, ref.job_id);
      if (check.state === "replaced") {
        this.db
          .prepare("UPDATE scouted_postings SET replaced = 1 WHERE job_id = ?")
          .run(ref.job_id);
        this.saveScoutedPostings([check.posting], now);
      }
      this.event(now, "discover", "job.closed", ref.job_id, {
        ats: "posting-scout",
        reason: check.state,
      });
      return "closed";
    });
  }

  private updateScoutedPosting(
    id: number,
    posting: ScoutedPosting,
    now: string,
  ): boolean {
    const previous = this.getJob(id);
    if (
      !previous ||
      previous.company_norm !== normalizeCompany(posting.company)
    )
      throw new JafError(
        "CONFLICT",
        "Refreshed posting belongs to a different employer.",
      );
    const title = normalizeIdentity(posting.title);
    this.db
      .prepare(`
      UPDATE jobs SET title = ?, title_norm = ?, fingerprint = ?,
        url = ?, apply_url = ?, location = ?, work_mode = ?, posted_at = ?, closed_at = NULL
      WHERE id = ?
    `)
      .run(
        posting.title,
        title,
        jobFingerprint(previous.company_norm, title),
        posting.url,
        posting.apply_url ?? null,
        posting.location ?? null,
        posting.work_mode ?? null,
        posting.posted_at ?? null,
        id,
      );
    const tracked = this.db
      .prepare(
        "SELECT identity_keys, valid_through, checked_at FROM scouted_postings WHERE job_id = ?",
      )
      .get(id) as {
      identity_keys: string;
      valid_through: string | null;
      checked_at: string;
    };
    const identityKeys = new Set<string>(JSON.parse(tracked.identity_keys));
    for (const key of [...standaloneKeys(posting), ...posting.identity_keys])
      identityKeys.add(key);
    const checkedAt = new Date(
      Math.max(Date.parse(now), Date.parse(tracked.checked_at) + 1),
    ).toISOString();
    this.db
      .prepare(`
      UPDATE scouted_postings
      SET identity_keys = ?, valid_through = ?, checked_at = ?,
        first_gone_at = NULL, first_http_gone_at = NULL
      WHERE job_id = ?
    `)
      .run(
        JSON.stringify([...identityKeys]),
        posting.valid_through,
        checkedAt,
        id,
      );
    const descriptionChanged = this.saveSnapshot(
      id,
      posting.description,
      "posting-scout",
      checkedAt,
    );
    const changed =
      descriptionChanged ||
      previous.title !== posting.title ||
      previous.location !== (posting.location ?? null) ||
      previous.work_mode !== (posting.work_mode ?? null) ||
      previous.posted_at !== (posting.posted_at ?? null) ||
      previous.closed_at !== null;
    if (changed) this.prepareDiscoveryInvalidation()(id);
    return (
      changed ||
      previous.url !== posting.url ||
      previous.apply_url !== (posting.apply_url ?? null) ||
      tracked.valid_through !== posting.valid_through ||
      identityKeys.size !== JSON.parse(tracked.identity_keys).length
    );
  }

  private insertJob(
    { board, job, snapshot }: ReturnType<typeof addJobSchema.parse>,
    now: string,
  ): { job: Job; snapshot: JobSnapshot | null } {
    const company = normalizeCompany(board.company);
    const title = normalizeIdentity(job.title);
    const fingerprint = jobFingerprint(company, title);
    this.db
      .prepare(`
      INSERT INTO boards (ats, slug, company, url, added_by)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (ats, slug) DO NOTHING
    `)
      .run(board.ats, board.slug, board.company, board.url, board.added_by);

    const savedBoard = this.db
      .prepare("SELECT id, company FROM boards WHERE ats = ? AND slug = ?")
      .get(board.ats, board.slug) as { id: number; company: string };
    if (normalizeCompany(savedBoard.company) !== company) {
      throw new JafError(
        "CONFLICT",
        "Board already belongs to a different company.",
      );
    }

    const inserted = this.db
      .prepare(`
      INSERT INTO jobs (
        board_id, ats, ats_job_id, company_norm, title, title_norm, fingerprint, url, apply_url,
        location, work_mode, posted_at, first_seen_at, closed_at, score, score_breakdown, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (ats, ats_job_id) DO NOTHING
      RETURNING *
    `)
      .get(
        savedBoard.id,
        board.ats,
        job.ats_job_id,
        company,
        job.title,
        title,
        fingerprint,
        job.url,
        job.apply_url ?? null,
        job.location ?? null,
        job.work_mode ?? null,
        job.posted_at ?? null,
        job.first_seen_at ?? now,
        job.closed_at ?? null,
        job.score,
        JSON.stringify(job.score_breakdown),
        job.status,
      ) as JobRow | undefined;
    if (!inserted) {
      throw new JafError(
        "CONFLICT",
        "A job with this ATS and ATS job ID already exists.",
      );
    }

    if (snapshot) {
      this.saveSnapshot(
        inserted.id,
        snapshot.description,
        snapshot.source,
        snapshot.fetched_at ?? now,
      );
    }

    this.event(now, board.added_by, "job.added", inserted.id, {
      ats: board.ats,
    });
    return {
      job: unwrapJob(inserted),
      snapshot: this.getLatestSnapshot(inserted.id),
    };
  }

  listBoards(ats?: string): Board[] {
    return this.db
      .prepare(
        `SELECT ${boardColumns} FROM boards WHERE (? IS NULL OR ats = ?) ORDER BY ats, slug`,
      )
      .all(ats ?? null, ats ?? null) as unknown as Board[];
  }

  getBoard(ats: string, slug: string): Board | null {
    return (
      (this.db
        .prepare(
          `SELECT ${boardColumns} FROM boards WHERE ats = ? AND slug = ?`,
        )
        .get(ats, slug) as Board | undefined) ?? null
    );
  }

  registerBoard(board: RegistryBoard): Board {
    boardFromRow(board);
    return transaction(this.db, () => {
      const previous = this.getBoard(board.ats, board.slug);
      const now = new Date().toISOString();
      if (previous) {
        if (
          normalizeCompany(previous.company) !== normalizeCompany(board.company)
        ) {
          throw new JafError(
            "CONFLICT",
            "Board already belongs to a different company.",
          );
        }
        if (previous.url === board.url) return previous;
        // A board created by an older CLI may have an arbitrary URL.
        if (registeredSpec(previous))
          throw new JafError(
            "CONFLICT",
            "Board is already registered in a different region.",
          );
        this.db
          .prepare(
            "UPDATE boards SET url = ?, empty_refreshes = 0 WHERE id = ?",
          )
          .run(board.url, previous.id);
        this.event(now, board.added_by, "board.registered", previous.id, {
          ats: board.ats,
        });
        return { ...previous, url: board.url };
      }

      const saved = this.db
        .prepare(`
        INSERT INTO boards (ats, slug, company, url, added_by)
        VALUES (?, ?, ?, ?, ?) RETURNING ${boardColumns}
      `)
        .get(
          board.ats,
          board.slug,
          board.company,
          board.url,
          board.added_by,
        ) as unknown as Board;
      this.event(now, board.added_by, "board.registered", saved.id, {
        ats: board.ats,
      });
      return saved;
    });
  }

  /**
   * Disables or re-enables a registered board. Discovery skips a disabled
   * board and the queue excludes its jobs; nothing is deleted, and claims
   * already made continue normally.
   */
  setBoardEnabled(ats: string, slug: string, enabled: boolean) {
    return transaction(this.db, () => {
      const board = this.getBoard(ats, slug);
      if (!board) throw new JafError("NOT_FOUND", "Board is not registered.");
      const status = enabled ? "active" : "disabled";
      const changed = board.status !== status;
      if (changed) {
        this.db
          .prepare("UPDATE boards SET status = ? WHERE id = ?")
          .run(status, board.id);
        this.event(
          new Date().toISOString(),
          enabled ? "boards enable" : "boards disable",
          enabled ? "board.enabled" : "board.disabled",
          board.id,
          { ats, slug },
        );
      }
      const counts = this.db
        .prepare(`
        SELECT count(*) FILTER (WHERE status <> 'done') AS open_jobs,
          count(*) FILTER (WHERE status = 'claimed') AS claimed_jobs,
          count(*) FILTER (WHERE status = 'new') AS new_jobs,
          count(*) FILTER (WHERE status = 'screened') AS screened_jobs
        FROM jobs WHERE board_id = ? AND closed_at IS NULL
      `)
        .get(board.id) as {
        open_jobs: number;
        claimed_jobs: number;
        new_jobs: number;
        screened_jobs: number;
      };
      // Screening and ranking skip a disabled board, so jobs it left new or
      // screened need those steps before they can be claimed.
      const unranked = Number(counts.new_jobs) + Number(counts.screened_jobs);
      return {
        board: { ...board, status },
        changed,
        open_jobs: Number(counts.open_jobs),
        claimed_jobs: Number(counts.claimed_jobs),
        unranked_jobs: unranked,
        next_step: !enabled
          ? null
          : Number(counts.new_jobs)
            ? "jaf screen && jaf rank"
            : unranked
              ? "jaf rank"
              : null,
      };
    });
  }

  /**
   * Registers pre-verified boards in one transaction. A board already
   * registered under the same ATS and slug is left untouched; one registered
   * to a different employer is reported as a conflict.
   */
  importBoards(boards: RegistryBoard[]) {
    for (const board of boards) boardFromRow(board);
    return transaction(this.db, () => {
      const now = new Date().toISOString();
      const find = this.db.prepare(
        "SELECT company FROM boards WHERE ats = ? AND slug = ?",
      );
      const insert = this.db.prepare(`
        INSERT INTO boards (ats, slug, company, url, added_by)
        VALUES (?, ?, ?, ?, ?) RETURNING id
      `);
      let added = 0;
      let existing = 0;
      const conflicts: { ats: string; slug: string; company: string }[] = [];
      for (const board of boards) {
        const previous = find.get(board.ats, board.slug) as
          | { company: string }
          | undefined;
        if (previous) {
          if (
            normalizeCompany(previous.company) !==
            normalizeCompany(board.company)
          )
            conflicts.push({
              ats: board.ats,
              slug: board.slug,
              company: previous.company,
            });
          else existing++;
          continue;
        }
        const saved = insert.get(
          board.ats,
          board.slug,
          board.company,
          board.url,
          board.added_by,
        ) as { id: number };
        this.event(now, board.added_by, "board.registered", saved.id, {
          ats: board.ats,
        });
        added++;
      }
      return { added, existing, conflicts };
    });
  }

  refreshBoard(board: Board, jobs: DiscoveredJob[], source: string) {
    return transaction(this.db, () => {
      const current = this.getBoard(board.ats, board.slug);
      if (
        !current ||
        current.id !== board.id ||
        current.url !== board.url ||
        current.last_fetched_at !== board.last_fetched_at
      ) {
        throw new JafError(
          "CONFLICT",
          "Board changed during discovery. Run discovery again for a fresh listing.",
        );
      }
      const now = new Date(
        Math.max(
          Date.now(),
          board.last_fetched_at ? Date.parse(board.last_fetched_at) + 1 : 0,
        ),
      ).toISOString();
      const emptyXmlFeed =
        jobs.length === 0 &&
        (board.ats === "personio" || board.ats === "teamtailor");
      const refresh = this.db
        .prepare(`
          UPDATE boards SET last_fetched_at = ?,
            empty_refreshes = CASE WHEN ? THEN MIN(empty_refreshes + 1, ?) ELSE 0 END
          WHERE id = ? RETURNING empty_refreshes
        `)
        .get(now, Number(emptyXmlFeed), emptyRefreshThreshold, board.id);
      const company = normalizeCompany(board.company);
      const find = this.db.prepare(
        "SELECT * FROM jobs WHERE ats = ? AND ats_job_id = ?",
      );
      const insert = this.db.prepare(`
        INSERT INTO jobs (board_id, ats, ats_job_id, company_norm, title, title_norm, fingerprint,
          url, apply_url, location, work_mode, posted_at, first_seen_at, score, score_breakdown, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '{}', 'new') RETURNING id
      `);
      const update = this.db.prepare(`
        UPDATE jobs SET title = ?, title_norm = ?, fingerprint = ?,
          url = ?, apply_url = ?, location = ?, work_mode = ?, posted_at = ?, closed_at = NULL
        WHERE id = ?
      `);
      const invalidate = this.prepareDiscoveryInvalidation();
      const track = this.db.prepare(
        "INSERT OR IGNORE INTO board_postings (board_id, job_id) VALUES (?, ?)",
      );
      const seen: number[] = [];
      let added = 0;
      let snapshots = 0;
      for (const job of jobs) {
        const existing = find.get(board.ats, job.ats_job_id) as
          | JobRow
          | undefined;
        const title = normalizeIdentity(job.title);
        const fields = [
          job.title,
          title,
          jobFingerprint(company, title),
          job.url,
          job.apply_url,
          job.location,
          job.work_mode,
          job.posted_at,
        ] as const;
        let id: number;
        if (existing) {
          if (existing.company_norm !== company) {
            throw new JafError(
              "CONFLICT",
              "An ATS posting ID is already assigned to another company.",
              { ats: board.ats, ats_job_id: job.ats_job_id },
            );
          }
          id = existing.id;
          update.run(...fields, id);
        } else {
          id = Number(
            insert.get(
              board.id,
              board.ats,
              job.ats_job_id,
              company,
              ...fields,
              now,
            )?.id,
          );
          added++;
        }
        seen.push(id);
        track.run(board.id, id);
        const changedDescription =
          job.description !== null &&
          job.description.trim() !== "" &&
          this.saveSnapshot(id, job.description, source, now);
        if (changedDescription) snapshots++;
        if (
          existing &&
          (changedDescription ||
            existing.title !== job.title ||
            existing.location !== job.location ||
            existing.work_mode !== job.work_mode ||
            existing.posted_at !== job.posted_at ||
            existing.closed_at !== null)
        ) {
          invalidate(id);
        }
      }

      let closed = 0;
      if (!emptyXmlFeed || refresh?.empty_refreshes === emptyRefreshThreshold) {
        const missing = this.db
          .prepare(`
          DELETE FROM board_postings WHERE board_id = ?
            AND job_id NOT IN (SELECT value FROM json_each(?))
          RETURNING job_id
        `)
          .all(board.id, JSON.stringify(seen));
        closed = Number(
          this.db
            .prepare(`
            UPDATE jobs SET closed_at = ? WHERE closed_at IS NULL
              AND id IN (SELECT value FROM json_each(?))
              AND NOT EXISTS (SELECT 1 FROM board_postings WHERE job_id = jobs.id)
          `)
            .run(now, JSON.stringify(missing.map(({ job_id }) => job_id)))
            .changes,
        );
      }
      const result = {
        fetched: jobs.length,
        added,
        refreshed: seen.length - added,
        closed,
        snapshots,
      };
      this.event(now, "discover", "board.fetched", board.id, result);
      return result;
    });
  }

  private prepareDiscoveryInvalidation() {
    const invalidate = this.db.prepare(`
        UPDATE jobs SET status = 'new', score = 0, score_breakdown = '{}'
        WHERE id = ? AND status IN ('screened', 'ready', 'parked') AND ${managed}
      `);
    const invalidateDeferred = this.db.prepare(`
        UPDATE attempts SET needs_rescreen = 1
        WHERE id = (SELECT MAX(id) FROM attempts WHERE job_id = ?)
          AND (released_at IS NULL OR (status = 'AWAITING_CODE' AND click_marker_at IS NULL))
          AND EXISTS (SELECT 1 FROM screens WHERE job_id = attempts.job_id)
      `);
    return (id: number) => {
      invalidate.run(id);
      invalidateDeferred.run(id);
    };
  }

  private saveSnapshot(
    jobId: number,
    description: string,
    source: string,
    at: string,
  ): boolean {
    const hash = createHash("sha256").update(description).digest("hex");
    const latest = this.db
      .prepare(
        "SELECT hash FROM job_snapshots WHERE job_id = ? ORDER BY fetched_at DESC, id DESC LIMIT 1",
      )
      .get(jobId);
    if (latest?.hash === hash) return false;
    this.db
      .prepare(`
      INSERT INTO job_snapshots (job_id, description, source, hash, fetched_at)
      VALUES (?, ?, ?, ?, ?)
    `)
      .run(jobId, description, source, hash, at);
    return true;
  }

  getJob(jobId: number): Job | null {
    const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) as
      | JobRow
      | undefined;
    return row ? unwrapJob(row) : null;
  }

  dismissJob(jobId: number, reason: string | null) {
    return transaction(this.db, () => {
      const job = this.getJob(jobId);
      if (!job) throw new JafError("NOT_FOUND", "Job not found.");
      if (job.status === "claimed")
        throw new JafError(
          "CONFLICT",
          "Job is claimed. Its worker must skip the attempt.",
        );
      if (
        this.db
          .prepare(
            `SELECT 1 FROM (${dismissedFingerprints}) WHERE fingerprint = ?`,
          )
          .get(job.fingerprint)
      )
        throw new JafError("CONFLICT", "Job is already dismissed.");
      if (job.status !== "ready" && job.status !== "screened")
        throw new JafError(
          "CONFLICT",
          `Job is ${job.status}. Only screened or ranked jobs can be dismissed.`,
        );

      this.event(
        new Date().toISOString(),
        "jobs dismiss",
        "job.dismissed",
        jobId,
        { reason, fingerprint: job.fingerprint },
      );
      return {
        job_id: jobId,
        status: "dismissed",
        reason,
        also_dismissed: this.openSiblings(job),
      };
    });
  }

  /**
   * Other open jobs that share the job's fingerprint (company and title) and
   * whose queue membership the decision changes. Claimed and done jobs are
   * left out: their attempts continue regardless of dismissal.
   */
  private openSiblings(job: Job): number[] {
    return (
      this.db
        .prepare(`
        SELECT id FROM jobs WHERE fingerprint = ? AND id <> ? AND closed_at IS NULL
          AND status NOT IN ('claimed', 'done')
        ORDER BY id
      `)
        .all(job.fingerprint, job.id) as { id: number }[]
    ).map(({ id }) => id);
  }

  /**
   * Restores a dismissed fingerprint. Dismissal never changes job status and
   * screening and ranking skip dismissed jobs, so each job keeps the status it
   * had when dismissed, unless a feed refresh reset a changed posting to new.
   */
  restoreJob(jobId: number) {
    return transaction(this.db, () => {
      const job = this.getJob(jobId);
      if (!job) throw new JafError("NOT_FOUND", "Job not found.");
      if (
        !this.db
          .prepare(
            `SELECT 1 FROM (${dismissedFingerprints}) WHERE fingerprint = ?`,
          )
          .get(job.fingerprint)
      )
        throw new JafError("CONFLICT", "Job is not dismissed.");
      this.event(
        new Date().toISOString(),
        "jobs restore",
        "job.restored",
        jobId,
        { fingerprint: job.fingerprint },
      );
      const also = this.openSiblings(job);
      const statuses = new Set(
        [job.id, ...also].map((id) => this.getJob(id)?.status),
      );
      return {
        job_id: jobId,
        status: job.status,
        also_restored: also,
        next_step: statuses.has("new")
          ? "jaf screen && jaf rank"
          : statuses.has("screened")
            ? "jaf rank"
            : null,
      };
    });
  }

  getSnapshot(snapshotId: number): JobSnapshot | null {
    const row = this.db
      .prepare("SELECT * FROM job_snapshots WHERE id = ?")
      .get(snapshotId);
    return (row as JobSnapshot | undefined) ?? null;
  }

  getLatestSnapshot(jobId: number): JobSnapshot | null {
    const row = this.db
      .prepare(`
      SELECT * FROM job_snapshots WHERE job_id = ? ORDER BY fetched_at DESC, id DESC LIMIT 1
    `)
      .get(jobId);
    return (row as JobSnapshot | undefined) ?? null;
  }

  getAttempt(attemptId: number): Attempt | null {
    const row = this.db
      .prepare("SELECT * FROM attempts WHERE id = ?")
      .get(attemptId);
    return row ? publicAttempt(row as unknown as AttemptState) : null;
  }

  getAnswers(attemptId: number): Answer[] {
    const rows = this.db
      .prepare("SELECT * FROM answers WHERE attempt_id = ? ORDER BY ord")
      .all(attemptId) as (Omit<Answer, "answer"> & { answer: string })[];
    return rows.map((row) => ({ ...row, answer: JSON.parse(row.answer) }));
  }

  applicationHistory(selector: ApplicationSelector): ApplicationHistoryRow[] {
    const [companyKey, parameter] =
      "attemptId" in selector
        ? [
            "(SELECT j.company_norm FROM jobs j JOIN attempts a ON a.job_id = j.id WHERE a.id = ?)",
            selector.attemptId,
          ]
        : "jobId" in selector
          ? ["(SELECT company_norm FROM jobs WHERE id = ?)", selector.jobId]
          : ["?", normalizeCompany(selector.company)];
    const rows = this.db
      .prepare(`
      SELECT a.id AS attempt_id, j.id AS job_id, b.company, j.company_norm,
        j.title, j.url, j.location,
        COALESCE(a.status, CASE WHEN a.released_at IS NULL THEN 'claimed' ELSE 'reclaimed' END) AS status,
        COALESCE(a.record_reason, a.reason) AS reason,
        a.submitted_at, a.confirmation_text, a.confirmation_url,
        a.cv_variant, a.cv_path, a.cv_attachment_path, a.cv_sha256,
        s.description, s.fetched_at AS snapshot_fetched_at,
        (SELECT json_group_array(json_object(
          'question', q.question, 'answer', json(q.answer), 'field_type', q.field_type
        ) ORDER BY q.ord) FROM answers q WHERE q.attempt_id = a.id) AS answers
      FROM attempts a JOIN jobs j ON j.id = a.job_id
      JOIN boards b ON b.id = j.board_id
      LEFT JOIN job_snapshots s ON s.id = a.snapshot_id
      WHERE j.company_norm = ${companyKey}
      ORDER BY a.id
    `)
      .all(parameter) as unknown as (Omit<ApplicationHistoryRow, "answers"> & {
      answers: string;
    })[];
    return rows.map((row) => ({ ...row, answers: JSON.parse(row.answers) }));
  }

  screenJobs(
    evaluate: (job: Job, snapshot: JobSnapshot | null) => ScreenDecision,
  ) {
    return transaction(this.db, () => {
      const rows = this.db
        .prepare(`
        SELECT * FROM jobs
        WHERE fingerprint NOT IN (SELECT fingerprint FROM (${dismissedFingerprints}))
          AND NOT ${boardDisabled("jobs")} AND (
          status IN ('new', 'screened') OR (status IN ('ready', 'parked') AND ${managed})
        )
        ORDER BY id
      `)
        .all() as unknown as JobRow[];
      return rows.map((row) => {
        const job = unwrapJob(row);
        return this.saveScreen(
          job,
          evaluate(job, this.getLatestSnapshot(job.id)),
        );
      });
    });
  }

  savePostingLanguage(
    snapshotId: number,
    language: string | null,
    confidence: number,
  ): void {
    this.db
      .prepare(`
        UPDATE job_snapshots SET language = ?, language_confidence = ?
        WHERE id = ? AND language_confidence IS NULL
      `)
      .run(language, confidence, snapshotId);
  }

  cachedAgentScreen(jobId: number, inputHash: string): ScreenFinding[] | null {
    const cached = this.db
      .prepare(
        "SELECT at FROM agent_screenings WHERE job_id = ? AND input_hash = ?",
      )
      .get(jobId, inputHash);
    if (!cached) return null;
    return this.db
      .prepare(`
        SELECT gate, result, evidence, source FROM screens
        WHERE job_id = ? AND at = ? AND source = 'agent' ORDER BY gate
      `)
      .all(jobId, cached.at ?? null) as unknown as ScreenFinding[];
  }

  finishAgentScreen(
    job: Job,
    snapshotId: number,
    revision: string,
    decision: ScreenDecision,
    inputHash?: string,
  ): ScreenedPosting | null {
    return transaction(this.db, () => {
      const current = this.getJob(job.id);
      // Discovery, a claim, or a newer screening decision can supersede a
      // pending review while the agent is running.
      if (
        current?.status !== "new" ||
        current.closed_at ||
        current.title !== job.title ||
        current.company_norm !== job.company_norm ||
        current.location !== job.location ||
        current.work_mode !== job.work_mode ||
        this.getLatestSnapshot(job.id)?.id !== snapshotId ||
        this.db
          .prepare("SELECT MAX(at) AS at FROM screens WHERE job_id = ?")
          .get(job.id)?.at !== revision
      )
        return null;

      const screened = this.saveScreen(current, decision);
      if (inputHash !== undefined)
        this.db
          .prepare(
            "INSERT INTO agent_screenings (job_id, input_hash, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
          )
          .run(job.id, inputHash, screened.at);
      return screened;
    });
  }

  private saveScreen(job: Job, decision: ScreenDecision): ScreenedPosting {
    const findings = decision.findings.map((finding) => ({
      ...finding,
      source: finding.source ?? ("rule" as const),
    }));
    const previous = this.db
      .prepare(`
      SELECT gate, result, evidence, source, at FROM screens
      WHERE job_id = ? AND at = (SELECT MAX(at) FROM screens WHERE job_id = ?)
    `)
      .all(
        job.id,
        job.id,
      ) as unknown as (ScreenedPosting["findings"][number] & { at: string })[];
    const status = decision.pending
      ? "new"
      : findings.some(({ result }) => result === "fail")
        ? "parked"
        : job.status === "ready"
          ? "ready"
          : "screened";
    if (status !== job.status)
      this.db
        .prepare(`
        UPDATE jobs SET status = ?, score = 0, score_breakdown = '{}' WHERE id = ?
      `)
        .run(status, job.id);

    let at = previous[0]?.at ?? "";
    if (
      // A newly scheduled review owns its revision, even if its findings
      // match those from an overlapping run.
      decision.pending === "scheduled" ||
      findings.length !== previous.length ||
      findings.some(
        (finding) =>
          !previous.some(
            ({ gate, result, evidence, source }) =>
              gate === finding.gate &&
              result === finding.result &&
              evidence === finding.evidence &&
              source === finding.source,
          ),
      )
    ) {
      at = new Date(
        Math.max(Date.now(), at ? Date.parse(at) + 1 : 0),
      ).toISOString();
      const save = this.db.prepare(`
        INSERT INTO screens (job_id, gate, result, evidence, source, at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const finding of findings)
        save.run(
          job.id,
          finding.gate,
          finding.result,
          finding.evidence,
          finding.source,
          at,
        );
    }
    return { job_id: job.id, status, findings, at };
  }

  rankJobs(
    evaluate: (
      job: Job,
      description: string,
      now: Date,
      findings: ScreenFinding[],
    ) => JobRanking,
  ) {
    return transaction(this.db, () => {
      const now = new Date();
      const rows = this.db
        .prepare(`
        SELECT * FROM jobs WHERE closed_at IS NULL
          AND fingerprint NOT IN (SELECT fingerprint FROM (${dismissedFingerprints}))
          AND NOT ${boardDisabled("jobs")} AND (
          status = 'screened' OR (status = 'ready' AND ${managed})
        ) ORDER BY id
      `)
        .all() as unknown as JobRow[];
      const update = this.db.prepare(`
        UPDATE jobs SET status = 'ready', score = ?, score_breakdown = ?
        WHERE id = ? AND (status <> 'ready' OR score <> ? OR score_breakdown <> ?)
      `);
      // The latest screen's findings, so ranking can weigh its flags.
      const latestFindings = this.db.prepare(`
        SELECT gate, result, evidence, source FROM screens
        WHERE job_id = ? AND at = (SELECT MAX(at) FROM screens WHERE job_id = ?)
        ORDER BY gate
      `);
      for (const row of rows) {
        const { score, score_breakdown } = evaluate(
          unwrapJob(row),
          this.getLatestSnapshot(row.id)?.description ?? "",
          now,
          latestFindings.all(row.id, row.id) as unknown as ScreenFinding[],
        );
        const breakdown = JSON.stringify(score_breakdown);
        update.run(score, breakdown, row.id, score, breakdown);
      }
      const firstRanked = rows[0];
      if (
        firstRanked &&
        !this.db
          .prepare("SELECT 1 FROM events WHERE kind = 'queue.ranked' LIMIT 1")
          .get()
      ) {
        this.event(now.toISOString(), "rank", "queue.ranked", firstRanked.id, {
          ranked: rows.length,
        });
      }
      return { ranked: rows.length };
    });
  }

  previewQueue(caps: ClaimCaps, limit: number, includeDismissed = false) {
    return transaction(
      this.db,
      () => {
        const stopped = this.isStopped();
        const jobs = stopped
          ? []
          : this.eligibleJobs(caps, limit, new Date().toISOString());
        return {
          stopped,
          jobs: jobs.map(unwrapJob),
          ...(includeDismissed && { dismissed: this.listDismissedJobs(limit) }),
        };
      },
      "DEFERRED",
    );
  }

  private listDismissedJobs(limit: number) {
    const rows = this.db
      .prepare(`
      SELECT j.*, d.reason FROM jobs j JOIN (${dismissedFingerprints}) d ON j.id = COALESCE(
        (SELECT id FROM jobs WHERE id = d.job_id AND fingerprint = d.fingerprint),
        (SELECT MIN(id) FROM jobs WHERE fingerprint = d.fingerprint)
      )
      ORDER BY j.score DESC, j.first_seen_at, j.id LIMIT ?
    `)
      .all(limit) as unknown as (JobRow & { reason: string | null })[];
    return rows.map(({ reason, ...job }) => ({
      ...unwrapJob(job),
      status: "dismissed",
      reason,
    }));
  }

  /** CV files recorded on attempts, and whether an application is in flight. */
  cvReferences(): { active: boolean; sha256: Set<string>; paths: Set<string> } {
    const rows = this.db
      .prepare(`
        SELECT released_at, cv_sha256, cv_path, cv_attachment_path FROM attempts
        WHERE released_at IS NULL OR cv_sha256 IS NOT NULL
          OR cv_path IS NOT NULL OR cv_attachment_path IS NOT NULL
      `)
      .all() as {
      released_at: string | null;
      cv_sha256: string | null;
      cv_path: string | null;
      cv_attachment_path: string | null;
    }[];
    const present = (values: (string | null)[]) =>
      values.filter((value): value is string => value !== null);
    return {
      active: rows.some(({ released_at }) => released_at === null),
      sha256: new Set(present(rows.map(({ cv_sha256 }) => cv_sha256))),
      paths: new Set(
        present(
          rows.flatMap(({ cv_path, cv_attachment_path }) => [
            cv_path,
            cv_attachment_path,
          ]),
        ),
      ),
    };
  }

  setupProgress(caps?: ClaimCaps) {
    return transaction(
      this.db,
      () => {
        // setup status can read databases with pending migrations.
        const columns = this.db
          .prepare("SELECT name FROM pragma_table_info('attempts')")
          .all()
          .map(({ name }) => name);
        const liveAttempt = columns.includes("rehearsal")
          ? "rehearsal = 0"
          : "1";
        const reason = columns.includes("record_reason")
          ? "COALESCE(record_reason, reason)"
          : "reason";
        const history = this.db
          .prepare(`
        SELECT (EXISTS (SELECT 1 FROM board_postings) OR EXISTS (
          SELECT 1 FROM events WHERE kind = 'board.fetched'
            AND json_extract(payload, '$.fetched') > 0
        )) AS postings,
        EXISTS (SELECT 1 FROM jobs WHERE ats IN ('manual', 'posting-scout')) AS individual_postings,
        (EXISTS (SELECT 1 FROM events WHERE kind = 'queue.ranked')
          OR EXISTS (SELECT 1 FROM jobs WHERE status = 'ready' AND ${managed})
          OR EXISTS (SELECT 1 FROM attempts)) AS queued,
        EXISTS (SELECT 1 FROM attempts WHERE ${liveAttempt} AND status IN (
          'SUBMITTED', 'SUBMIT_UNCERTAIN', 'ALREADY'
        )) AS first_application
      `)
          .get();
        const stopped = this.isStopped();
        const now = new Date().toISOString();
        const eligible =
          !stopped && caps
            ? Number(
                this.db
                  .prepare(`SELECT count(*) AS count ${readyJobFilter}`)
                  .get(caps.per_company, now)?.count,
              )
            : 0;
        const dailyCapBlocksClaims =
          eligible > 0 &&
          caps?.daily != null &&
          this.dailyUsage(now) >= caps.daily;
        const lastSupervised = this.db
          .prepare(`
          SELECT COALESCE(status, 'reclaimed') AS status, ${reason} AS reason
          FROM attempts WHERE released_at IS NOT NULL AND worker_session IS NULL
          ORDER BY id DESC LIMIT 1
        `)
          .get() as { status: string; reason: string | null } | undefined;
        return {
          boards:
            Boolean(history?.individual_postings) ||
            this.listBoards().some((board) => registeredSpec(board) !== null),
          postings: Boolean(history?.postings || history?.individual_postings),
          first_application: Boolean(history?.first_application),
          queued: Boolean(history?.queued || history?.first_application),
          claimable: dailyCapBlocksClaims ? 0 : eligible,
          dailyCapBlocksClaims,
          lastSupervised,
          stopped,
          rehearsal: this.isRehearsal(),
        };
      },
      "DEFERRED",
    );
  }

  claimableSlots(caps: ClaimCaps, limit: number): number {
    return transaction(
      this.db,
      () => {
        if (this.isStopped()) return 0;
        const now = new Date().toISOString();
        const slots =
          caps.daily == null
            ? limit
            : Math.min(limit, caps.daily - this.dailyUsage(now));
        if (slots <= 0) return 0;
        const row = this.db
          .prepare(`
        WITH candidates AS (
          SELECT j.id, j.score, j.first_seen_at, j.company_norm,
            ${companyUsage} AS company_used,
            row_number() OVER (PARTITION BY j.fingerprint ORDER BY ${queueOrder}) AS duplicate_rank
          ${readyJobFilter}
        ), company_candidates AS (
          SELECT *, row_number() OVER (PARTITION BY company_norm ORDER BY ${queueOrder}) AS company_rank
          FROM candidates WHERE duplicate_rank = 1
        )
        SELECT count(*) AS slots FROM (
          SELECT id FROM company_candidates WHERE company_rank <= ? - company_used LIMIT ?
        )
      `)
          .get(caps.per_company, now, caps.per_company, slots);
        return Number(row?.slots);
      },
      "DEFERRED",
    );
  }

  private eligibleJobs(caps: ClaimCaps, limit: number, now: string): JobRow[] {
    if (caps.daily != null && this.dailyUsage(now) >= caps.daily) return [];
    return this.db
      .prepare(readyJobs)
      .all(caps.per_company, now, limit) as unknown as JobRow[];
  }

  claimNext({
    worker,
    caps,
    worker_session,
    job_id,
  }: ClaimOptions): Claim | null {
    worker = worker.trim();
    if (
      !worker ||
      !Number.isSafeInteger(caps.per_company) ||
      caps.per_company < 0 ||
      (caps.daily != null &&
        (!Number.isSafeInteger(caps.daily) || caps.daily < 0)) ||
      (job_id !== undefined && (!Number.isSafeInteger(job_id) || job_id < 1))
    ) {
      throw new JafError(
        "INVALID_INPUT",
        "Expected a worker name, nonnegative integer caps, and a positive job ID.",
      );
    }

    return transaction(this.db, () => {
      this.requireRunning();
      this.requireWorkerRunning(worker_session);
      const time = new Date();
      this.reclaimStaleWithinTransaction(staleClaimMinutes, time);
      const now = time.toISOString();
      const held = this.heldClaim(worker, worker_session ?? null, job_id, now);
      if (held) return held;
      const row =
        job_id === undefined
          ? this.eligibleJobs(caps, 1, now)[0]
          : this.eligibleJob(caps, job_id, now);
      if (!row) return null;

      const snapshot = this.getLatestSnapshot(row.id);
      const token = randomUUID();
      const rehearsal = this.isRehearsal();
      const inserted = this.db
        .prepare(`
        INSERT INTO attempts (job_id, worker, claim_token, claimed_at, snapshot_id, claim_fingerprint, worker_session, rehearsal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
        .run(
          row.id,
          worker,
          token,
          now,
          snapshot?.id ?? null,
          row.fingerprint,
          worker_session ?? null,
          Number(rehearsal),
        );
      const attemptId = Number(inserted.lastInsertRowid);
      this.db
        .prepare("UPDATE jobs SET status = 'claimed' WHERE id = ?")
        .run(row.id);
      this.db
        .prepare(`
        INSERT INTO company_caps (company_norm, reserved, submitted) VALUES (?, 1, 0)
        ON CONFLICT (company_norm) DO UPDATE SET reserved = reserved + 1
      `)
        .run(row.company_norm);
      this.event(now, worker, "attempt.claimed", attemptId, {
        job_id: row.id,
        ...(rehearsal && { rehearsal }),
        ...(job_id !== undefined && { chosen: true }),
      });

      return {
        attempt_id: attemptId,
        claim_token: token,
        rehearsal,
        resumed: false,
        job: unwrapJob({ ...row, status: "claimed" }),
        snapshot,
      };
    });
  }

  /**
   * The worker's own open attempt that has no click marker, so a lost claim
   * token can be recovered by claiming again. With `jobId`, only an attempt on
   * that job counts. The session must match so supervised workers that share
   * a name never receive each other's tokens.
   */
  private heldClaim(
    worker: string,
    session: string | null,
    jobId: number | undefined,
    now: string,
  ): Claim | null {
    const attempt = this.db
      .prepare(`
      SELECT * FROM attempts
      WHERE worker = ? AND worker_session IS ? AND released_at IS NULL
        AND click_marker_at IS NULL AND status IS NULL
        AND (? IS NULL OR job_id = ?)
      ORDER BY claimed_at DESC, id DESC LIMIT 1
    `)
      .get(worker, session, jobId ?? null, jobId ?? null) as
      | AttemptState
      | undefined;
    if (!attempt) return null;
    const row = this.db
      .prepare("SELECT * FROM jobs WHERE id = ?")
      .get(attempt.job_id) as unknown as JobRow;
    this.event(now, worker, "attempt.claim_resumed", attempt.id, {
      job_id: attempt.job_id,
    });
    return {
      attempt_id: attempt.id,
      claim_token: attempt.claim_token,
      // Effective flag: rehearsal turned on after the claim also applies.
      rehearsal: this.rehearsalAttempt(attempt),
      resumed: true,
      job: unwrapJob(row),
      snapshot:
        attempt.snapshot_id === null
          ? null
          : this.getSnapshot(attempt.snapshot_id),
    };
  }

  /**
   * The chosen job when the shared queue filter and daily cap allow it.
   * Otherwise throws NOT_FOUND or CONFLICT with the first failing check.
   */
  private eligibleJob(caps: ClaimCaps, jobId: number, now: string): JobRow {
    const dailyUsed = this.dailyUsage(now);
    const dailyOpen = caps.daily == null || dailyUsed < caps.daily;
    const row = dailyOpen
      ? (this.db
          .prepare(`SELECT j.* ${readyJobFilter} AND j.id = ?`)
          .get(caps.per_company, now, jobId) as unknown as JobRow | undefined)
      : undefined;
    if (row) return row;

    const facts = this.db
      .prepare(`
      SELECT j.status, j.closed_at IS NOT NULL AS closed,
        j.fingerprint IN (SELECT fingerprint FROM (${dismissedFingerprints})) AS dismissed,
        ${boardDisabled("j")} AS board_disabled,
        (EXISTS (
          SELECT 1 FROM attempts a
          WHERE a.claim_fingerprint = j.fingerprint AND ${protectsDuplicate}
        ) OR EXISTS (
          SELECT 1 FROM jobs other JOIN attempts a ON a.job_id = other.id
          WHERE other.fingerprint = j.fingerprint AND ${protectsDuplicate}
        )) AS duplicate,
        (SELECT MAX(h.until_at) FROM ats_holds h WHERE h.ats = j.ats AND h.until_at > ?) AS hold_until,
        ${companyUsage} AS company_used
      FROM jobs j LEFT JOIN company_caps c ON c.company_norm = j.company_norm
      WHERE j.id = ?
    `)
      .get(now, jobId) as
      | {
          status: string;
          closed: number;
          dismissed: number;
          board_disabled: number;
          duplicate: number;
          hold_until: string | null;
          company_used: number;
        }
      | undefined;
    if (!facts) throw new JafError("NOT_FOUND", `Job ${jobId} not found.`);
    const refusal =
      claimRefusal({
        job_id: jobId,
        status: facts.status,
        closed: Boolean(facts.closed),
        dismissed: Boolean(facts.dismissed),
        board_disabled: Boolean(facts.board_disabled),
        duplicate: Boolean(facts.duplicate),
        hold_until: facts.hold_until,
        company_used: Number(facts.company_used),
        per_company: caps.per_company,
        daily_used: dailyUsed,
        daily: caps.daily ?? null,
      }) ?? notEligible(jobId);
    throw new JafError("CONFLICT", refusal.message, refusal.details);
  }

  markClick(
    attemptId: number,
    formUrl?: string,
    expectedAttachment?: string | null,
    owner?: ClaimOwner,
  ): Attempt {
    return transaction(this.db, () => {
      const attempt = this.requireActiveAttempt(attemptId);
      this.requireOwner(attempt, owner);
      this.requireNoPendingAttachment(attempt);
      this.requireSubmitAllowed(attempt);
      if (attempt.click_marker_at !== null) {
        throw new JafError(
          "CONFLICT",
          "Submit click is already marked for this attempt.",
        );
      }
      this.requireRunning();
      this.requireWorkerRunning(attempt.worker_session);
      if (formUrl !== undefined) this.requireFormUrl(attempt, formUrl);
      if (
        expectedAttachment !== undefined &&
        attempt.cv_attachment_path !== expectedAttachment
      )
        throw new JafError(
          "CONFLICT",
          "The CV attachment changed during submit review.",
        );
      const now = new Date().toISOString();
      const updated = this.db
        .prepare(
          "UPDATE attempts SET click_marker_at = ? WHERE id = ? RETURNING *",
        )
        .get(now, attemptId) as unknown as AttemptState;
      this.event(now, attempt.worker, "attempt.click_marked", attemptId, {
        job_id: attempt.job_id,
      });
      return publicAttempt(updated);
    });
  }

  /**
   * The selector of the uploader container that showed this attempt's
   * uploaded CV, or null (input mode, no attachment, or a legacy row).
   */
  cvAttachmentScope(attemptId: number): string | null {
    const row = this.db
      .prepare("SELECT cv_attachment_scope FROM attempts WHERE id = ?")
      .get(attemptId) as { cv_attachment_scope: string | null } | undefined;
    return row?.cv_attachment_scope ?? null;
  }

  async attachCv<T extends { attachment: CvAttachment | null }>(
    formUrl: string,
    path: string,
    attach: (source: string) => Promise<T>,
    attemptId?: number,
  ): Promise<T & { attempt_id: number }> {
    const file = resolve(path);
    const id = transaction(this.db, () => {
      const id = attemptId ?? this.findFormAttempt(formUrl);
      const attempt = this.requireActiveAttempt(id);
      this.requireNoPendingAttachment(attempt);
      if (attempt.click_marker_at !== null)
        throw new JafError(
          "CONFLICT",
          "Submit was already marked for this attempt.",
        );
      this.requireFormUrl(attempt, formUrl);
      this.db
        .prepare("UPDATE attempts SET cv_attachment_pending = 1 WHERE id = ?")
        .run(id);
      return id;
    });

    const finish = this.db.prepare(`
      UPDATE attempts
      SET cv_attachment_pending = 0, cv_path = ?, cv_sha256 = ?, cv_attachment_path = ?, cv_attachment_mode = ?, cv_attachment_scope = ?
      WHERE id = ? AND released_at IS NULL
    `);
    const clearPending = this.db.prepare(
      "UPDATE attempts SET cv_attachment_pending = 0 WHERE id = ? AND released_at IS NULL",
    );
    let result: T;
    try {
      result = await attach(file);
    } catch (error) {
      clearPending.run(id);
      throw error;
    }
    const { attachment } = result;
    const { changes } = attachment
      ? finish.run(
          file,
          attachment.sha256,
          attachment.path,
          attachment.mode,
          attachment.mode === "uploaded" ? (attachment.scope ?? null) : null,
          id,
        )
      : clearPending.run(id);
    if (changes !== 1)
      throw new JafError(
        "CONFLICT",
        "The attempt was released during CV attachment.",
      );
    return { ...result, attempt_id: id };
  }

  async record(
    attemptId: number,
    input: RecordInput,
    owner?: ClaimOwner,
    holdMinutes = 30,
  ): Promise<Attempt & { warnings?: string[] }> {
    const { reason, ...data } = validate(
      recordSchema,
      input,
      "application record",
    );
    const current = this.requireActiveAttempt(attemptId);
    this.requireOwner(current, owner);
    this.requireRecordable(current, data.status);
    // A form draft is checked against the latest form command's list of
    // unanswered required questions. Without one (an email-only posting, or
    // a worker that never ran a form command) jaf cannot tell.
    const notes =
      data.status === "DRAFTED" &&
      this.rehearsalAttempt(current) &&
      current.form_checked_at === null
        ? [
            "No jaf form inspect, fill, or check ran for this attempt, so jaf could not confirm that every required question was answered.",
          ]
        : [];
    const withNotes = (attempt: Attempt, warnings: string[] = []) =>
      warnings.length || notes.length
        ? { ...attempt, warnings: [...warnings, ...notes] }
        : attempt;
    const cvPath =
      data.cv_path === undefined ? undefined : resolve(data.cv_path);
    const completion: Completion = {
      ...data,
      record_reason: reason,
      cv_path: cvPath,
      screenshot_path:
        data.screenshot_path === undefined
          ? undefined
          : resolve(data.screenshot_path),
      expected_attachment: current.cv_attachment_path,
      rate_limit_hold_minutes: holdMinutes,
    };
    if (current.cv_attachment_path !== null && current.cv_path !== null) {
      if (cvPath !== undefined && cvPath !== current.cv_path)
        throw new JafError(
          "CONFLICT",
          "Use the CV path recorded at attachment or omit --cv-path.",
        );
      const currentHash = await hashFile(current.cv_path).catch(() => null);
      const attempt = this.complete(attemptId, completion, owner);
      return withNotes(
        attempt,
        currentHash === current.cv_sha256
          ? []
          : [
              "The source CV changed or could not be read. The attachment hash was preserved.",
            ],
      );
    }
    if (cvPath !== undefined) {
      try {
        completion.cv_sha256 = await hashFile(cvPath);
      } catch (error) {
        throw new JafError("INVALID_INPUT", "Unable to hash CV file.", {
          path: cvPath,
          code: (error as NodeJS.ErrnoException).code,
        });
      }
    }
    return withNotes(this.complete(attemptId, completion, owner));
  }

  skip(attemptId: number, input: SkipInput, owner?: ClaimOwner): Attempt {
    const { reason, note } = validate(skipSchema, input, "skip reason or note");
    return this.complete(
      attemptId,
      {
        status: "SKIPPED",
        skip_reason: reason,
        evidence: note,
      },
      owner,
    );
  }

  reclaimStale(maxAgeMinutes: number): ReclaimResult {
    if (!Number.isFinite(maxAgeMinutes) || maxAgeMinutes < 0) {
      throw new JafError(
        "INVALID_INPUT",
        "Expected a finite nonnegative claim age in minutes.",
      );
    }

    return transaction(this.db, () =>
      this.reclaimStaleWithinTransaction(maxAgeMinutes, new Date()),
    );
  }

  private reclaimStaleWithinTransaction(maxAgeMinutes: number, now: Date) {
    const threshold = new Date(now.getTime() - maxAgeMinutes * 60_000);
    if (!Number.isFinite(threshold.getTime()))
      return { requeued: [], uncertain: [] };
    const stale = this.db
      .prepare(`
      SELECT a.*, j.company_norm FROM attempts a JOIN jobs j ON j.id = a.job_id
      WHERE a.released_at IS NULL AND a.claimed_at < ?
        AND (a.click_marker_at IS NULL OR a.click_marker_at < ?)
      ORDER BY a.claimed_at, a.id
    `)
      .all(
        threshold.toISOString(),
        threshold.toISOString(),
      ) as unknown as ActiveAttempt[];
    return this.releaseAttempts(stale, now.toISOString());
  }

  markedWorkers(workers: string[], session?: string): string[] {
    return this.db
      .prepare(`
      SELECT DISTINCT worker FROM attempts
      WHERE worker IN (SELECT value FROM json_each(?))
        AND worker_session IS ? AND released_at IS NULL AND click_marker_at IS NOT NULL
    `)
      .all(JSON.stringify(workers), session ?? null)
      .map(({ worker }) => String(worker));
  }

  /** Whether a worker claimed any job at or after the given time. */
  claimedSince(worker: string, since: string): boolean {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM attempts WHERE worker = ? AND claimed_at >= ? LIMIT 1",
        )
        .get(worker, since),
    );
  }

  reclaimWorkers(workers: string[], session?: string): ReclaimResult {
    return transaction(this.db, () => {
      const attempts = this.db
        .prepare(`
        SELECT a.*, j.company_norm FROM attempts a JOIN jobs j ON j.id = a.job_id
        WHERE a.worker IN (SELECT value FROM json_each(?)) AND a.worker_session IS ? AND a.released_at IS NULL
        ORDER BY a.id
      `)
        .all(
          JSON.stringify(workers),
          session ?? null,
        ) as unknown as ActiveAttempt[];
      return this.releaseAttempts(attempts, new Date().toISOString());
    });
  }

  private releaseAttempts(
    attempts: ActiveAttempt[],
    at: string,
  ): ReclaimResult {
    const update = this.db.prepare(
      "UPDATE attempts SET released_at = ?, status = ?, cv_attachment_pending = 0 WHERE id = ?",
    );
    const job = this.db.prepare(`
      UPDATE jobs SET status = ?, score = CASE WHEN ? THEN 0 ELSE score END,
        score_breakdown = CASE WHEN ? THEN '{}' ELSE score_breakdown END
      WHERE id = ?
    `);
    const result: ReclaimResult = { requeued: [], uncertain: [] };

    for (const attempt of attempts) {
      const marked = attempt.click_marker_at !== null;
      update.run(at, marked ? "SUBMIT_UNCERTAIN" : null, attempt.id);
      const rescreen = marked ? 0 : attempt.needs_rescreen;
      job.run(
        marked ? "done" : rescreen ? "new" : "ready",
        rescreen,
        rescreen,
        attempt.job_id,
      );
      this.releaseCap(attempt.company_norm, false);
      this.event(
        at,
        "supervisor",
        marked ? "attempt.submit_uncertain" : "attempt.reclaimed",
        attempt.id,
        { job_id: attempt.job_id },
      );
      (marked ? result.uncertain : result.requeued).push(attempt.id);
    }
    return result;
  }

  refreshAtsHolds(holdMinutes: number): { ats: string; until_at: string }[] {
    const now = new Date();
    const window = holdMinutes * 60_000;
    const cutoff = workerCutoff(now, holdMinutes);
    return transaction(this.db, () => {
      const blocked = this.db
        .prepare(`
        SELECT j.ats, a.released_at, a.reason, a.confirmation_text, a.ats_rate_limited
        FROM attempts a JOIN jobs j ON j.id = a.job_id
        WHERE a.status = 'BLOCKED' AND a.released_at > ?
        ORDER BY a.released_at DESC
      `)
        .all(cutoff) as {
        ats: string;
        released_at: string;
        reason: string | null;
        confirmation_text: string | null;
        ats_rate_limited: number;
      }[];
      const holds = new Map<string, string>();
      for (const attempt of blocked) {
        if (
          holds.has(attempt.ats) ||
          (!attempt.ats_rate_limited &&
            !rateLimitReason.test(attempt.reason ?? "") &&
            !rateLimitReason.test(attempt.confirmation_text ?? ""))
        )
          continue;
        holds.set(
          attempt.ats,
          new Date(Date.parse(attempt.released_at) + window).toISOString(),
        );
      }
      this.db.exec("DELETE FROM ats_holds");
      const insert = this.db.prepare(
        "INSERT INTO ats_holds (ats, until_at) VALUES (?, ?)",
      );
      return [...holds].map(([ats, until_at]) => {
        insert.run(ats, until_at);
        return { ats, until_at };
      });
    });
  }

  requeueAwaitingCode(delayMinutes: number, maxRetries = 2) {
    const now = new Date();
    const cutoff = workerCutoff(now, delayMinutes);
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 0)
      throw new JafError(
        "INVALID_INPUT",
        "Expected a nonnegative integer verification retry limit.",
      );
    return transaction(this.db, () => {
      const result = {
        requeued: [] as number[],
        uncertain: [] as number[],
        needs_user: [] as number[],
      };
      const at = now.toISOString();
      const expired = this.db
        .prepare(`
        UPDATE attempts SET status = 'SUBMIT_UNCERTAIN'
        WHERE status = 'AWAITING_CODE' AND released_at <= ? AND click_marker_at IS NOT NULL
        RETURNING id, job_id
      `)
        .all(cutoff) as { id: number; job_id: number }[];
      for (const { id, job_id } of expired) {
        this.event(at, "supervisor", "attempt.submit_uncertain", id, {
          job_id,
          reason: "verification_timeout",
        });
        result.uncertain.push(id);
      }
      const attempts = this.db
        .prepare(`
        SELECT a.id, a.job_id, a.needs_rescreen, j.closed_at, (
          SELECT count(*) FROM attempts earlier WHERE earlier.job_id = a.job_id
            AND earlier.id < a.id AND earlier.status = 'AWAITING_CODE'
            AND earlier.click_marker_at IS NULL
        ) AS prior_attempts
        FROM attempts a JOIN jobs j ON j.id = a.job_id
        WHERE a.status = 'AWAITING_CODE' AND a.released_at <= ?
          AND a.click_marker_at IS NULL AND j.status = 'done'
          AND NOT EXISTS (SELECT 1 FROM attempts newer WHERE newer.job_id = j.id AND newer.id > a.id)
        ORDER BY a.id
      `)
        .all(cutoff) as {
        id: number;
        job_id: number;
        needs_rescreen: number;
        closed_at: string | null;
        prior_attempts: number;
      }[];
      const ready = this.db.prepare(`
        UPDATE jobs SET status = ?, score = CASE WHEN ? THEN 0 ELSE score END,
          score_breakdown = CASE WHEN ? THEN '{}' ELSE score_breakdown END
        WHERE id = ?
      `);
      const exhausted = this.db.prepare(
        "UPDATE attempts SET status = 'NEEDS_USER', record_reason = ? WHERE id = ?",
      );
      for (const {
        id,
        job_id,
        needs_rescreen,
        closed_at,
        prior_attempts,
      } of attempts) {
        if (prior_attempts >= maxRetries) {
          exhausted.run(
            "Verification still needs the candidate after automatic retries were exhausted.",
            id,
          );
          this.event(at, "supervisor", "attempt.code_retry_exhausted", id, {
            job_id,
          });
          result.needs_user.push(id);
        } else if (closed_at === null) {
          ready.run(
            needs_rescreen ? "new" : "ready",
            needs_rescreen,
            needs_rescreen,
            job_id,
          );
          this.event(at, "supervisor", "attempt.code_retry_queued", id, {
            job_id,
          });
          result.requeued.push(id);
        }
      }
      return result;
    });
  }

  setStopped(stopped: boolean): void {
    transaction(this.db, () => {
      if (stopped) closeSync(openSync(this.workspace.stop, "a", 0o600));
      else rmSync(this.workspace.stop, { force: true });
    });
  }

  /** Toggle the rehearsal marker. Turning it off re-queues rehearsal drafts. */
  setRehearsal(
    on: boolean,
    /** Runs inside the write transaction, serialized with supervisor registration. */
    guard?: () => void,
  ): { rehearsal: boolean; requeued_jobs: number[] } {
    return transaction(this.db, () => {
      guard?.();
      if (on) {
        closeSync(openSync(this.workspace.rehearsal, "a", 0o600));
        return { rehearsal: true, requeued_jobs: [] };
      }
      rmSync(this.workspace.rehearsal, { force: true });
      return {
        rehearsal: false,
        requeued_jobs: this.requeueRehearsalDrafts(new Date().toISOString()),
      };
    });
  }

  rehearsalStatus(): { rehearsal: boolean; active_rehearsal_attempts: number } {
    return transaction(
      this.db,
      () => ({
        rehearsal: this.isRehearsal(),
        active_rehearsal_attempts: Number(
          this.db
            .prepare(
              "SELECT count(*) AS count FROM attempts WHERE released_at IS NULL AND rehearsal = 1",
            )
            .get()?.count,
        ),
      }),
      "DEFERRED",
    );
  }

  /** Refuse a submit click on a rehearsal attempt or while rehearsal is on. */
  assertSubmitAllowed(attemptId: number): void {
    this.requireSubmitAllowed(this.requireActiveAttempt(attemptId));
  }

  timing(mode: TimingMode = "all", since: string | null = null): TimingReport {
    if (since !== null && !Number.isFinite(Date.parse(since)))
      throw new JafError("INVALID_INPUT", "Expected an ISO timestamp.");
    const start = since === null ? null : new Date(since).toISOString();
    const rows = this.db
      .prepare(`
      SELECT status, claimed_at, released_at FROM attempts
      WHERE (? IS NULL OR claimed_at >= ?)
        AND (? = 'all' OR rehearsal = (? = 'rehearsal'))
      ORDER BY id
    `)
      .all(start, start, mode, mode) as unknown as TimingAttempt[];
    return timingReport(rows, mode, start);
  }

  private requeueRehearsalDrafts(at: string): number[] {
    const drafts = this.db
      .prepare(`
      SELECT a.id, a.job_id, a.needs_rescreen
      FROM attempts a JOIN jobs j ON j.id = a.job_id
      WHERE a.rehearsal = 1 AND a.status = 'DRAFTED' AND a.click_marker_at IS NULL
        AND j.status = 'done' AND j.closed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM attempts newer WHERE newer.job_id = j.id AND newer.id > a.id)
      ORDER BY a.id
    `)
      .all() as { id: number; job_id: number; needs_rescreen: number }[];
    const ready = this.db.prepare(`
      UPDATE jobs SET status = ?, score = CASE WHEN ? THEN 0 ELSE score END,
        score_breakdown = CASE WHEN ? THEN '{}' ELSE score_breakdown END
      WHERE id = ?
    `);
    for (const { id, job_id, needs_rescreen } of drafts) {
      ready.run(
        needs_rescreen ? "new" : "ready",
        needs_rescreen,
        needs_rescreen,
        job_id,
      );
      this.event(at, "rehearse", "attempt.rehearsal_requeued", id, { job_id });
    }
    return drafts.map(({ job_id }) => job_id);
  }

  stats(by?: StatsGroup): StatsRow[] {
    const groups = {
      status: "COALESCE(a.status, 'claimed')",
      ats: "j.ats",
      day: "substr(COALESCE(a.submitted_at, a.released_at, a.claimed_at), 1, 10)",
      reason: "COALESCE(a.record_reason, a.reason)",
      company: "j.company_norm",
    } as const;
    const key = by === undefined ? "NULL" : groups[by];
    return this.db
      .prepare(`
      SELECT ${key} AS key, COALESCE(a.status, 'claimed') AS status, count(*) AS count
      FROM attempts a JOIN jobs j ON j.id = a.job_id
      WHERE a.released_at IS NULL OR a.status IS NOT NULL
      GROUP BY key, a.status ORDER BY key, status
    `)
      .all() as unknown as StatsRow[];
  }

  statsReport(by?: StatsGroup) {
    return transaction(
      this.db,
      () => {
        const reasons = this.stats("reason");
        const summary = {
          submitted: 0,
          uncertain: 0,
          needs_user_review: 0,
          skipped_by_reason: {} as Record<string, number>,
          blocked: 0,
        };
        for (const { key, status, count } of reasons) {
          if (status === "SUBMITTED") summary.submitted += count;
          if (status === "SUBMIT_UNCERTAIN") summary.uncertain += count;
          if (
            status === "SUBMIT_UNCERTAIN" ||
            status === "NEEDS_USER" ||
            status === "MANUAL"
          )
            summary.needs_user_review += count;
          if (status === "SKIPPED")
            summary.skipped_by_reason[key ?? "UNKNOWN"] = count;
          if (status === "BLOCKED") summary.blocked += count;
        }
        return { rows: by === "reason" ? reasons : this.stats(by), summary };
      },
      "DEFERRED",
    );
  }

  private complete(
    attemptId: number,
    data: Completion,
    owner?: ClaimOwner,
  ): Attempt {
    return transaction(this.db, () => {
      const attempt = this.requireActiveAttempt(attemptId);
      this.requireOwner(attempt, owner);
      this.requireRecordable(attempt, data.status);
      if (
        data.expected_attachment !== undefined &&
        attempt.cv_attachment_path !== data.expected_attachment
      )
        throw new JafError(
          "CONFLICT",
          "The CV attachment changed during recording. Run jaf record again.",
        );
      const at = new Date().toISOString();
      const submitted = data.status === "SUBMITTED";
      const rehearsal = this.rehearsalAttempt(attempt);
      const rateLimited =
        data.status === "BLOCKED" &&
        (rateLimitReason.test(data.evidence) ||
          rateLimitReason.test(data.record_reason ?? ""));
      const recordReason =
        data.record_reason === undefined
          ? null
          : confirmationEvidence(data.record_reason);
      const updated = this.db
        .prepare(`
        UPDATE attempts
        SET released_at = ?, status = ?, reason = ?, record_reason = ?, cv_variant = ?, cv_path = ?, cv_sha256 = ?,
          confirmation_text = ?, confirmation_url = ?, screenshot_path = ?, submitted_at = ?, ats_rate_limited = ?,
          rehearsal = ?
        WHERE id = ?
        RETURNING *
      `)
        .get(
          at,
          data.status,
          data.skip_reason ?? null,
          recordReason,
          data.cv_variant ?? null,
          data.cv_path ?? attempt.cv_path,
          data.cv_sha256 ?? attempt.cv_sha256,
          confirmationEvidence(data.evidence),
          data.confirmation_url
            ? (URL.parse(scrubText(data.confirmation_url))?.href ?? null)
            : null,
          data.screenshot_path ?? null,
          submitted ? at : null,
          Number(rateLimited),
          Number(rehearsal),
          attemptId,
        ) as unknown as AttemptState;

      if (data.answers?.length) {
        const insert = this.db.prepare(`
          INSERT INTO answers (attempt_id, ord, question, answer, field_type) VALUES (?, ?, ?, ?, ?)
        `);
        for (const [ord, input] of data.answers.entries()) {
          const answer = scrubAnswer(input);
          insert.run(
            attemptId,
            ord,
            answer.question,
            JSON.stringify(answer.answer),
            answer.field_type,
          );
        }
      }
      this.db
        .prepare("UPDATE jobs SET status = 'done' WHERE id = ?")
        .run(attempt.job_id);
      this.releaseCap(attempt.company_norm, submitted);
      if (rateLimited) {
        const minutes = data.rate_limit_hold_minutes ?? 30;
        if (minutes > 0) {
          const until = new Date(
            Date.parse(at) + minutes * 60_000,
          ).toISOString();
          this.db
            .prepare(`
            INSERT INTO ats_holds (ats, until_at) SELECT ats, ? FROM jobs WHERE id = ?
            ON CONFLICT (ats) DO UPDATE SET until_at = MAX(ats_holds.until_at, excluded.until_at)
          `)
            .run(until, attempt.job_id);
        }
      }
      this.event(at, attempt.worker, "attempt.recorded", attemptId, {
        job_id: attempt.job_id,
        status: data.status,
        reason: recordReason ?? data.skip_reason ?? null,
        ...(rehearsal && { rehearsal }),
      });
      // Rehearsal ended while this attempt was in flight.
      if (rehearsal && !this.isRehearsal()) this.requeueRehearsalDrafts(at);
      return publicAttempt(updated);
    });
  }

  private dailyUsage(now: string): number {
    const today = `${now.slice(0, 10)}T00:00:00.000Z`;
    const row = this.db
      .prepare(`
      SELECT (SELECT count(*) FROM attempts WHERE released_at IS NULL)
        + (SELECT count(*) FROM attempts a WHERE ${possibleSubmission}
          AND COALESCE(a.submitted_at, a.click_marker_at, a.released_at) >= ?) AS used
    `)
      .get(today);
    return Number(row?.used);
  }

  setWorkerDrain(session: string | null): void {
    transaction(this.db, () => {
      const path = join(this.workspace.logs, "workers.drain");
      if (session === null) rmSync(path, { force: true });
      else writeFileSync(path, session, { mode: 0o600 });
    });
  }

  private requireWorkerRunning(session?: string | null): void {
    if (!session) return;
    let draining: string;
    try {
      draining = readFileSync(
        join(this.workspace.logs, "workers.drain"),
        "utf8",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (draining === session)
      throw new JafError("STOPPED", "The worker supervisor is draining.");
  }

  private isRehearsal(): boolean {
    return Boolean(
      lstatSync(this.workspace.rehearsal, { throwIfNoEntry: false }),
    );
  }

  /** Attempts claimed or finished in rehearsal, unless a real click was already marked. */
  private rehearsalAttempt(attempt: AttemptState): boolean {
    return (
      attempt.click_marker_at === null &&
      (Boolean(attempt.rehearsal) || this.isRehearsal())
    );
  }

  private requireSubmitAllowed(attempt: AttemptState): void {
    if (attempt.rehearsal || this.isRehearsal())
      throw new JafError("REHEARSAL", rehearsalRefusal);
  }

  private isStopped(): boolean {
    return Boolean(lstatSync(this.workspace.stop, { throwIfNoEntry: false }));
  }

  private requireRunning(): void {
    if (this.isStopped()) {
      throw new JafError(
        "STOPPED",
        "Workspace is stopped. Run jaf resume to continue.",
      );
    }
  }

  private requireOwner(attempt: AttemptState, owner?: ClaimOwner): void {
    const matches =
      owner?.claim_token !== undefined
        ? owner.claim_token === attempt.claim_token
        : owner?.worker === attempt.worker;
    if (!matches)
      throw new JafError(
        "CONFLICT",
        "Attempt ownership does not match. Supply its claim token or worker name.",
      );
  }

  private requireActiveAttempt(attemptId: number): ActiveAttempt {
    const row = this.db
      .prepare(`
      SELECT a.*, j.company_norm FROM attempts a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?
    `)
      .get(attemptId) as ActiveAttempt | undefined;
    if (!row) throw new JafError("NOT_FOUND", "Attempt does not exist.");
    if (row.released_at !== null)
      throw new JafError("CONFLICT", "Attempt has already been released.");
    return row;
  }

  /**
   * Stores the required questions a form command found unanswered on the
   * worker's active, unmarked attempt whose posting or application URL is
   * the tab URL, under that URL. Returns the attempt id, or null when no
   * single attempt matches (a form outside any claim, an unrelated page).
   * The caller skips pages without any form control.
   */
  recordFormCompleteness(
    worker: string,
    formUrl: string,
    unanswered: readonly RequiredQuestion[],
  ): number | null {
    const current = withoutFragment(formUrl);
    if (current === undefined) return null;
    return transaction(this.db, () => {
      const rows = this.db
        .prepare(`
        SELECT a.id, a.required_unanswered, j.url, j.apply_url
        FROM attempts a JOIN jobs j ON j.id = a.job_id
        WHERE a.released_at IS NULL AND a.click_marker_at IS NULL AND a.worker = ?
      `)
        .all(worker) as {
        id: number;
        required_unanswered: string | null;
        url: string;
        apply_url: string | null;
      }[];
      const matching = rows.filter(({ url, apply_url }) =>
        [url, apply_url].some(
          (candidate) => withoutFragment(candidate) === current,
        ),
      );
      const [match] = matching;
      if (!match || matching.length !== 1) return null;
      let lists: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(match.required_unanswered ?? "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          lists = Object.fromEntries(
            Object.entries(parsed).filter(([, list]) => Array.isArray(list)),
          );
      } catch {
        // An unreadable list is replaced by this check.
      }
      lists[current] = unanswered.map(({ kind, label, selector }) => ({
        kind,
        label: scrubText(label),
        selector,
      }));
      this.db
        .prepare(
          "UPDATE attempts SET required_unanswered = ?, form_checked_at = ? WHERE id = ?",
        )
        .run(JSON.stringify(lists), new Date().toISOString(), match.id);
      return match.id;
    });
  }

  private findFormAttempt(formUrl: string): number {
    const current = withoutFragment(formUrl);
    const rows = this.db
      .prepare(`
      SELECT a.id, j.url, j.apply_url FROM attempts a JOIN jobs j ON j.id = a.job_id
      WHERE a.released_at IS NULL AND a.click_marker_at IS NULL
    `)
      .all() as { id: number; url: string; apply_url: string | null }[];
    const matches = rows.filter(
      ({ url, apply_url }) =>
        current &&
        [url, apply_url].some(
          (candidate) => withoutFragment(candidate) === current,
        ),
    );
    const [match] = matches;
    if (!match || matches.length !== 1)
      throw new JafError(
        "CONFLICT",
        "Expected one active attempt matching the tab URL. Use jaf form attach --attempt <id> to disambiguate.",
      );
    return match.id;
  }

  private requireFormUrl(
    attempt: Pick<Attempt, "job_id">,
    formUrl: string,
  ): void {
    const current = withoutFragment(formUrl);
    const job = this.getJob(attempt.job_id);
    if (
      !current ||
      !job ||
      ![job.url, job.apply_url].some(
        (candidate) => withoutFragment(candidate) === current,
      )
    )
      throw new JafError(
        "CONFLICT",
        "The tab URL must match the claimed posting or application URL.",
      );
  }

  private requireNoPendingAttachment(attempt: AttemptState): void {
    if (attempt.cv_attachment_pending)
      throw new JafError(
        "CONFLICT",
        "A CV attachment is in progress for this attempt.",
      );
  }

  private requireRecordable(
    attempt: AttemptState,
    status: OutcomeStatus,
  ): void {
    if (submissionOutcomes.has(status) && this.rehearsalAttempt(attempt))
      throw new JafError("REHEARSAL", rehearsalRefusal);
    if (status === "DRAFTED" && this.rehearsalAttempt(attempt)) {
      const unanswered = requiredUnanswered(attempt);
      if (unanswered.length)
        throw new JafError(
          "CONFLICT",
          "The latest form check of this attempt lists required questions without an answer. Use jaf form fill to answer the listed fields or re-select their choices, then run jaf form check again. For fields that need the candidate, record NEEDS_USER naming them.",
          { required_unanswered: unanswered },
        );
    }
    if (attempt.click_marker_at !== null && !postClickOutcomes.has(status)) {
      throw new JafError(
        "CONFLICT",
        "Submit was already marked. Inspect the application and record SUBMIT_UNCERTAIN if the outcome is unclear.",
      );
    }
    this.requireNoPendingAttachment(attempt);
  }

  private releaseCap(company: string, submitted: boolean): void {
    const result = this.db
      .prepare(`
      UPDATE company_caps SET reserved = reserved - 1, submitted = submitted + ?
      WHERE company_norm = ? AND reserved > 0
    `)
      .run(Number(submitted), company);
    if (result.changes !== 1)
      throw new JafError("DATABASE", "Attempt has no company cap reservation.");
  }

  private event(
    at: string,
    actor: string,
    kind: string,
    ref: number,
    payload: JsonValue,
  ): void {
    this.db
      .prepare(
        "INSERT INTO events (at, actor, kind, ref, payload) VALUES (?, ?, ?, ?, ?)",
      )
      .run(at, actor, kind, String(ref), JSON.stringify(payload));
  }
}
