import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  createReadStream,
  lstatSync,
  openSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import {
  boardFromRow,
  type RegistryBoard,
  registeredSpec,
} from "../registry/schema.js";
import { validate } from "../validation.js";
import { checkDatabase, openDatabase, transaction } from "./database.js";
import {
  type AddJobInput,
  type Answer,
  type AnswerInput,
  type Attempt,
  addJobSchema,
  type Board,
  type Claim,
  type ClaimCaps,
  type ClaimOptions,
  type DiscoveredJob,
  type Job,
  type JobRanking,
  type JobSnapshot,
  type JsonValue,
  normalizeIdentity,
  type OutcomeStatus,
  type ReclaimResult,
  type RecordInput,
  recordSchema,
  type ScreenFinding,
  type SkipInput,
  type SkipReason,
  type StatsGroup,
  type StatsRow,
  skipSchema,
} from "./types.js";

export * from "./types.js";

type JobRow = Omit<Job, "score_breakdown"> & { score_breakdown: string };
type ActiveAttempt = Attempt & { company_norm: string };

interface Completion {
  status: OutcomeStatus;
  reason?: SkipReason;
  evidence: string;
  answers?: AnswerInput[];
  cv_variant?: string | undefined;
  cv_path?: string | undefined;
  cv_sha256?: string;
  confirmation_url?: string | undefined;
  screenshot_path?: string | undefined;
}

