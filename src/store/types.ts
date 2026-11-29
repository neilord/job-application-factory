import { z } from "zod";

export { normalizeIdentity } from "./identity.js";

export const jobStatuses = [
  "new",
  "screened",
  "ready",
  "claimed",
  "done",
  "parked",
] as const;
export const recordStatuses = [
  "SUBMITTED",
  "SUBMIT_UNCERTAIN",
  "ALREADY",
  "AWAITING_CODE",
  "DRAFTED",
  "BLOCKED",
  "MANUAL",
  "NEEDS_USER",
] as const;
export const outcomeStatuses = [...recordStatuses, "SKIPPED"] as const;
export const skipReasons = [
  "FIT",
  "COMPANY_LIMIT",
  "SPONSORSHIP",
  "LANGUAGE",
  "LOCATION",
  "CLEARANCE",
  "RESIDENCY",
  "CLOSED",
  "DUPLICATE",
  "AI_POLICY",
  "SALARY_HISTORY",
  "NOT_APPLICATION",
] as const;

export type JobStatus = (typeof jobStatuses)[number];
export type RecordStatus = (typeof recordStatuses)[number];
export type OutcomeStatus = (typeof outcomeStatuses)[number];
export type SkipReason = (typeof skipReasons)[number];
export type JsonValue = z.output<ReturnType<typeof z.json>>;

const text = z.string().trim().min(1);
export const httpUrl = z.url({ protocol: /^https?$/ });
const timestamp = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());

export const addJobSchema = z.strictObject({
  board: z.strictObject({
    ats: text,
    slug: text,
    company: text,
    url: httpUrl,
    added_by: text.default("jobs add"),
  }),
  job: z.strictObject({
    ats_job_id: text,
    title: text,
    url: httpUrl,
    apply_url: httpUrl.nullish(),
    location: text.nullish(),
    work_mode: text.nullish(),
    posted_at: timestamp.nullish(),
    first_seen_at: timestamp.optional(),
    closed_at: timestamp.nullish(),
    score: z.number().default(0),
    score_breakdown: z.record(text, z.json()).default({}),
    status: z.enum(["new", "screened", "ready", "parked"]).default("ready"),
  }),
  snapshot: z
    .strictObject({
      description: z.string(),
      source: text,
      fetched_at: timestamp.optional(),
    })
    .optional(),
});

const postingUrl = z
  .url({ protocol: /^https?$/, normalize: true })
  .refine((value) => {
    const url = URL.parse(value);
    return url !== null && !url.username && !url.password;
  }, "Expected an HTTP(S) URL without credentials");
const postingDate = z.union([
  z.iso.date().transform((value) => `${value}T00:00:00.000Z`),
  timestamp,
]);

export const manualJobSchema = z.strictObject({
  company: text,
  title: text,
  url: postingUrl,
  apply_url: postingUrl.nullish(),
  location: text.nullish(),
  work_mode: z.enum(["remote", "hybrid", "onsite"]).nullish(),
  description: text,
  posted_at: postingDate.nullish(),
});

// Accept existing seed files, carrying forward only the posting's facts.
const nestedManualJobSchema = addJobSchema
  .extend({
    board: addJobSchema.shape.board.extend({ url: postingUrl }),
    job: addJobSchema.shape.job.extend(
      manualJobSchema.omit({ company: true, description: true }).shape,
    ),
    snapshot: addJobSchema.shape.snapshot
      .unwrap()
      .extend({ description: text }),
  })
  .transform(({ board, job, snapshot }) => ({
    company: board.company,
    title: job.title,
    url: job.url,
    apply_url: job.apply_url,
    location: job.location,
    work_mode: job.work_mode,
    posted_at: job.posted_at,
    description: snapshot.description,
  }));

export const manualJobsSchema = z
  .array(z.union([manualJobSchema, nestedManualJobSchema]))
  .min(1);

export type ManualJob = z.output<typeof manualJobSchema>;
export type ManualJobResult = { job_id: number; duplicate: boolean };

export type ScoutedPosting = ManualJob & {
  identity_keys: string[];
  valid_through: string | null;
};

export type ScoutedPostingRef = {
  job_id: number;
  url: string;
  company: string;
  title: string;
  identity_keys: string[];
  checked_at: string;
  shared_url: boolean;
  first_gone_at: string | null;
  first_http_gone_at: string | null;
};

export type PostingCheck =
  | { state: "open"; posting: ScoutedPosting }
  | { state: "replaced"; posting: ScoutedPosting }
  | { state: "distinct"; posting: ScoutedPosting }
  | { state: "inconclusive"; reason: string }
  | { state: "expired" }
  | { state: "gone"; evidence: "http" | "agent" }
  | { state: "failed" };

export const answerSchema = z.strictObject({
  question: z.string().min(1),
  answer: z.json(),
  field_type: text,
});

export function requiresRecordReason(status: string): boolean {
  return status === "MANUAL" || status === "NEEDS_USER" || status === "BLOCKED";
}

export const recordSchema = z
  .strictObject({
    status: z.enum(recordStatuses),
    answers: z.array(answerSchema),
    evidence: text,
    reason: text.optional(),
    cv_variant: text.optional(),
    cv_path: text.optional(),
    screenshot_path: text.optional(),
    confirmation_url: httpUrl.optional(),
  })
  .refine(
    ({ status, reason }) =>
      !requiresRecordReason(status) || reason !== undefined,
    {
      path: ["reason"],
      message: "A reason is required for MANUAL, NEEDS_USER, and BLOCKED.",
    },
  );

export const skipSchema = z.strictObject({
  reason: z.enum(skipReasons),
  note: text,
});

export type AddJobInput = z.input<typeof addJobSchema>;
export type AnswerInput = z.input<typeof answerSchema>;
export type RecordInput = z.input<typeof recordSchema>;
export type SkipInput = z.input<typeof skipSchema>;

export interface Job {
  id: number;
  board_id: number;
  ats: string;
  ats_job_id: string;
  company_norm: string;
  title: string;
  title_norm: string;
  fingerprint: string;
  url: string;
  apply_url: string | null;
  location: string | null;
  work_mode: string | null;
  posted_at: string | null;
  first_seen_at: string;
  closed_at: string | null;
  score: number;
  score_breakdown: Record<string, JsonValue>;
  status: JobStatus;
}

export interface JobSnapshot {
  id: number;
  job_id: number;
  description: string;
  source: string;
  hash: string;
  fetched_at: string;
  language: string | null;
  language_confidence: number | null;
}

export type CvAttachmentMode = "input" | "uploaded";

/** A required question a form command found without an answer. */
export interface RequiredQuestion {
  kind: string;
  label: string;
  selector: string | null;
}

export interface Attempt {
  id: number;
  job_id: number;
  worker: string;
  claim_token: string;
  claim_fingerprint: string;
  claimed_at: string;
  released_at: string | null;
  status: OutcomeStatus | null;
  reason: string | null;
  snapshot_id: number | null;
  cv_variant: string | null;
  cv_path: string | null;
  cv_sha256: string | null;
  cv_attachment_path: string | null;
  cv_attachment_mode: CvAttachmentMode | null;
  confirmation_text: string | null;
  confirmation_url: string | null;
  screenshot_path: string | null;
  submitted_at: string | null;
  click_marker_at: string | null;
  rehearsal: boolean;
}

export interface Answer extends AnswerInput {
  attempt_id: number;
  ord: number;
}

export interface ScreenFinding {
  gate: string;
  result: "pass" | "fail" | "flag";
  evidence: string;
  source?: "rule" | "agent";
}

export interface ScreenDecision {
  findings: ScreenFinding[];
  pending?: "scheduled" | "deferred";
}

export interface ScreenedPosting {
  job_id: number;
  status: "new" | "parked" | "screened" | "ready";
  findings: (ScreenFinding & { source: "rule" | "agent" })[];
  at: string;
}

export type JobRanking = Pick<Job, "score" | "score_breakdown">;

export interface ClaimOwner {
  claim_token?: string | undefined;
  worker?: string | undefined;
}

export interface ClaimCaps {
  per_company: number;
  daily?: number | null;
}

export interface ClaimOptions {
  worker: string;
  caps: ClaimCaps;
  worker_session?: string | undefined;
  /** Claim exactly this job instead of the top of the queue. */
  job_id?: number | undefined;
}

export interface Claim {
  attempt_id: number;
  claim_token: string;
  rehearsal: boolean;
  /** True when the worker already held this open, unmarked attempt. */
  resumed: boolean;
  job: Job;
  snapshot: JobSnapshot | null;
}

export interface ReclaimResult {
  requeued: number[];
  uncertain: number[];
}

export const statsGroups = [
  "status",
  "ats",
  "day",
  "reason",
  "company",
] as const;
export type StatsGroup = (typeof statsGroups)[number];
export interface StatsRow {
  key: string | null;
  status: OutcomeStatus | "claimed";
  count: number;
}

export const timingModes = ["all", "rehearsal", "live"] as const;
export type TimingMode = (typeof timingModes)[number];

export type ApplicationSelector =
  | { attemptId: number }
  | { jobId: number }
  | { company: string };

export interface ApplicationHistoryRow {
  attempt_id: number;
  job_id: number;
  company: string;
  company_norm: string;
  title: string;
  url: string;
  location: string | null;
  status: OutcomeStatus | "claimed" | "reclaimed";
  reason: string | null;
  submitted_at: string | null;
  confirmation_text: string | null;
  confirmation_url: string | null;
  cv_variant: string | null;
  cv_path: string | null;
  cv_attachment_path: string | null;
  cv_sha256: string | null;
  description: string | null;
  snapshot_fetched_at: string | null;
  answers: AnswerInput[];
}

export interface Board {
  id: number;
  ats: string;
  slug: string;
  company: string;
  url: string;
  added_by: string;
  last_fetched_at: string | null;
  status: string;
}

export interface DiscoveredJob {
  ats_job_id: string;
  title: string;
  url: string;
  apply_url: string | null;
  location: string | null;
  work_mode: "remote" | "hybrid" | "onsite" | null;
  posted_at: string | null;
  description: string | null;
}