function unwrapJob(row: JobRow): Job {
  return { ...row, score_breakdown: JSON.parse(row.score_breakdown) };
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

const managed = "EXISTS (SELECT 1 FROM screens WHERE job_id = jobs.id)";
const rateLimitReason =
  /(?:\b429\b|\brate[ _-]+limit(?:ed|ing)?\b|\btoo many requests\b)/i;
const readyJobs = `
  SELECT j.* FROM jobs j
  LEFT JOIN company_caps c ON c.company_norm = j.company_norm
  WHERE j.status = 'ready' AND j.closed_at IS NULL
    AND COALESCE(c.reserved + c.submitted, 0) < ?
    AND NOT EXISTS (SELECT 1 FROM ats_holds h WHERE h.ats = j.ats AND h.until_at > ?)
    AND NOT EXISTS (
      SELECT 1 FROM jobs other JOIN attempts a ON a.job_id = other.id
      WHERE other.fingerprint = j.fingerprint
        AND (a.released_at IS NULL OR a.status IN ('SUBMITTED', 'SUBMIT_UNCERTAIN'))
    )
  ORDER BY j.score DESC, j.first_seen_at ASC, j.id ASC
  LIMIT ?
`;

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

  close(): void {
    this.db.close();
  }

  addJob(input: AddJobInput): { job: Job; snapshot: JobSnapshot | null } {
    const { board, job, snapshot } = validate(addJobSchema, input, "job");
    const company = normalizeIdentity(board.company);
    const title = normalizeIdentity(job.title);
    const fingerprint = JSON.stringify([company, title]);
    const now = new Date().toISOString();

    return transaction(this.db, () => {
      this.db
        .prepare(`
        INSERT INTO boards (ats, slug, company, url, added_by)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT (ats, slug) DO NOTHING
      `)
        .run(board.ats, board.slug, board.company, board.url, board.added_by);

      const savedBoard = this.db
        .prepare("SELECT id, company FROM boards WHERE ats = ? AND slug = ?")
        .get(board.ats, board.slug) as { id: number; company: string };
      if (normalizeIdentity(savedBoard.company) !== company) {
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
    });
  }

  listBoards(ats?: string): Board[] {
    return this.db
      .prepare(
        "SELECT * FROM boards WHERE (? IS NULL OR ats = ?) ORDER BY ats, slug",
      )
      .all(ats ?? null, ats ?? null) as unknown as Board[];
  }

  getBoard(ats: string, slug: string): Board | null {
    return (
      (this.db
        .prepare("SELECT * FROM boards WHERE ats = ? AND slug = ?")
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
          normalizeIdentity(previous.company) !==
          normalizeIdentity(board.company)
        ) {
          throw new JafError(
            "CONFLICT",
            "Board already belongs to a different company.",
          );
        }
        if (previous.url === board.url) return previous;
        // A board seeded through jobs add may have an arbitrary URL.
        if (registeredSpec(previous))
          throw new JafError(
            "CONFLICT",
            "Board is already registered in a different region.",
          );
        this.db
          .prepare("UPDATE boards SET url = ? WHERE id = ?")
          .run(board.url, previous.id);
        this.event(now, board.added_by, "board.registered", previous.id, {
          ats: board.ats,
        });
        return { ...previous, url: board.url };
      }

      const saved = this.db
        .prepare(`
        INSERT INTO boards (ats, slug, company, url, added_by)
        VALUES (?, ?, ?, ?, ?) RETURNING *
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
      const company = normalizeIdentity(board.company);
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
      const invalidate = this.db.prepare(`
        UPDATE jobs SET status = 'new', score = 0, score_breakdown = '{}'
        WHERE id = ? AND status IN ('screened', 'ready', 'parked') AND ${managed}
      `);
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
          JSON.stringify([company, title]),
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
        )
          invalidate.run(id);
      }

      const missing = this.db
        .prepare(`
        DELETE FROM board_postings WHERE board_id = ?
          AND job_id NOT IN (SELECT value FROM json_each(?))
        RETURNING job_id
      `)
        .all(board.id, JSON.stringify(seen));
      const closed = this.db
        .prepare(`
        UPDATE jobs SET closed_at = ? WHERE closed_at IS NULL
          AND id IN (SELECT value FROM json_each(?))
          AND NOT EXISTS (SELECT 1 FROM board_postings WHERE job_id = jobs.id)
      `)
        .run(now, JSON.stringify(missing.map(({ job_id }) => job_id))).changes;
      this.db
        .prepare("UPDATE boards SET last_fetched_at = ? WHERE id = ?")
        .run(now, board.id);
      const result = {
        fetched: jobs.length,
        added,
        refreshed: seen.length - added,
        closed: Number(closed),
        snapshots,
      };
      this.event(now, "discover", "board.fetched", board.id, result);
      return result;
    });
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
    return (row as Attempt | undefined) ?? null;
  }

  getAnswers(attemptId: number): Answer[] {
    const rows = this.db
      .prepare("SELECT * FROM answers WHERE attempt_id = ? ORDER BY ord")
      .all(attemptId) as (Omit<Answer, "answer"> & { answer: string })[];
    return rows.map((row) => ({ ...row, answer: JSON.parse(row.answer) }));
  }

  screenJobs(evaluate: (job: Job, description: string) => ScreenFinding[]) {
    return transaction(this.db, () => {
      const now = Date.now();
      const rows = this.db
        .prepare(`
        SELECT * FROM jobs
        WHERE status IN ('new', 'screened')
          OR (status IN ('ready', 'parked') AND ${managed})
        ORDER BY id
      `)
        .all() as unknown as JobRow[];
      const latest = this.db.prepare(`
        SELECT gate, result, evidence, at FROM screens
        WHERE job_id = ? AND at = (SELECT MAX(at) FROM screens WHERE job_id = ?)
        ORDER BY gate
      `);
      const save = this.db.prepare(`
        INSERT INTO screens (job_id, gate, result, evidence, at) VALUES (?, ?, ?, ?, ?)
      `);
      const update = this.db.prepare(`
        UPDATE jobs SET status = ?, score = 0, score_breakdown = '{}' WHERE id = ?
      `);
      let screened = 0;
      const parked: { job_id: number; findings: ScreenFinding[] }[] = [];
      for (const row of rows) {
        const findings = evaluate(
          unwrapJob(row),
          this.getLatestSnapshot(row.id)?.description ?? "",
        );
        const previous = latest.all(
          row.id,
          row.id,
        ) as unknown as (ScreenFinding & {
          at: string;
        })[];
        const status = findings.some(({ result }) => result === "fail")
          ? "parked"
          : row.status === "ready"
            ? "ready"
            : "screened";
        if (status !== row.status) update.run(status, row.id);
        if (
          findings.length !== previous.length ||
          findings.some(
            (finding) =>
              !previous.some(
                ({ gate, result, evidence }) =>
                  gate === finding.gate &&
                  result === finding.result &&
                  evidence === finding.evidence,
              ),
          )
        ) {
          const at = new Date(
            Math.max(now, previous[0] ? Date.parse(previous[0].at) + 1 : now),
          ).toISOString();
          for (const finding of findings)
            save.run(
              row.id,
              finding.gate,
              finding.result,
              finding.evidence,
              at,
            );
        }
        if (status === "parked") parked.push({ job_id: row.id, findings });
        else screened++;
      }
      return { screened, parked };
    });
  }

  rankJobs(evaluate: (job: Job, description: string, now: Date) => JobRanking) {
    return transaction(this.db, () => {
      const now = new Date();
      const rows = this.db
        .prepare(`
        SELECT * FROM jobs WHERE closed_at IS NULL AND (
          status = 'screened' OR (status = 'ready' AND ${managed})
        ) ORDER BY id
      `)
        .all() as unknown as JobRow[];
      const update = this.db.prepare(`
        UPDATE jobs SET status = 'ready', score = ?, score_breakdown = ?
        WHERE id = ? AND (status <> 'ready' OR score <> ? OR score_breakdown <> ?)
      `);
      for (const row of rows) {
        const { score, score_breakdown } = evaluate(
          unwrapJob(row),
          this.getLatestSnapshot(row.id)?.description ?? "",
          now,
        );
        const breakdown = JSON.stringify(score_breakdown);
        update.run(score, breakdown, row.id, score, breakdown);
      }
      return { ranked: rows.length };
    });
  }

  previewQueue(caps: ClaimCaps, limit: number) {
    return transaction(this.db, () => {
      const stopped = this.isStopped();
      const jobs = stopped
        ? []
        : this.eligibleJobs(caps, limit, new Date().toISOString());
      return { stopped, jobs: jobs.map(unwrapJob) };
    });
  }

  private eligibleJobs(caps: ClaimCaps, limit: number, now: string): JobRow[] {
    if (caps.daily != null && this.dailyUsage(now) >= caps.daily) return [];
    return this.db
      .prepare(readyJobs)
      .all(caps.per_company, now, limit) as unknown as JobRow[];
  }

  claimNext({ worker, caps }: ClaimOptions): Claim | null {
    worker = worker.trim();
    if (
      !worker ||
      !Number.isSafeInteger(caps.per_company) ||
      caps.per_company < 0 ||
      (caps.daily != null &&
        (!Number.isSafeInteger(caps.daily) || caps.daily < 0))
    ) {
      throw new JafError(
        "INVALID_INPUT",
        "Expected a worker name and nonnegative integer caps.",
      );
    }

    return transaction(this.db, () => {
      this.requireRunning();
      const now = new Date().toISOString();
      const [row] = this.eligibleJobs(caps, 1, now);
      if (!row) return null;

      const snapshot = this.getLatestSnapshot(row.id);
      const token = randomUUID();
      const inserted = this.db
        .prepare(`
        INSERT INTO attempts (job_id, worker, claim_token, claimed_at, snapshot_id)
        VALUES (?, ?, ?, ?, ?)
      `)
        .run(row.id, worker, token, now, snapshot?.id ?? null);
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
      this.event(now, worker, "attempt.claimed", attemptId, { job_id: row.id });

      return {
        job: unwrapJob({ ...row, status: "claimed" }),
        snapshot,
        attempt_id: attemptId,
        claim_token: token,
      };
    });
  }

  markClick(attemptId: number, formUrl?: string): Attempt {
    return transaction(this.db, () => {
      const { company_norm: _, ...attempt } =
        this.requireActiveAttempt(attemptId);
      if (attempt.click_marker_at !== null) {
        throw new JafError(
          "CONFLICT",
          "Submit click is already marked for this attempt.",
        );
      }
      this.requireRunning();
      if (formUrl !== undefined) {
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
      const now = new Date().toISOString();
      this.db
        .prepare("UPDATE attempts SET click_marker_at = ? WHERE id = ?")
        .run(now, attemptId);
      this.event(now, attempt.worker, "attempt.click_marked", attemptId, {
        job_id: attempt.job_id,
      });
      return { ...attempt, click_marker_at: now };
    });
  }

  async record(attemptId: number, input: RecordInput): Promise<Attempt> {
    const data = validate(recordSchema, input, "application record");
    const cvPath =
      data.cv_path === undefined ? undefined : resolve(data.cv_path);
    const screenshotPath =
      data.screenshot_path === undefined
        ? undefined
        : resolve(data.screenshot_path);
    const completion: Completion = {
      ...data,
      cv_path: cvPath,
      screenshot_path: screenshotPath,
    };
    if (cvPath !== undefined) {
      try {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(cvPath)) hash.update(chunk);
        completion.cv_sha256 = hash.digest("hex");
      } catch (error) {
        throw new JafError("INVALID_INPUT", "Unable to hash CV file.", {
          path: cvPath,
          code: (error as NodeJS.ErrnoException).code,
        });
      }
    }
    return this.complete(attemptId, completion);
  }

  skip(attemptId: number, input: SkipInput): Attempt {
    const { reason, note } = validate(skipSchema, input, "skip reason or note");
    return this.complete(attemptId, {
      status: "SKIPPED",
      reason,
      evidence: note,
    });
  }

  reclaimStale(maxAgeMinutes: number): ReclaimResult {
    if (!Number.isFinite(maxAgeMinutes) || maxAgeMinutes < 0) {
      throw new JafError(
        "INVALID_INPUT",
        "Expected a finite nonnegative claim age in minutes.",
      );
    }

    return transaction(this.db, () => {
      const now = new Date();
      const at = now.toISOString();
      const threshold = new Date(now.getTime() - maxAgeMinutes * 60_000);
      if (!Number.isFinite(threshold.getTime()))
        return { requeued: [], uncertain: [] };
      const cutoff = threshold.toISOString();
      const stale = this.db
        .prepare(`
        SELECT a.*, j.company_norm FROM attempts a JOIN jobs j ON j.id = a.job_id
        WHERE a.released_at IS NULL AND a.claimed_at < ? ORDER BY a.claimed_at, a.id
      `)
        .all(cutoff) as unknown as ActiveAttempt[];
      const update = this.db.prepare(
        "UPDATE attempts SET released_at = ?, status = ? WHERE id = ?",
      );
      const job = this.db.prepare(`
        UPDATE jobs SET status = CASE WHEN ? THEN 'done' WHEN ${managed} THEN 'new' ELSE 'ready' END
        WHERE id = ?
      `);
      const result: ReclaimResult = { requeued: [], uncertain: [] };

      for (const attempt of stale) {
        const marked = attempt.click_marker_at !== null;
        update.run(at, marked ? "SUBMIT_UNCERTAIN" : null, attempt.id);
        job.run(Number(marked), attempt.job_id);
        this.releaseCap(attempt.company_norm, false);
        this.event(
          at,
          "supervisor",
          marked ? "attempt.submit_uncertain" : "attempt.reclaimed",
          attempt.id,
          {
            job_id: attempt.job_id,
          },
        );
        (marked ? result.uncertain : result.requeued).push(attempt.id);
      }
      return result;
    });
  }

  refreshAtsHolds(holdMinutes: number): { ats: string; until_at: string }[] {
    const now = new Date();
    const window = holdMinutes * 60_000;
    const cutoff = workerCutoff(now, holdMinutes);
    return transaction(this.db, () => {
      const blocked = this.db
        .prepare(`
        SELECT j.ats, a.released_at, a.reason, a.confirmation_text
        FROM attempts a JOIN jobs j ON j.id = a.job_id
        WHERE a.status = 'BLOCKED' AND a.released_at > ?
        ORDER BY a.released_at DESC
      `)
        .all(cutoff) as {
        ats: string;
        released_at: string;
        reason: string | null;
        confirmation_text: string | null;
      }[];
      const holds = new Map<string, string>();
      for (const attempt of blocked) {
        if (
          holds.has(attempt.ats) ||
          (!rateLimitReason.test(attempt.reason ?? "") &&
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

  requeueAwaitingCode(delayMinutes: number): number[] {
    const now = new Date();
    const cutoff = workerCutoff(now, delayMinutes);
    return transaction(this.db, () => {
      const attempts = this.db
        .prepare(`
        SELECT a.id, a.job_id FROM attempts a JOIN jobs j ON j.id = a.job_id
        WHERE a.status = 'AWAITING_CODE' AND a.released_at <= ?
          AND a.click_marker_at IS NULL AND j.status = 'done' AND j.closed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM attempts newer WHERE newer.job_id = j.id AND newer.id > a.id)
        ORDER BY a.id
      `)
        .all(cutoff) as { id: number; job_id: number }[];
      const ready = this.db.prepare(
        "UPDATE jobs SET status = 'ready' WHERE id = ?",
      );
      for (const { id, job_id } of attempts) {
        ready.run(job_id);
        this.event(
          now.toISOString(),
          "supervisor",
          "attempt.code_retry_queued",
          id,
          { job_id },
        );
      }
      return attempts.map(({ id }) => id);
    });
  }

  setStopped(stopped: boolean): void {
    transaction(this.db, () => {
      if (stopped) closeSync(openSync(this.workspace.stop, "a", 0o600));
      else rmSync(this.workspace.stop, { force: true });
    });
  }

  stats(by?: StatsGroup): StatsRow[] {
    const groups = {
      ats: "j.ats",
      day: "substr(COALESCE(a.submitted_at, a.released_at, a.claimed_at), 1, 10)",
      reason: "a.reason",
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

  private complete(attemptId: number, data: Completion): Attempt {
    return transaction(this.db, () => {
      const attempt = this.requireActiveAttempt(attemptId);
      const at = new Date().toISOString();
      const submitted = data.status === "SUBMITTED";
      const updated = this.db
        .prepare(`
        UPDATE attempts
        SET released_at = ?, status = ?, reason = ?, cv_variant = ?, cv_path = ?, cv_sha256 = ?,
          confirmation_text = ?, confirmation_url = ?, screenshot_path = ?, submitted_at = ?
        WHERE id = ?
        RETURNING *
      `)
        .get(
          at,
          data.status,
          data.reason ?? null,
          data.cv_variant ?? null,
          data.cv_path ?? null,
          data.cv_sha256 ?? null,
          data.evidence,
          data.confirmation_url ?? null,
          data.screenshot_path ?? null,
          submitted ? at : null,
          attemptId,
        ) as unknown as Attempt;

      if (data.answers?.length) {
        const insert = this.db.prepare(`
          INSERT INTO answers (attempt_id, ord, question, answer, field_type) VALUES (?, ?, ?, ?, ?)
        `);
        for (const [ord, answer] of data.answers.entries()) {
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
      this.event(at, attempt.worker, "attempt.recorded", attemptId, {
        job_id: attempt.job_id,
        status: data.status,
        reason: data.reason ?? null,
      });
      return updated;
    });
  }

  private dailyUsage(now: string): number {
    const today = `${now.slice(0, 10)}T00:00:00.000Z`;
    const row = this.db
      .prepare(`
      SELECT (SELECT count(*) FROM attempts WHERE released_at IS NULL)
        + (SELECT count(*) FROM attempts WHERE submitted_at >= ?) AS used
    `)
      .get(today);
    return Number(row?.used);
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
