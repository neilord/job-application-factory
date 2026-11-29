# CLI and Store contracts

## Workspace and configuration

`src/config/index.ts` exports the following. All paths are absolute and
platform-native. A relative `JAF_HOME` is resolved from the current directory.
The default is `join(os.homedir(), ".jaf")`.

```ts
interface WorkspacePaths {
  root: string;
  db: string; // jaf.db
  stop: string; // STOP
  rehearsal: string; // REHEARSAL
  profile: string; // profile.yaml
  answers: string; // answers.yaml
  preferences: string; // preferences.yaml
  cv: string; // cv/
  logs: string; // logs/
  screenshots: string; // screenshots/
  browser: string; // chrome/
}

function resolveWorkspace(root?: string): WorkspacePaths;
function prepareWorkspace(workspace: WorkspacePaths): string[];
function loadConfig(workspace: WorkspacePaths): Config;

interface Config {
  profile: ProfileConfig;
  answers: AnswersConfig;
  preferences: PreferencesConfig;
}

interface ConfigIssue {
  file: string;
  path: string;
  message: string;
}
```

`prepareWorkspace` creates directories and copies missing example files.
It returns the filenames copied and leaves existing files and STOP in place.
`init` also opens the database with `{ create: true }`. `loadConfig` checks all
three files and throws `INVALID_CONFIG` with `ConfigIssue[]` in `details`.
A path is dot-delimited, with decimal indices for arrays and an empty path for
whole-file errors. Object fields are checked for unknown keys. The three Zod
schemas and their inferred output types are exported from
[`src/config/schema.ts`](../src/config/schema.ts).

```ts
type WorkMode = "remote" | "hybrid" | "onsite";
type SensitiveCategory = "diversity" | "salary_history";
type Seniority =
  | "intern"
  | "junior"
  | "mid"
  | "senior"
  | "staff"
  | "principal"
  | "lead"
  | "manager"
  | "director"
  | "executive";
type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

interface ProfileConfig {
  identity: { name: string; email: string; phone: string };
  location: { city: string; country: string; region?: string };
  links: Record<string, string>;
  security_clearances: string[];
  work_authorization: Record<
    string,
    { authorized: boolean; requires_sponsorship: boolean }
  >;
  availability: {
    notice_days: number | null;
    start_date: string | null;
    willing_to_relocate: boolean;
    work_modes: WorkMode[];
  };
  primary_language?: string;
  languages: { language: string; level: string }[];
  education: {
    institution: string;
    qualification: string;
    field?: string;
    graduation_year?: number;
  }[];
  experience_claims: { claim: string; evidence: string }[];
  skills: string[]; // optional, defaults to []; unique case-insensitively
  salary: {
    expectations: Record<
      string,
      {
        currency: string;
        min: number;
        max?: number;
        period: "annual" | "monthly" | "hourly";
      }
    >;
    current_salary_policy: "decline" | "disclose";
  };
  canonical_cv_source: string;
  about_me: string;
}

interface AnswersConfig {
  sensitive: { opt_in: SensitiveCategory[]; decline_answer: string };
  answers: {
    match: string[];
    scope: { company: string | null; country: string | null };
    type: string;
    answer: JsonValue;
    source: string;
    grounding: string;
    sensitive_category: SensitiveCategory | null;
  }[];
}

interface PreferencesConfig {
  role_families: {
    name: string;
    titles: string[];
    synonyms: string[];
    cv_variant: string;
  }[];
  cv_language_variants: Record<string, string>;
  writing: { answer_language: "posting" | "profile" };
  exclusions: { titles: string[]; companies: string[]; specialties: string[] };
  geographies: string[];
  geography_aliases: Record<string, string[]>;
  remote_geographies: string[] | null;
  geography_mode: "rank" | "require";
  allow_unmatched_roles: boolean;
  work_modes: WorkMode[];
  seniority: { min: Seniority | null; max: Seniority | null };
  max_years_required: number | null;
  screening: {
    non_english: "agent" | "queue" | "park";
    fit_review: "agent" | "off";
    unknown_sponsorship: "queue" | "park";
    agent_batch_size: number;
    agent_limit: number | null;
    seniority_terms: Partial<Record<Seniority, string[]>>;
    clearance_terms: string[];
  };
  ranking_weights: Record<string, number>;
  ranking_terms: { stack: string[]; domain: string[] };
  favorites: string[];
  caps: { per_company: number; daily: number | null };
  workers: {
    agent: "codex" | "claude";
    model: string | null;
    effort: string | null;
    count: number;
    permission: "safe" | "scoped" | "unattended";
    poll_seconds: number;
    usage_backoff_minutes: number;
    rate_limit_hold_minutes: number;
    awaiting_code_retry_minutes: number;
    awaiting_code_max_retries: number;
    drain_grace_minutes: number;
    log_transcripts: boolean;
    max_pages: number;
  };
  email:
    | { enabled: false; provider: string | null }
    | { enabled: true; provider: string };
}
```

Country codes are two uppercase letters, currencies are three uppercase
letters, and start dates are ISO calendar dates. Notice, maximum years and cap
counts are nonnegative integers. Worker count is a positive integer. Standing
answers require at least one match pattern. Scope and sensitive category
default to null for each answer. The sensitive opt-in list is empty by default,
with `"Decline to answer"` as the fallback. Each sensitive standing answer
requires an opt-in for its category. Caps default to `{ per_company: 3, daily:
null }`. Zero disables claims under the corresponding cap.
`primary_language` and `cv_language_variants` keys use lowercase ISO 639-1
codes. `writing.answer_language` defaults to `posting`, and
`cv_language_variants` defaults to `{}`.

### Setup status

`jaf setup status [--json]` opens SQLite read-only and may maintain its WAL
coordination files. The command exits 0 for both complete and incomplete
setup. Its JSON fields are `{ ok: true, complete: boolean, next, steps }`.
Each step has `{ id: string, status: "done" | "todo" | "optional", detail: string }`.
The profile and preferences steps also return `warnings: string[]` for
fictional facts and role families that still match the shipped template.
Boolean fields and fields ending in `_policy` are ignored. Warnings do not
block completion.

`next` is `{ step: string, detail: string, command?: string }` for the first
`todo` step, or `null` when `complete` is true. Before init, failed
prerequisites take priority over `workspace`. An uninitialized workspace
with all prerequisites met gets `command: "jaf init"`. When the workspace
is stopped, `complete` is false and `next` is
`{ step: "stopped", detail: "The user stopped this workspace with jaf stop. Ask the user before running jaf resume." }`.
The top-level `rehearsal: boolean` reports whether the workspace `REHEARSAL`
marker exists (see [rehearsal mode](#rehearsal-mode)).
Interactive setup decisions are handled by the caller.

| Step in order       | Condition for `done`                                                                  |
| ------------------- | ------------------------------------------------------------------------------------- |
| `prerequisites`     | Doctor's Node, Chrome, and agent checks pass.                                         |
| `workspace`         | The initialized workspace database is readable.                                       |
| `profile`           | The profile is valid and passes the same placeholder check as claims.                 |
| `answers`           | Standing answers are valid and differ from the parsed template.                       |
| `cv`                | The template example is replaced and every required variant is current and usable.    |
| `preferences`       | Valid preferences reference defined CV variants and include a customized role family. |
| `boards`            | A public ATS board is registered or an individual posting was imported.               |
| `postings`          | At least one posting has been discovered or imported.                                 |
| `queue`             | At least one job has been ranked or claimed, or the first application is done.        |
| `browser`           | The dedicated browser profile directory exists.                                       |
| `first_application` | A live attempt reached `SUBMITTED`, `SUBMIT_UNCERTAIN`, or `ALREADY`.                 |
| `email`             | Email is enabled with a provider. Otherwise `optional`.                               |
| `workers`           | A worker supervisor has run. Otherwise `optional`.                                    |

Required CV variants come from the role families and language mappings, plus
`default` when unmatched roles are allowed. The operator collects and approves
language-specific CVs in `cv` and maps approved variants in `preferences`.
If preferences cannot load,
setup checks all variants. The CV step stays `todo`, without a command, while
a generated variant would render the template summary or an entry titled like a
template entry. Variants that are all supplied PDFs skip this check.
It then reports source errors and the cause of
each unusable required variant. It suggests `jaf cv build` when that command can resolve the
failures. The queue step reports the live claimable count and suggests
discovery, screening, and ranking until the step is done. It reports the
daily cap when the cap blocks otherwise claimable jobs. When the first
application is pending, the detail shows the last finished supervised claim
if one exists, and the command is `jaf next --claim --worker operator`.

## Store API

Import from `src/store/index.ts` using a `.js` extension in TypeScript
sources. The source defines the exact [Store types](../src/store/types.ts) and
[SQLite schema](../migrations/001_initial.sql).

```ts
class Store {
  static open(workspace: WorkspacePaths, options?: { create?: boolean }): Store;
  static check(workspace: WorkspacePaths): { schema_version: number };
  close(): void;

  addJob(input: AddJobInput): { job: Job; snapshot: JobSnapshot | null };
  addManualJobs(postings: ManualJob[]): { jobs: ManualJobResult[] };
  setBoardEnabled(
    ats: string,
    slug: string,
    enabled: boolean,
  ): {
    board: Board;
    changed: boolean;
    open_jobs: number;
    claimed_jobs: number;
    unranked_jobs: number;
    next_step: string | null;
  };
  dismissJob(
    jobId: number,
    reason: string | null,
  ): {
    job_id: number;
    status: string;
    reason: string | null;
    also_dismissed: number[];
  };
  restoreJob(jobId: number): {
    job_id: number;
    status: string;
    also_restored: number[];
    next_step: string | null;
  };
  getJob(jobId: number): Job | null;
  getSnapshot(snapshotId: number): JobSnapshot | null;
  getLatestSnapshot(jobId: number): JobSnapshot | null;
  getAttempt(attemptId: number): Attempt | null;
  getAnswers(attemptId: number): Answer[];

  claimNext(options: ClaimOptions): Claim | null;
  claimableSlots(caps: ClaimOptions["caps"], limit: number): number;
  markClick(
    attemptId: number,
    formUrl?: string,
    expectedAttachment?: string | null,
    owner?: ClaimOwner,
  ): Attempt;
  record(
    attemptId: number,
    input: RecordInput,
    owner?: ClaimOwner,
    holdMinutes?: number,
  ): Promise<Attempt & { warnings?: string[] }>;
  recordFormCompleteness(
    worker: string,
    formUrl: string,
    unanswered: readonly RequiredQuestion[], // { kind, label, selector }
  ): number | null;
  skip(attemptId: number, input: SkipInput, owner?: ClaimOwner): Attempt;
  reclaimStale(maxAgeMinutes: number): ReclaimResult;
  refreshAtsHolds(holdMinutes: number): { ats: string; until_at: string }[];
  requeueAwaitingCode(
    delayMinutes: number,
    maxRetries?: number,
  ): {
    requeued: number[];
    uncertain: number[];
    needs_user: number[];
  };
  setStopped(stopped: boolean): void;
  setRehearsal(
    on: boolean,
    guard?: () => void,
  ): { rehearsal: boolean; requeued_jobs: number[] };
  rehearsalStatus(): { rehearsal: boolean; active_rehearsal_attempts: number };
  assertSubmitAllowed(attemptId: number): void;
  timing(
    mode?: "all" | "rehearsal" | "live",
    since?: string | null,
  ): TimingReport;
  stats(by?: StatsGroup): StatsRow[];
  statsReport(by?: StatsGroup): { rows: StatsRow[]; summary: StatsSummary };
}

interface ClaimOptions {
  worker: string;
  caps: { per_company: number; daily?: number | null };
  worker_session?: string;
  job_id?: number;
}
interface ClaimOwner {
  claim_token?: string;
  worker?: string;
}
interface Claim {
  attempt_id: number;
  claim_token: string;
  rehearsal: boolean;
  resumed: boolean;
  job: Job;
  snapshot: JobSnapshot | null;
}
interface ManualJob {
  company: string;
  title: string;
  url: string;
  description: string;
  apply_url?: string | null;
  location?: string | null;
  work_mode?: WorkMode | null;
  posted_at?: string | null;
}
interface ManualJobResult {
  job_id: number;
  duplicate: boolean;
}
interface AnswerInput {
  question: string;
  answer: JsonValue;
  field_type: string;
}
interface Answer extends AnswerInput {
  attempt_id: number;
  ord: number;
}
interface RecordInput {
  status: RecordStatus;
  answers: AnswerInput[];
  evidence: string;
  reason?: string;
  cv_variant?: string;
  cv_path?: string;
  confirmation_url?: string;
  screenshot_path?: string;
}
interface SkipInput {
  reason: SkipReason;
  note: string;
}
interface ReclaimResult {
  requeued: number[];
  uncertain: number[];
}
type StatsGroup = "status" | "ats" | "day" | "reason" | "company";
interface StatsRow {
  key: string | null;
  status: OutcomeStatus | "claimed";
  count: number;
}
interface StatsSummary {
  submitted: number;
  uncertain: number;
  needs_user_review: number;
  skipped_by_reason: Record<string, number>;
  blocked: number;
}
```

- Open one connection per caller or process and call `close()` after pending
  operations finish. Writes use SQLite WAL, a five-second busy timeout, foreign
  keys, and `BEGIN IMMEDIATE`. `open` migrates older databases and defaults to
  requiring an existing file. `check` checks the current schema version and
  SQLite integrity using a read-only connection. If migrations are pending,
  `jaf doctor` reports the need to run `jaf init`. Add numbered migrations in
  order and keep released migrations immutable.
- IDs are positive integers. Timestamps in stored rows are UTC ISO strings.
  Snapshots are newest first by `fetched_at`, then by descending ID. A claim
  pins the chosen snapshot ID in its attempt and may return `null` for the
  snapshot if none exists. Missing single rows return `null`. Answer lists are
  sorted by `ord` and may be empty. Snapshot hashes are SHA-256 of UTF-8
  descriptions.
- The Store's low-level `addJob` takes a board, a job, and an optional
  snapshot. It defaults status to `ready`, score to zero, and score breakdown
  to an empty object. Missing first-seen and fetched times default to the
  current time. A repeated `(ats, ats_job_id)` returns `CONFLICT`.
- Claiming checks STOP and active ATS holds inside the write transaction. It
  reclaims stale claims before selecting ready, open jobs ordered by descending
  `score`, ascending `first_seen_at`, then ascending ID. Company caps count
  active reservations, submissions, uncertain submissions, and finalized
  attempts with a click marker. The daily cap counts active reservations plus
  those outcomes on the current UTC day. It uses the submission date, then
  the click date, then the release date. Active attempts, attempts with a
  click marker, and `SUBMITTED`, `SUBMIT_UNCERTAIN`, and `ALREADY` block
  duplicates across ATSs. Both the saved and current job fingerprints are
  checked. Selection, the UUID claim token, attempt creation, the job
  transition, reservation, and audit event commit together. An empty
  eligible queue returns `null`.
- `claimNext` with `job_id` (`jaf next --claim --job <id>`) claims exactly
  that job. It runs the same STOP, worker-drain, and stale-reclaim steps, then
  selects the job with the same queue filter and daily cap as the default
  claim. It never falls back to another job. An unknown ID returns
  `NOT_FOUND` and STOP returns `STOPPED`. Any other refusal returns
  `CONFLICT` with `details: { job_id, reason, ... }`, where `reason` is the
  first failing check in this order: `closed`, `not_ready` (with `status`),
  `dismissed`, `board_disabled`, `duplicate`, `ats_hold` (with `until`), `company_cap` and
  `daily_cap` (with `used` and `cap`), then `not_eligible` as a fallback.
  Unlike the default claim, a reached daily cap is a refusal rather than a
  null result. The `attempt.claimed` event payload adds `chosen: true`. `claimableSlots` is a dry run that counts
  distinct eligible jobs up to the remaining company and daily caps.
- Claiming is idempotent for a lost token. After STOP, drain, and stale
  reclaim, if the same `worker` with the same `worker_session` (both unset
  for an interactive claim) holds an open attempt with no click marker,
  `claimNext` returns that attempt, its original `claim_token`, and snapshot
  with `resumed: true`. `rehearsal` is the effective flag: true if the attempt
  was claimed in rehearsal or rehearsal mode is on now. With `job_id`, only an attempt on
  that job counts; otherwise the newest held attempt is returned. Nothing is
  reserved and no attempt is created; an `attempt.claim_resumed` event is
  logged. A different worker or session still gets `CONFLICT` (`not_ready`,
  status `claimed`) for that job, and a click-marked attempt is never
  resumed. New claims return `resumed: false`. A resumed attempt keeps its
  original `claimed_at`, so the 60-minute stale reclaim still counts from
  the first claim.
- `markClick`, `record`, and `skip` verify ownership. Pass the claim token
  returned by `next --claim` with `--claim-token` or `JAF_CLAIM_TOKEN`.
  Alternatively, pass the matching worker name with `--worker` or
  `JAF_WORKER`. Explicit flags take precedence over the environment, and an
  explicit token takes precedence over the worker flag. A missing or
  mismatched owner returns `CONFLICT`. Keep claim tokens private.
- `markClick` returns `REHEARSAL` for a rehearsal attempt or while the
  `REHEARSAL` marker exists. It requires an active attempt and an absent STOP marker. It
  persists the pre-click timestamp once. If a form URL is provided, it checks
  the current posting and application URLs within the same transaction. An
  expected attachment path or null is also checked in that transaction.
  A second call returns `CONFLICT`. `setStopped` serializes writes to STOP
  with claim and mark transactions. A worker drain similarly blocks new
  claims and markers for the supervised session. Already marked attempts
  can finish and `record` remains available during a stop or drain.
- `recordFormCompleteness(worker, formUrl, unanswered)` stores a form
  command's required-unanswered list (labels redacted like evidence) and its
  time in `attempts.required_unanswered` and `attempts.form_checked_at` on
  the worker's single active, unmarked attempt whose posting or application
  URL equals `formUrl` apart from the fragment. The column holds a JSON
  object that maps each such page URL to its latest list, so a check of one
  page never clears another page's list. It returns that attempt id, or null
  without writing when none or several match. These columns stay out of
  `Attempt`. `record` refuses a rehearsal `DRAFTED` with `CONFLICT` while
  any stored list is not empty or the stored value cannot be read, and warns
  when no list was stored.
- After a click marker, allowed outcomes are `SUBMITTED`,
  `SUBMIT_UNCERTAIN`, `ALREADY`, and `AWAITING_CODE`. Other outcomes and
  `skip` return `CONFLICT` and leave the attempt active. Use
  `SUBMIT_UNCERTAIN` when the result of the click is unclear. Record and
  skip finalize the claim and mark the job `done` in one transaction.
  Record uses the attached CV hash when available and resolves CV and
  screenshot paths from the current process directory. Before writing,
  the store redacts recognizable verification data from evidence, notes,
  answers, and confirmation URLs. Answers otherwise retain their JSON values
  and input order. Every outcome releases the reservation. `SUBMITTED`
  also increments the company's submitted count and sets `submitted_at`.
  Finalizing a released attempt returns `CONFLICT`.
- `reclaimStale` considers active attempts strictly older than the threshold,
  measured from the later of the claim or click marker. The default claim
  path uses 60 minutes. It releases reservations, sets `released_at`, and
  returns the IDs of the changed attempts. An unmarked attempt returns its
  job to `ready` at the prior score, or to `new` if discovery changed the
  inputs for a managed job. Its attempt status stays null. Marked attempts
  become `SUBMIT_UNCERTAIN` and their jobs become `done`. An exited worker's
  attempts use the same transitions immediately. A worker holding a released
  attempt ID receives `CONFLICT`.
- Recording `BLOCKED` with rate-limit evidence sets an ATS hold in the same
  transaction. The detection recognizes HTTP 429, rate-limit wording, and
  “too many requests.” The expiration is the attempt's release time plus the
  configured window. `refreshAtsHolds` reconciles recent outcomes and removes
  expired holds. Both `next --claim` and `queue` exclude held ATSs, including
  when the supervisor is offline.
- After `workers.awaiting_code_retry_minutes`, a marked `AWAITING_CODE`
  becomes `SUBMIT_UNCERTAIN` for user review. It keeps its cap usage and
  duplicate guard and is never requeued. An eligible pre-click
  `AWAITING_CODE` returns to `ready` or `new` after the same delay, at most
  `workers.awaiting_code_max_retries` times per job (default two). Once
  retries are exhausted the latest attempt becomes `NEEDS_USER` with an
  explanation in its reason. Previous attempts and their answers remain in
  the audit history. A retry creates a
  fresh attempt. The supervisor, `next --claim`, and `stats` with valid
  preferences process these transitions.
- Events are appended in the same transaction as the change. `kind` includes
  `job.added`, `queue.ranked`, `attempt.claimed`, `attempt.click_marked`,
  `attempt.recorded`, `attempt.reclaimed`, `attempt.submit_uncertain`,
  `attempt.code_retry_queued`, `attempt.code_retry_exhausted`, and
  `attempt.rehearsal_requeued`. Rehearsal claims and outcomes add
  `rehearsal: true` to their payloads. `ref` is
  the decimal job or attempt ID as a string. Attempt event payloads include
  `job_id`. A claim made with `--job` also includes `chosen: true`. An
  `attempt.recorded` event includes `status` and `reason`.
  A timed-out marked verification includes `reason: "verification_timeout"`.
  The first successful rank records `queue.ranked` with a job ID as `ref`.
  `job.added` and manual `job.reopened` payloads include `ats`.
  `job.dismissed` and `job.restored` record the decision's fingerprint.
  `job.dismissed` also records the reason in `payload.reason` (null when omitted).
- Stats return observed counts by status and optional key. UTC day is the
  submission, release, or claim date, in that order. Reason grouping uses
  `null` for rows without a reason. Company grouping uses the normalized
  company name. Reclaimed unmarked attempts are omitted. `statsReport`
  reads the grouped counts and workspace-wide summary under one snapshot.
  `needs_user_review` counts `NEEDS_USER`, `SUBMIT_UNCERTAIN`, and `MANUAL` outcomes.

### Manual postings and queue review

Use `jaf jobs add` for postings that match the candidate's preferences on
employer sites and boards jaf cannot discover. Provide the posting text in a
UTF-8 file or pipe it into the command.

```sh
jaf jobs add --company "Example Company" --title "Software Engineer" \
  --url https://example.test/jobs/catalog --location "Boston, MA, US" \
  --work-mode remote --description-file posting.txt
```

The single-posting flags also accept `--apply-url <url>`,
`--description-stdin` in place of `--description-file`, and
`--posted-at <date>`. `jaf jobs add --json <file>` reads one posting
object or a nonempty array of posting objects. The fields corresponding
to the flags use underscores, and the description is inline.

```json
{
  "company": "Example Company",
  "title": "Software Engineer",
  "url": "https://example.test/jobs/catalog",
  "description": "Build a library catalog.",
  "work_mode": "remote",
  "posted_at": "2026-01-03"
}
```

`company`, `title`, `url`, and nonblank `description` are required.
`apply_url`, `location`, `work_mode`, and `posted_at` are optional and may
be null in JSON. URLs must be HTTP(S) and free of credentials. Dates accept
`YYYY-MM-DD` or an ISO date and time with a time zone and are stored in UTC.
The earlier nested `{ board, job, snapshot }` shape also works when it includes
`snapshot.description`. It imports only the employer and posting fields.

The batch is validated before writing. The result contains one entry per input
in input order. An open match returns the existing ID as a duplicate and
leaves the saved posting and snapshot intact. A closed match by fingerprint
alone permits a new open job. If the same manual employer and URL are already
stored as closed, intake reopens that record with the supplied fields and
description and returns `duplicate: false`. Existing claims and completed
attempts are preserved.

```json
{
  "ok": true,
  "jobs": [
    { "job_id": 42, "duplicate": false },
    { "job_id": 17, "duplicate": true }
  ]
}
```

New postings start in `new` with a `source: "manual"` snapshot, on a
synthetic `manual` board per normalized company. Manual boards are skipped
by discovery and board validation. Add checks the existing fingerprint
across ATSs and the posting URL for the same manual employer.
`normalizeIdentity` applies NFKC, lowercasing, and whitespace normalization.
Company normalization also treats punctuation as separators and removes
recognized trailing legal suffixes such as Inc, Ltd, GmbH, B.V., SAS, and LLC.
The fingerprint is the JSON-encoded pair `[company_norm, title_norm]`.
Manual and discovered postings use the same cap, screening, ranking, and
claim rules. Screening exclusions and ranking favorites use the same
normalized company keys.

Use `jaf jobs dismiss <job_id> [--reason <text>]` during queue review to
exclude a screened or ranked job. It returns
`{ "ok": true, "job_id": 42, "status": "dismissed", "reason": "Declined",
"also_dismissed": [43] }`, where `also_dismissed` lists the other jobs that
share the fingerprint and leave the queue with it (closed, claimed, and done
jobs excluded; a claimed sibling's attempt continues). Human output names them too.
For a claimed job, the worker must skip the attempt. Claimed and done jobs
return `CONFLICT` on dismissal. Dismissal applies to the whole fingerprint,
including present or future matches on other feeds. A second dismissal for
that fingerprint returns `CONFLICT`. The latest decision across its jobs
wins, and `queue --include-dismissed` lists one representative per dismissed
fingerprint with the dismissal reason. A feed can still update the posting
snapshot. A new decision records the fingerprint at the time of the action.
Older events are interpreted using their referenced job's current fingerprint.
Setup queue progress stays complete once a job has been ranked or claimed.

`jaf jobs restore <job_id>` accepts any job ID for the dismissed fingerprint
and restores the whole group. Dismissal never changes a job's stored status,
and `screen` and `rank` skip dismissed jobs, so every member keeps the status
it had when dismissed: a ranked job is claimable again at once. The exception
is a posting whose feed changed while dismissed, which discovery already
reset to `new`. The response gives the selected job's status, the other
members that return to the queue in `also_restored` (closed, claimed, and done
jobs excluded), and `next_step`: `"jaf screen && jaf rank"` when a
member is `new`, `"jaf rank"` when one is `screened`, otherwise null, for
example `{ "ok": true, "job_id": 42, "status": "ready", "also_restored": [43],
"next_step": null }`. Scores and screen results date from before the
dismissal; the next `jaf screen` and `jaf rank` refresh them as for any
ranked job.

### Status and reason values

- Stored job state is `new`, `screened`, `ready`, `claimed`, `done`, or
  `parked`. Queue review reports `dismissed` from the dismissal event.
- Record accepts `SUBMITTED`, `SUBMIT_UNCERTAIN`, `ALREADY`,
  `AWAITING_CODE`, `DRAFTED`, `BLOCKED`, `MANUAL`, and `NEEDS_USER`.
  `jaf record` requires a non-empty `--reason <text>` for `BLOCKED`,
  `MANUAL`, and `NEEDS_USER`, and returns `USAGE` if it is missing or blank.
  Name the blocked field or step and what prevented completion. The attempt's
  `reason` contains this text with sensitive evidence redacted. Older records
  may have a null reason.
  `DRAFTED` means an email draft was saved or, in rehearsal, the form was
  completed up to the final submit.
  Use `skip` for the `SKIPPED` outcome. Attempt status is null before
  finalization or on unmarked reclaim. `released_at` distinguishes the two.
- Skip accepts `FIT`, `COMPANY_LIMIT`, `SPONSORSHIP`, `LANGUAGE`,
  `LOCATION`, `CLEARANCE`, `RESIDENCY`, `CLOSED`, `DUPLICATE`, `AI_POLICY`,
  `SALARY_HISTORY`, and `NOT_APPLICATION`.

## Registering commands

Create a file `src/cli/commands/<name>.ts` with a lowercase
`[a-z][a-z0-9-]*` basename and a named `command` export. Each file owns one
top-level command. Keep helpers outside that directory or in a subdirectory.
The CLI reads command filenames at runtime and dynamically imports the selected
module. `--help` lists those filenames and their summaries. The TypeScript
build includes each new module automatically.

```ts
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Describe the command.",
  usage: "jaf example [--json]",
  run(args, { workspace }) {
    parseOptions(args, {});
    return { workspace: workspace.root };
  },
};
```

The definition includes `run(args: string[], context: CommandContext)` and
returns a plain object or a promise of one. The context provides
`workspace: WorkspacePaths` and
`withStore<T>(run: (store: Store) => T | Promise<T>, options?: { create?: boolean }): Promise<T>`.
The root handles output and errors. `withStore` manages the connection lifetime.
Commands can use `parseOptions`, `required`, and `readJson` from
`src/cli/command.ts`.

## CV generation

`jaf cv build [--variant <name>]` reads the path in
`profile.yaml` → `canonical_cv_source`, resolving relative paths against the
workspace. The canonical YAML defines ordered sections of entries and optional
named variants. A variant either selects entries by ID with `include` and an
optional `headline`, or supplies a PDF with `file`. File paths resolve from the
workspace root. Generated variants preserve canonical section and entry order.
The implicit `default` includes every canonical entry when sections exist. A
`variants.default.file` entry uses the supplied PDF in place of the generated
default. Named generated variants can still use the sections. File-only YAML
can omit `sections` or set it to `[]` and has a default only if explicitly
defined. Role-family mappings may name any configured or implicit variant.

A build returns `builds: Array<{ variant: string; path: string; sha256: string }>`
and `removed: string[]`.
Generated PDFs are saved under `cv/` with their SHA-256 in the filename. After a
build, `removed` lists the generated renders it deleted from `cv/`: older
renders of the variants it built, and renders of variants the CV source no
longer generates. A render stays when an attempt records its path or SHA-256.
Nothing is removed while any attempt is unreleased, because an in-flight
application may still upload or record an older render, or when the workspace
database is missing. If the database cannot be read or a render cannot be
deleted, the build still succeeds; an unreadable database adds `warnings`.
Supplied
PDFs must be readable regular files, start with `%PDF-`, and be at most 5 MiB.
Build reports the supplied file's absolute path and SHA-256. `jaf cv list`
returns `variants` with the same item shape and lists valid supplied PDFs and
generated PDFs whose on-disk bytes match the current inputs. Listing is read-only.
Build the `suggested_cv_variant` returned by `next`, then pass the actual variant to
`record --cv-variant`. With a verified `form attach`, `record` uses the stored
source path and attachment hash, and `--cv-path` can be omitted. If the source
has changed or is unreadable, `record` returns a warning with the original
attachment hash. For manual uploads without attachment metadata, `--cv-path`
records a hash of the file at record time. An unknown variant returns
`NOT_FOUND`, and malformed YAML or references return `INVALID_CONFIG`.

## CLI output and errors

All commands accept `--json` and write a single compact JSON object to stdout.
The default success output is indented JSON, with text for help, `doctor`, and
`setup status`. For
`jobs add --json <file>`, the flag takes the posting file and enables compact
output. The global form `jaf --json jobs add --json <file>` is also supported.

Success includes `"ok": true` plus the command's fields. `next --claim`
accepts `--worker` or `JAF_WORKER`, and `--job <id>` to claim one chosen job
instead of the top of the queue (refusals are described under the store
claim contract). `--job` requires `--claim` and a positive integer ID, or
returns `USAGE`. A claim includes `attempt_id`, `claim_token`, `rehearsal`,
`resumed`, `job`, `language`, `answer_language`, `suggested_cv_variant`, and
`snapshot`, in that key order: the token comes first and the long description
last, so a truncated read (for example through `head`) still recovers the
token. If the response is lost anyway, run the same `next --claim` again with
the same worker to get the open attempt back (see the store claim contract). `language` copies the pinned snapshot's ISO 639-1
code when its confidence meets the screening threshold (0.2). Below the
threshold, `language` is null and an available detected code is reported as
`language_guess`. `answer_language` uses `language` in `posting` mode when
available. It otherwise uses `profile.primary_language` or the recognized
first entry in `profile.languages`. It is null when neither supplies a code.
`suggested_cv_variant` uses the mapping for the posting language when
configured. Otherwise the same role-family matcher used by ranking selects
it. An exact normalized title or synonym wins before a whole-phrase match,
which wins before a spaced match: the term's whole words in order with at
most two allowed qualifier words inserted between them in total (see
`role_families` in [configuration](configuration.md)). Within each match type,
configuration order breaks ties. When no family matches, the three passes
run again with simple English plurals folded on both sides, so "Solution
Engineer" matches "Solutions Engineer". Screening and ranking use the same
matcher. An empty queue
returns these seven fields as null and exits zero: `attempt_id`,
`claim_token`, `job`, `snapshot`, `language`, `answer_language`, and
`suggested_cv_variant`. A claim also includes
`rehearsal: boolean`; when true, the worker must not submit. `record` reads a JSON
array of `AnswerInput` and returns the finalized `attempt`. Use `[]` when
no questions were answered.

`doctor` always checks `node` (24 or newer), `chrome` (a Chrome or Chromium
executable), and `agents`. In an initialized workspace, the CLI selected by
`workers.agent` must be on PATH even when other preference fields are
invalid. If the configured agent cannot be determined, either `codex` or
`claude` is enough.
Each check has `status: "ok" | "warn" | "missing" | "invalid" |
"not_initialized"` and optional `detail` and `fix` fields. Chrome reports
`detail: { path }` when found. Agents report
`detail: { codex: { found, path }, claude: { found, path } }`, with `null` for
missing paths. The detail also includes `required` when an agent is selected.
Before init, the workspace check is
`{ "status": "not_initialized", "fix": "jaf init" }`. Once workspace files
exist, doctor checks `config`, `database`, and the dedicated `browser`.
When `config` is valid, doctor also reports `exclusions`: `warn` when an
`exclusions.titles` phrase would match a role family title or synonym under
the exclusion gate's whole-phrase rule, with each overlap in `detail`, such as
`exclusions.titles "Manager" also excludes role family synonym "Technical
Account Manager".`, and `ok` otherwise.
Configuration issues are reported in `detail.issues` when available. When the
configuration is valid, doctor also reports `screening`: `warn` with a string
`detail` when `screening.unknown_sponsorship` is `park`, `work_authorization`
is populated, and the candidate is authorized in no listed country or in none
of the countries the `geographies` resolve to (country, region, or city
names), since screening would park every posting located there; otherwise
`ok`. A stopped dedicated browser is a warning. Required check
failures exit 5 with complete results in `error.details.checks`. On success,
results are in `checks`. `setup status` adds the same `screening` warning to
the `preferences` step's `warnings`. With a valid configuration, doctor also
reports `fit_review`: `warn` with a string `detail` when
`screening.fit_review` is `agent` and `profile.skills` is empty, otherwise
`ok`; `setup status` adds the same warning to the `profile` step's
`warnings`.

Errors in JSON mode are written to stdout with this shape. The optional
`details` is a JSON value. Without `--json`, errors are written to stderr.

```json
{
  "ok": false,
  "error": {
    "code": "STOPPED",
    "message": "Workspace is stopped. Run jaf resume to continue."
  }
}
```

| Exit code | Error codes                                | Meaning                                                              |
| --------- | ------------------------------------------ | -------------------------------------------------------------------- |
| 0         |                                            | Success, including an empty queue or doctor warnings                 |
| 1         | `DATABASE`, `INTERNAL`                     | Database or unexpected system failure                                |
| 2         | `USAGE`, `INVALID_INPUT`, `INVALID_CONFIG` | Invalid flags, input files, config, or enum values                   |
| 3         | `NOT_FOUND`, `CONFLICT`                    | Missing attempt or state conflict                                    |
| 4         | `STOPPED`                                  | STOP prevented the claim or click marker                             |
| 5         | `DOCTOR_FAILED`                            | Required health checks failed. `details.checks` contains the results |
| 6         | `DISCOVERY`                                | A public feed or scout operation failed                              |
| 7         | `BROWSER`                                  | Chrome or a form operation failed                                    |
| 8         | `REHEARSAL`                                | Rehearsal mode refused a submit marker, submit, or submitted outcome |

Store business errors are instances of `JafError` from `src/errors.ts`.
Underlying SQLite and filesystem operations may throw native errors. The CLI
maps those to its error shape and exit code.

## M2 board registry and discovery

```sh
jaf boards add lever example --company "Example" --region eu
jaf boards add https://example.teamtailor.com/jobs --company "Example Co"
jaf boards add https://example.jobs.personio.com/ --company "Example Co"
jaf boards list [--ats <ats>]
jaf boards validate [<ats> <slug>]
jaf boards import <pack.json|example>
jaf boards import registry [--countries <ISO,...>] [--remote]
jaf boards disable <ats> <slug>
jaf boards enable <ats> <slug>
jaf scout [--count <1–100>]
jaf scout --postings [--limit <1–100>]
jaf discover [--ats <ats> [--slug <slug>]] [--limit <boards>]
jaf discover --postings [--limit <postings>]
```

A board pack has `version: 1` and a `boards` array of objects with `ats`,
`slug`, `company`, and optional `region`. Supported ATS values are
`ashby`, `greenhouse`, `lever`, `personio`, `recruitee`, `teamtailor`,
and `workable`. Lever
defaults to the global region and accepts `eu` for an EU-hosted board.
Personio defaults to `de` and accepts `com` for `jobs.personio.com`.
Recruitee, Teamtailor, and Personio require DNS labels as slugs.
`boards add` accepts a full HTTPS URL on a hosted Teamtailor or Personio
subdomain. It derives the ATS, slug, and Personio domain from the host.
The [example pack](../data/boards.example.json) shows the JSON format.

`boards import registry` registers boards from the shipped
[registry](../data/registry/README.md), `data/registry/boards.json`. Its
boards were verified live when the file was built, so the import makes no
network requests; it validates the file against its schema and registers
every board in one transaction with `added_by: "registry"`. A board
already registered under the same ATS and slug is left untouched and counted
in `existing`; one registered to a different employer is left untouched and
listed in `conflicts: Array<{ ats, slug, company }>` with the registered
company. `--countries` takes comma-separated ISO 3166-1 alpha-2 codes and
keeps boards whose postings named any of those countries at build time;
`--remote` keeps boards with a remote posting. Given both, a board matching
either is kept. The flags are rejected for a board pack. The response is
`{ source: { url, commit, license }, built_at, available, matched, added,
existing, conflicts, filter }`, where `available` counts the registry's
boards and `matched` those that passed the filter.

`boards add`, `boards import`, and `scout` register a board after a
successful public feed read. Empty feeds are accepted. `boards validate`
checks the feed again and reports its posting count, with a `note` for a
reachable empty feed. Untargeted validation skips
disabled boards, while `boards validate <ats> <slug>` checks one anyway. `discover` refreshes
registered active boards. Untargeted discovery reports how many manually
seeded or unsupported boards it skipped in `skipped`, and disabled boards in
`disabled`. Register a supported seed board by using the same ATS, slug, and
company with `boards add`.

Each refresh rewrites the stored `url` and `apply_url` of every listed
posting, including claimed ones. For Greenhouse, `url` is the feed's
`absolute_url` (often the employer's careers page) and `apply_url` is always
Greenhouse's hosted form,
`https://job-boards.greenhouse.io/embed/job_app?for=<slug>&token=<id>`
(`job-boards.eu.greenhouse.io` when `absolute_url` is on an
`*.eu.greenhouse.io` host). Employer careers pages load the form in a
cross-origin frame that `form` commands cannot reach. The embed form renders
the posting and the whole form directly, without a redirect, on every board
checked (boards with and without a custom careers site, US and EU), so it is
used rather than the `job-boards.greenhouse.io/<slug>/jobs/<id>` posting
page, which may send boards with a custom careers site to the employer.

`boards disable <ats> <slug>` stops using a registered board without deleting
it, for example an off-target employer added by scout. The board's `status`
becomes `disabled` (shown by `boards list`; the column has existed since
migration 001, so no migration is involved). `discover` skips it, and
`discover --ats <ats> --slug <slug>` on it returns `CONFLICT`. Its jobs stay
stored but are excluded from `queue`, claims (`next --claim --job` refuses
with reason `board_disabled`), and `screen`. A claim already in progress
continues normally. `boards enable` restores `status: "active"`; its ranked
(`ready`) jobs return to the queue at once, and the next `discover` refreshes
the board and closes postings that disappeared meanwhile. `screen` and `rank`
skip a disabled board, so jobs it left `new` or `screened` still need them:
enable returns `next_step` `"jaf screen && jaf rank"` when any are `new`,
`"jaf rank"` when any are `screened`, otherwise null (always null for
disable). Both return `{ board, changed, open_jobs, claimed_jobs,
unranked_jobs, next_step }`, where `open_jobs` counts open jobs that are not
done, `unranked_jobs` those still `new` or `screened`, and `changed` is false
when the board already had that state, and log `board.disabled` or `board.enabled`. An unknown board
returns `NOT_FOUND`. Re-registering a board (`boards add`, `boards import`,
`scout`) never re-enables it, and scout treats a disabled board as already
registered, so it is not proposed again.

Scout reads `preferences.yaml` and uses its configured Codex CLI or Claude
Code agent. The prompt contains role, location, work mode, seniority, company,
and exclusion preferences, including the separate remote geography list and
configured geography aliases. The result carries an evidence URL for each
proposal, and the registry independently validates the ATS feed. The prompt
asks the agent to confirm each slug against the provider's public board or API
endpoint before proposing it, to prefer employers likely to hire for the role
families in the target geographies, and to treat `favorites` as examples of
liked employers and propose similar ones. The count is the target number of
new registrations and defaults to 100. Scout asks the agent in rounds, up to
3, until that many new boards register. It stops early when a round registers
no new board. Each round's prompt lists the boards already registered in the
workspace and the boards that failed this run, as `ats:slug` with the company,
and tells the agent not to propose them again. Manually seeded or unsupported
boards are not listed. Scout skips a proposal for a listed board, for an
employer that already has a listed registered board, or beyond the remaining
target, without registering it. Registering at least one board yields `ok: true` and
exit 0. `rounds: Array<{ round, requested, proposed, skipped, registered,
failed, error? }>` reports each round, where `requested` is the remaining
target, `registered + failed + skipped = proposed`, and `error` carries an
agent failure in a later round. Such a failure ends scouting without undoing
earlier registrations; an agent failure in the first round fails the command. The response reports successful registrations in
`results` (each with its `postings` count) and registration errors in
`failed: Array<{ board: { ats, slug }, reason, details? }>`, where `details`
carries the error's context, such as the provider names that failed employer
corroboration. `failure_summary: Array<{ reason, count, boards }>` groups
`failed` by reason, most frequent first, with the slug replaced by `<slug>`
and `boards` as `ats:slug` strings. `empty_boards: Array<{ ats, slug }>` lists
registered boards that have no open postings. Without `--json`, scout prints
one line per round, the registrations, flags `postings: 0`, and lists the
failure summary.
Employer corroboration ignores case, diacritics, punctuation, `&` versus
`and`, and trailing legal suffixes such as GmbH, S.A., or Unipessoal Lda.
A Recruitee slug without a hosted careers site fails with its own reason.
If no board registers, scout exits with `DISCOVERY`. When the agent proposes
no new valid board at all, the error is "Scout found no valid new board
proposals." with `details.rounds`. Agent failures report
the exit status or terminating signal when available, with up to 20 lines
of stderr after secret redaction. When stderr is empty, they report up to 10
lines of redacted stdout instead, preferring Claude's JSON `result` message.

Successful discovery reports `fetched`, `added`, `refreshed`, `closed`, and
`snapshots` per board. Jobs are upserted by ATS and posting ID. Newly discovered
jobs start in `new`. Changes to a screened posting's title, location, work
mode, publication date, or description reset an unclaimed job to `new`.
Reopening a screened posting also resets it to `new`. Snapshots store
description text and are appended when that text changes.
Discovery normalizes explicit country fields into the location label for each
place and keeps multiple locations separated with semicolons. It uses Ashby
postal addresses, Greenhouse posting and office locations, Lever location
categories and the primary country, and the Workable and Recruitee location
objects. Labels without country data remain available for geography matching.
Teamtailor uses RSS GUIDs, location entries, remote status, and posting
links. Personio uses position IDs, primary and additional offices, and
description sections. It uses country information from the posting's own
country, office, and subcompany fields. City-only labels without country
evidence remain unresolved. Its English feed can contain other languages,
which follow normal screening language detection. Personio uses the
hosted `/job/<id>/apply?language=en` page as `apply_url`. Teamtailor uses
the employer posting and confirms paginated scans before closing missing
postings. Discovery confirms an empty Teamtailor or Personio board after
three consecutive successful empty refreshes. The count persists between
runs, resets when postings return, and advances only during discovery.
An empty or missing description yields no new snapshot. Open postings are
tracked per board. Discovery sets `closed_at` only when a complete refresh
omits a previously seen posting and no other tracked board still lists it.
A returning posting clears `closed_at`. Attempts keep their pinned snapshots.

The feed client honors robots rules and crawl delays, limits response sizes
and redirects, and backs off on transient errors and rate limits. Robots
policies are cached within the command. Each discovery run fetches live jobs.
Provider references are linked below.

- [Ashby public posting API](https://developers.ashbyhq.com/docs/public-job-posting-api)
- [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html)
- [Lever Postings API](https://github.com/lever/postings-api)
- [Personio public jobs XML](https://support.personio.de/hc/en-us/articles/207576365)
- [Recruitee public offers API](https://docs.recruitee.com/reference/offers)
- [Teamtailor jobs RSS](https://support.teamtailor.com/en/articles/11171756-rss-feed-how-to-guide)
- [Workable public published-jobs endpoint](https://help.workable.com/hc/en-us/articles/115012771647-Using-the-Workable-API-to-create-a-careers-page)

Batch commands report individual failures with successful results. For
`boards validate` and `boards import <pack>`, a batch with any failed board
exits with `DISCOVERY` (6). For JSON output, the results and failures are in
`error.details`. Successful boards in the same batch are persisted. A failed
refresh leaves that board's prior jobs and timestamp intact.

`discover` succeeds when at least one attempted board refreshed, and exits
with `DISCOVERY` (6) only when every attempted board failed, with the same
fields in `error.details`. Its result is `{ results, failures,
failure_summary, skipped, totals, elapsed_ms }`. `failures` items are
`{ ats, slug, code, message, details }`; `failure_summary: Array<{ reason,
count, boards }>` groups them by message, most frequent first, as scout
does. `totals` is `{ boards, succeeded, failed, fetched, added, closed }`
over the attempted boards. `results` and `failures` keep registration order.

`discover` and `boards validate` fetch boards concurrently: at most 12 at a
time and 4 per provider host, where all Recruitee subdomains count as one
host because Recruitee rate-limits them together. Requests to one origin still start at least one
second apart, or the robots.txt crawl delay if longer, so concurrency
overlaps slow downloads rather than raising the request rate. While running,
`discover` writes progress to stderr as JSON lines, `{"progress": {
"command": "discover", done, total, failed, fetched, elapsed_ms }}`, at most
every five seconds and once when the last board settles. Stdout carries only
the final result.

### Individual posting scout

`scout --postings` uses the configured agent CLI to web-search for official
employer postings. Search plans use role families and synonyms, geography
preferences and aliases, remote eligibility, seniority, and the profile's
language names and configured CV languages. Search targets employer pages
and ATSs outside the supported feeds. It receives those preferences
without the candidate's identity or CV. `--limit` caps the candidates considered,
defaults to 40, and cannot be combined with board scout's `--count`.

Jaf reads public HTTPS pages under robots.txt and Retry-After, with up to 12
requests across hosts and two per host. Aggregators are rejected before any
request, including at redirects. URLs on supported ATS hosts are routed to
normal verified board registration when the board can be identified. Run
`jaf discover` to import those boards' jobs. On other hosts, jaf prefers
schema.org JobPosting JSON-LD and uses bounded, tool-free agent extraction
from visible text as a fallback. Fallback titles, employers, and locations must
appear in the visible text or document title. Comments, script, and style
content are excluded from that evidence. A remote label without geographic scope leaves the
location unresolved. A date-only deadline includes that date in UTC.
Imported jobs start in `new` through the same intake used by `jobs add`, with
the fetched posting URL and a `posting-scout` source. Intake checks normalized
posting URLs and known ATS and structured employer posting IDs. It can also
match an open manual or feed job on normalized company, title, and location
when the posting IDs are compatible. A location fingerprint compares multiple
locations independent of order. Declared canonical URLs can serve as aliases.
Intake ignores known application URLs as aliases and uses the fetched URL
when the page has a posting ID and the declaration points to a different path.
URL normalization retains `ref` and strips `utm_*`, `gh_src`, `lever-source`,
`trk`, `src=linkedin`, `fbclid`, and `gclid`. Jobs then go through the usual
screening and ranking.

The JSON result includes `requested`, `searched` (distinct query plans the
agent reports searching), `candidates` (bounded proposals considered),
`fetched` (complete HTTP 200 posting pages read), `imported`, `json_ld`
(imports extracted from structured data), `duplicates`, and `rejections`
(counts keyed by reason). `results` lists imports as
`{ job_id, title, company, url, location, extraction }`, where `extraction`
is `json_ld` or `agent`. `failed` lists rejected URLs as
`{ url, reason, message? }`, including `feed_host` redirects or proposals.
`registered_boards` lists verified board registrations as
`{ board, postings }`. Candidate outcomes satisfy
`candidates = imported + duplicates + sum(rejections)`. An empty completed
search succeeds. Agent or search-output errors return `DISCOVERY`.

`discover --postings` checks open scouted jobs in active sources, oldest
check first, with a default limit of 100. It accepts a positive
`--limit` and is exclusive with `--ats` and `--slug`. It closes jobs
when structured `validThrough` has passed and the JSON-LD identifies the
stored job by identifier or by title and employer without conflicting IDs.
Jobs also close after HTTP 404 or 410 on two refreshes at least 24 hours apart. Jaf records
explicit closure text as an initial signal. Confirmation requires the two
HTTP observations. An open result clears the recorded removal evidence.
A blocked, partial, failed, or inconclusive read leaves the job open.
When the same page starts serving a different opening with a changed
structured title or posting ID and no matching ID, jaf can close the old job
as replaced. For a changed requisition with the same title and employer, jaf
imports the new job separately and keeps the old job subject to the usual
HTTP and expiry checks. Identity changes observed only in agent extraction
leave the job unchanged and produce a refresh note.
Changed descriptions create a snapshot and material changes send
previously screened jobs through screening again, with the same claim and
attempt protections as board discovery. The result includes
`{ refreshed, updated, imported, closed, unchanged, failed, failures, notes }`.
`imported` counts new requisitions found while checking existing postings.
Failures and notes each carry `{ job_id, url, reason }`. If every attempted check fails, the
result is in `DISCOVERY` error details. Regular `jaf discover` continues
to refresh boards.

## M3 prescreen and rank

```sh
jaf discover
jaf screen [--no-agent] [--summary] [--near-misses <n>] [--json]
jaf rank
jaf queue [--top <count>] [--include-dismissed] [--json]
```

`screen` uses the latest description snapshot from discovery or manual intake.
It checks open and closed jobs with status `new` or `screened` and revisits
jobs with previous screen results. It skips dismissed jobs and matching
fingerprints. Passing jobs become `screened` or keep their
existing `ready` status. A blocked job becomes `parked`. A job awaiting
agent review stays or returns to `new`. The `screens` table retains each
changed result with source `rule` or `agent`. A later pass allows a parked
job to be ranked.

Gates check closure, description availability, configured title, company
and specialty exclusions, known work mode, and recognizable title seniority
("Intermediate" is `mid`, and numbered levels such as "II" carry none).
Adjacent levels separated by "/" or "or" pass if one is within the configured
band. "(All levels)" passes the seniority gate when attached to the role or
level. An explicit clause specifying a single level or title for the
current opening must also meet the seniority band. A title that requires a
move, such as "- Relocation to Cyprus", "(Relocate to Berlin)" or a bare "(Relocation)",
fails the `residency` gate when
`availability.willing_to_relocate` is false, unless the destination names
the profile's own country or city. A title part that offers relocation
("Relocation Package", "Relocation support") or remote work as an alternative
does not. A remote title scoped to places, such as "Engineer | Germany |
Remote", and a description list of eligible candidate locations ("looking for
candidates in A, B or C", "applications from A and B", "open to residents of
A", "must be based in A or B", "must reside in A") fail `residency` when the
list resolves to places that exclude the profile's country. Lists may name
countries, regions, or cities, and end at the first item that is not a place.
A list phrase must name candidates, applicants, applications, or residents, so
"we are hiring engineers in Berlin" or "companies hiring talent in Germany" is
not a list. The phrase lists apply only to a posting that is not explicitly
onsite or hybrid (or has a `remote` location label) and whose location does
not name the home country, such as "Lisbon, Portugal". `willing_to_relocate: true` passes the
lists and the "must be based in", "must live in", and "must reside in" clauses
unless the clause says "currently". "Residency in A" passes it only when the
clause offers relocation.
Description checks look for explicit language, minimum experience,
work-authorization, sponsorship, current security-clearance, country
residency, and application AI-policy requirements. The checks recognize
English-language wording and common language names. In either fit-review
mode, exemptions apply within their own clause. Independent requirements in
other sentences, semicolon- or dash-separated clauses, or parentheses still
count.
The years gate checks candidate requirements such as "10+ years required".
Team experience counts if its clause explicitly requires it for the role.
The clearance gate flags eligibility to obtain a clearance and soft
preferences for an existing clearance. An unmet requirement to hold or
transfer an existing clearance parks the posting.

With `screening.fit_review: agent` (the default) the rules also cover the
wording below. A CEFR level next to a language name ("German (C1+)", "German
C2", "C1 German") states a
required level unless the clause offers the language ("we support you to
reach German B2") or is company copy. "Fluent in" / "fluency in" a language
counts only when the candidate is its subject: the clause opens with it,
addresses the candidate ("you are fluent in …"), or uses requirement wording,
so "the team is fluent in …" or "clients who are fluent in …" passes. Soft
optional wording ("ideally", "preferably", "is an advantage", "beneficial",
"an asset", "would be great") makes those phrases optional in the same list
item. "Fluent in German (C1), English is an advantage" still requires German.
Authorization also covers "right to work in <place>
is required" ("full right to work in the country of application is
required") when "required", "mandatory" or "essential" belongs to that
clause: "candidates with the right to work in the UK are required to bring
ID" and "… is essential to our mission" do not count. A place that names no
country falls back to the posting location. Candidate requirements in the
form "N years of … experience" count in both modes, including "ideally N to M
years of … experience". Without the word "experience", "N+ years in/as/building
…" or "a minimum of / at least N years in …" (or the same with requirement
wording such as "must" or "you
have") counts only when the candidate is the subject: the number opens the
clause or follows candidate or requirement wording ("you have", "candidates
with", "requires"). Years held by a team, a leader, other engineers or the
company ("join a team with 30+ years in …", "a company with 10+ years in
SaaS", "with 20+ years in business") do not count, and neither does a clause
with soft optional wording ("ideally 6+ years in …", "8+ years in … is an
advantage"). Clauses under preferred headings or marked preferred, a plus, or
nice to have are skipped as for every gate. Title seniority maps
"Distinguished" to `principal`. Add current security
clearances to `profile.yaml` as `security_clearances`, for example
`[Top Secret]`. Missing authorization entries and ambiguous country
references leave authorization for later review. A missing description
parks the job until a subsequent discovery run supplies one.

Prescreen and rank share the geography matcher. Each semicolon-separated
location segment is evaluated individually. The matcher uses the posting's
`work_mode`, or, when the feed gives none, a mode inferred from explicit
description markers such as `#LI-Remote`, `100% remote`, or `#LI-Hybrid`.
Required office days infer hybrid and required relocation infers onsite.
Remote phrases about the candidate's experience or the company's customers do
not count. A negation near `remote` (`we do not offer remote-only roles`,
`we don't offer fully remote roles`, `no fully remote applicants`) rules out
remote, and conflicting markers infer nothing. The inferred mode is not stored, and the
`work_mode` gate and ranking signal use only the stored value. A segment
labeled with a work mode keeps it; unlabeled segments inherit the posting's
mode, so in `Berlin, Germany; Remote` on a remote posting Berlin is a remote
segment. Remote segments use
`remote_geographies` (`null` defaults to `geographies`). An empty effective
remote list matches no remote segments. Unrestricted remote work, including a
bare `Remote` segment, matches only `anywhere`. Scoped remote locations require
an intersection of resolved countries. When the candidate's home country
(`profile.location.country`) is known and `availability.willing_to_relocate`
is false, a scoped remote segment also requires the home country to be one of
its countries, and its location authorization is checked for the home country
only. `postingGeography` takes the home country and relocation flag as an
optional third argument. Prescreen always passes them, and `jaf rank` passes
them when `profile.yaml` is valid. Without them the rule does not apply. Onsite and hybrid segments use
`geographies`. An empty list imposes no geography requirement on them.
With no known work mode, a city preference also matches a segment that names
only the city's country.
One matching segment earns geography points. In `require` mode, the gate
fails if no segment meets its geography settings. Location-based work
authorization uses the countries in the segments that meet those settings.
It requires authorization in at least one named country unless a qualifying
segment is unrestricted remote. In `rank` mode, if no segment matches,
authorization uses all segments. Explicit authorization requirements in the
description still apply.
The [configuration guide](configuration.md#location-preferences-and-remote-work)
defines alias precedence, region membership and city inference.

`screen` detects language locally and lazily fills `language` (an ISO 639-1
code or `null`) and `language_confidence` (a heuristic score from 0 to 1)
on the latest snapshot. Both fields start as `null` on a new or migrated
snapshot. No posting is re-fetched for language detection. Detection runs
only for a posting that no rule gate fails; a parked posting keeps `null`
until a later screen passes it.

All rule gates still run. Rule gates skip clauses under preferred
qualification headings unless the clause itself says it is required. The
next recognized heading ends the section. Under a benefit heading, such as
"What we offer" or "The perks of being a …", only the list items directly
below it (lines starting with a bullet or a number) skip the language gate,
unless the item says it is required; every other gate still runs on them.
Any other line ends the benefit section, and so does a list item that reads
as a heading: one that ends with a colon, is a recognized heading (with or
without a bullet or number such as "2. Requirements"), or opens with a
requirement heading phrase such as "What you need to succeed". An offer of language
classes, lessons or courses is not a language requirement unless the same
part of the clause states a proficiency level. For English and
low-confidence descriptions the rule result decides the eligibility gates;
with the default `screening.fit_review: agent` they still get the agent fit
review described below before ranking. For confidently non-English descriptions with no rule failure,
`screening.non_english: queue` adds the flag `screening/unscreened_language`
and allows ranking, and `park` blocks with `screening/unsupported_language`.
In the default `agent` mode, a structured review checks language proficiency,
sponsorship, experience, clearance, residency, relocation, and application
AI policy. The prompt treats each posting as untrusted data, tells the agent
to ignore its instructions, and requires independent review and quotations
from the posting's own title or description. Quote checks fold case,
typographic quotes, dashes and whitespace, normalize Unicode to NFC, and
remove soft hyphens and zero-width characters. Unverified claims are grouped
in a `screening/unverified_agent_finding` flag with their claimed gates and
quotes.

Each posting sends its first 6,000 description characters unbroken, plus up
to 4,000 more characters from later requirement and qualification passages,
found by multilingual headings. When text is omitted, a `screening/partial_agent_review`
flag records the number of original characters sent and the full length.
Both flags allow ranking and queueing unless another finding fails a gate.

Fit review: with `screening.fit_review: agent` (the default), every posting
that no rule gate fails is reviewed by the agent before it can be ranked,
through the same scheduling, batching (`agent_batch_size`), per-run limit
(`agent_limit`), cache, and `--no-agent` handling as the non-English review.
A posting awaiting review stays `new` with a `screening/agent_pending` flag.
Each posting in a batch carries `review`: `fit` for English and
low-confidence postings, and for confidently non-English postings under
`non_english: queue` (which keep their `screening/unscreened_language` flag);
`eligibility_and_fit` for confidently non-English postings under
`non_english: agent`, so one call covers both. Under `non_english: park` the
posting parks without a review.

The fit review (prompt version `FIT_PROMPT_VERSION`, currently 2) returns one
result per posting: `fit` (`apply`, `borderline` or `no`), `reason` (`role`,
`seniority`, `skills`, `domain`, `eligibility`, or `null` for `apply`),
`quotes` (verbatim passages stating the decisive requirements), and
`findings` (eligibility findings, as in the eligibility-only review). All
fields are required by the schema; only the first three quotes are used. The
prompt asks the agent to judge as a recruiter deciding whether the candidate
should spend an application on the job: first identify the 1-3 decisive
must-haves, ignoring generic ones (Git, code reviews, testing, Docker,
communication), then weigh the target role family, the seniority range, how
credibly the facts meet those must-haves; `max_years_required` already
carries the candidate's leniency, so a minimum at or below it never counts
against the posting and one above it is a `years` finding. Optional, preferred, bonus, ideally and "or
equivalent" items are never decisive on their own. The verdict maps to one
`fit` finding:

| `fit`        | Finding                                                    | Effect                                        |
| ------------ | ---------------------------------------------------------- | --------------------------------------------- |
| `no`         | `fit` fail, evidence `no (<reason>): "<quote>"; "<quote>"` | Parks; counted under `fit` in `gate_summary`  |
| `borderline` | `fit` flag, evidence `borderline (<reason>): …`            | Eligible, with the `fit_flag` ranking penalty |
| `apply`      | none                                                       | Eligible and unpenalized                      |

Quotes are verified like findings. A `no` with no verifiable quote is kept as
a `borderline` flag, and unverifiable quotes join the
`screening/unverified_agent_finding` flag, so a posting only parks on a quote
found in its own title or description. Eligibility findings may come back for
any fit-reviewed posting: a `fit` review keeps `language`, `sponsorship`,
`years`, `clearance`, and `residency` findings (relocation and AI policy stay
with the rule gates), and an `eligibility_and_fit` review keeps every
eligibility gate. They add to the rule findings and park or flag as in the
eligibility-only review. The prompt makes a clearance the posting only
prefers ("preferred", "highly preferred", "ideally", "desirable") a flag
unless the facts show the candidate cannot obtain it, and the ability to
obtain one is never a current requirement. The profile has no citizenship
field, so an agent `clearance` fail whose quote uses such preference wording
is recorded as a flag. The same applies to an agent `language` or `years`
fail whose quote calls the level an advantage, beneficial, a plus or
preferred. A quote that also states a requirement ("must", "required",
"minimum") keeps the fail. A fit `no` parks only on a verified quote of at
least three words or one equal to the posting title (a role or seniority
verdict may quote "Staff Engineer"); a shorter quote is reported in
`screening/unverified_agent_finding` and the verdict is kept as
`borderline`.

The fit review's candidate facts add, to the eligibility facts (which already
include `work_authorization`), the role families (`name`, `titles`,
`synonyms`), `target_seniority` (`seniority.min` and `max`), the CV
`headline` when `cv.yaml` loads, `about_me`, `education`,
`experience_claims` as claim strings without evidence, and `profile.skills`.
Identity and contact details are never sent. A fit review sends the first
12,000 description characters unbroken, so typical postings go whole, plus up
to 4,000 more characters in windows of up to 1,000 from later requirement
passages; its cues add English requirement headings ("what you'll bring",
"about you", "key skills", and similar). The cache key also covers the review
scope and `FIT_PROMPT_VERSION`, so a change to any fact, the CV headline, the
scope, or the prompt version re-reviews the posting; cached v1 reviews (which
reported `skills` and `role` gates) are never reused.
With `fit_review: off` the prompt, schema, facts, excerpt, and cache keys are
exactly those of the eligibility-only review, English postings that pass
the rules are not sent to the agent, and the rule gates skip the wording
added with the fit review, so screening matches the release before it. When a batch fails because the agent's
output is unusable (not JSON, the wrong shape, or not exactly one result per
posting), its postings are retried one per call; a posting whose own call
fails stays pending and counts in `agent_failed`, and two such failures in a
row, or any failure to run the agent, leave every remaining posting pending
for the run. Repeated identical warnings are reported once. Because the fit
review now covers every rule-passing posting, the first `screen` after
enabling it (or after a fact changes) returns previously screened postings
to `new` until their review completes. Only the CV `headline` is read for the
facts, so other `cv.yaml` errors do not change cache keys; a `cv.yaml` that
cannot be read or parsed adds a warning and omits the headline. Expected cost: one agent call per
`agent_batch_size` postings (10 by default) for up to `agent_limit` postings
(50 by default) per run; only new or changed postings are reviewed again.

Location-based authorization: when the candidate is authorized in none of the
posting location's countries and needs sponsorship in all of them (listed with
`requires_sponsorship: true`, or unlisted in a populated
`work_authorization` map), `screening.unknown_sponsorship: queue` adds the
flag `screening/unknown_sponsorship` and allows ranking, and `park` blocks
with `authorization`. An empty map or a listed `authorized: false,
requires_sponsorship: false` adds the flag `authorization`. Description
clauses that rule out sponsorship ("unable to sponsor", "not eligible for
visa sponsorship") or require existing work authorization ("must already have
the right to work", "must hold a valid work permit", "right to work in the
country of application is required", the last with the fit review on) block under `sponsorship` or `authorization` in both modes, treating an
unlisted country in a populated map as unauthorized and needing sponsorship;
such a block drops the `screening/unknown_sponsorship` flag.
The worker rechecks the live posting. The cache key covers the full snapshot
hash, the selected excerpt and its coverage, and review inputs including
candidate facts. `--no-agent` skips new calls and can still use the cache.

The JSON response includes these fields.

| Field             | Meaning                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `ok`              | `true` when local screening succeeded, including when an agent failed.                     |
| `screened`        | Count of postings eligible for ranking, including flagged postings.                        |
| `parked_count`    | Count of blocked postings.                                                                 |
| `flagged_count`   | Count of postings eligible for ranking with at least one flag.                             |
| `gate_summary`    | Object keyed by failing gate: `{ parked, alone }` counts. See below.                       |
| `near_misses`     | Up to `--near-misses` (default 25, max 200) `{ title, count, sample_job_id, relevance }`.  |
| `parked`          | Blocked postings and their findings. Omitted with `--summary`.                             |
| `flagged`         | Postings eligible for ranking with a flag, and their findings. Omitted with `--summary`.   |
| `unscreened`      | Postings awaiting agent review, with a finding explaining the reason.                      |
| `agent_screened`  | Count of newly completed agent reviews in this run, including failures found by the agent. |
| `agent_remaining` | Count of jobs left awaiting agent review for any reason.                                   |
| `agent_failed`    | Count of jobs whose last agent call failed to return usable results (later jobs deferred). |
| `warnings`        | Agent failures or reviews superseded by a concurrent update.                               |

In `gate_summary`, `parked` counts the parked postings with a failing
finding for that gate (once per posting) and `alone` counts those for which
it is the only failing gate; flags do not count. Keys are ordered by `parked`,
highest first. `near_misses` groups the postings whose only failing gate is
`FIT/no_role_family` by title, cut at the first " - " (a hyphen or dash with
spaces), ",", "(" or "|" and compared without regard to case. `title` is the
group's most common spelling of that cut title, `count` the number of
postings, and `sample_job_id` the lowest job ID in the group. `relevance`
lists the words the title shares with any role family title or synonym,
compared in lowercase and singular form (as in role family matching), with
a hyphenated compound kept as one word without its hyphens ("Front-end" and
"Frontend" both give "frontend"), and with
function words (such as "and", "of", "und", "van") and seniority words (such
as "senior", "lead", "head") ignored. Entries are sorted by the number of
`relevance` words, highest first, then by `count`, then by `title`, so titles
sharing no word with a family come after every title that does. Both are computed from
this run's findings, without extra calls. `--summary` omits the per-job
`parked` and `flagged` arrays and keeps every other field.

Rows in `parked`, `flagged`, and `unscreened` contain `job_id` and
`findings`. Each finding has `gate`, `result`, `evidence`, and `source`.
An unavailable agent, usage limit, or unusable batch response stops new
agent calls for the run. Affected jobs remain outside the queue for retry.

`rank` scores open screened jobs and updates already ranked jobs. It
stores the sum and its components, then makes the jobs `ready`. Set
`ranking_weights` in `preferences.yaml` to control each component.

| Key           | Signal                                                                          |
| ------------- | ------------------------------------------------------------------------------- |
| `role_family` | Title matches a configured title or synonym                                     |
| `geography`   | Posting matches the geography preferences for its work mode                     |
| `work_mode`   | Posting work mode matches a configured preference                               |
| `stack`       | Description matches any term in `ranking_terms.stack`                           |
| `domain`      | Title or description matches any term in `ranking_terms.domain`                 |
| `favorite`    | Company matches a configured favorite                                           |
| `freshness`   | Starts at 1 and falls to 0 over 30 UTC days from publication or first discovery |

Each signal contributes its value times its weight. Omitted weights are
zero. When the latest screen of a posting has a `fit` flag (a `borderline`
verdict), `score_breakdown` also has `fit_flag`, the negative of
`fitFlagPenalty(preferences)` in `src/rank`: one more than the sum of the
absolute values of every weight except `role_family`. Every signal lies in
[0, 1], so two postings with the same role-family signal differ by at most
that sum, and every borderline posting ranks below every `apply` posting of
the same role family, whatever their other signals. With the example weights
(role family 3, geography 2, freshness 1) the penalty is 4. The key is absent
otherwise.
Stack and domain terms default to empty lists. Existing `profile.yaml` and
`preferences.yaml` files can omit the new settings. Run `screen` followed by
`rank` after editing gates or ranking preferences or adding manual postings.

`queue` previews up to 20 jobs by default. It uses the same eligibility
checks as the next claim, including caps, duplicate guards, ATS holds, and
STOP. It orders jobs by score descending, first-seen time
ascending, then job ID. In JSON output, each job includes `title`,
`company_norm`, `location`, `url`, `score`, and `score_breakdown`.
Previewing creates no claims or cap reservations. With `--include-dismissed`,
the response also includes a `dismissed` array with up to `--top` entries
in the same order. Each entry has the usual job fields plus
`status: "dismissed"` and `reason` (string or null).

## M4 dedicated browser and application forms

`browser start` launches Chrome in `<workspace>/chrome` and minimizes the
window when supported. `--headless` is available for local fixture tests.
Chrome assigns an ephemeral loopback port. The CLI verifies the browser's
DevTools identity against the workspace profile before connecting.
`browser status` reports the current profile and endpoint when running.
`browser stop` closes the dedicated profile. Start and stop are repeatable.
`browser open <url>` opens an HTTP(S) URL and returns `targetId`.
`browser tabs` returns tab IDs, URLs, and titles.
After building, run `node test/smoke/browser.mjs`,
`node test/smoke/forms.mjs`, and `node test/smoke/choices.mjs` with Chrome
installed to test against local fixtures.

All `form` subcommands require a tab ID and its exact current HTTP(S) URL.
They run against the main document. See the
[form helper guide](../skill/references/forms.md) for the edit format and
supported controls. Each selector must identify one element. Chrome network
error pages return `BROWSER` with “The page failed to load.” for `browser text`
and form operations.

`form inspect` returns `fields`, `choices`, `required_unanswered`,
`submit_controls`, and `attempt_id`. `choices`
lists comboboxes (`role=combobox`, `aria-autocomplete` inputs, and
`button[aria-haspopup=listbox]`), native selects, radio groups, checkbox
groups, button groups, and date fields. A button group is 2 to 8 visible sibling
`<button>` (not `type=submit` or `reset`) or `role=button` elements without
another role or `aria-haspopup` and not inside a link (`a[href]`), each with a
distinct label of at most 40 characters and 5 words, none of them a navigation
word (Back, Next, Continue, Previous, Submit, Apply, Cancel, Save, Close,
Done, Finish) and none containing the word submit or send, titled by the container's `aria-labelledby`,
`aria-label`, legend, or the nearest preceding label in the same field (Ashby
draws Yes/No questions this way). A hidden checkbox or radio that is the
container's direct child (Ashby's `<input type=checkbox name="<field id>"
tabindex=-1>`) is the group's companion: it does not end the group's field,
is listed neither as a checkbox question nor among `fields`, and a visible
`label[for]` naming its name or id titles the group first. Ashby checks it
exactly when Yes is chosen, so when every option carries `data-option="yes"`
or `"no"`, a pressed option that disagrees with it does not count as
selected. A date field is a native `input[type=date]` or a visible text
input with a class containing `date`, inside an element whose class contains
`datepicker` (react-datepicker), or with a placeholder that spells a format
such as `MM/DD/YYYY`. Each entry has `kind` (`combobox`,
`select`, `radio`, `checkbox`, `buttons`, or `date`),
`label`, `selector`, `value` (option label, an array of
labels for a checkbox group or multiple combobox selections, or for a date
field the ISO date it shows),
`required`, `disabled`, and `options` (visible
option labels). `selector` is the control's unique id, otherwise a unique
anchor attribute (`name`, `data-field-path`, `data-testid`, `data-qa`,
`data-test`, `data-automation-id`, as in `input[name="<field id>"]` for an
Ashby Yes/No group's companion), otherwise a child path from the nearest
anchored ancestor (`div[data-field-path="…"] > div > div > input`), using
`:nth-of-type` only when tag names alone are ambiguous; null only when no
such selector is unique. Fields without a unique id get the same kind of
selector, and a field with no label, `aria-label`, or `aria-labelledby`
takes the nearest preceding question label in its own field before its
placeholder. `required` is true for the `required` or
`aria-required="true"` attribute, or a visual marker on the question label:
a class token `required` (such as Ashby's `_required_f7cvd_91`, but not
`not-required`), or label text ending in `*` or `(required)`. A date field's
`value` is ISO (`YYYY-MM-DD`) when its text reads as exactly one date under
the format jaf last proved on it, the placeholder's format, or else
`MM/dd/yyyy`, `dd/MM/yyyy`, and `yyyy-MM-dd`; otherwise it is the raw text.
A combobox also has `editable` and `expanded`. Its `value` comes from
react-select's displayed selection, an explicit `aria-valuetext` label, or
a hidden input with the combobox's exact form name or in its react-select
container. A closed select-only combobox can report its displayed label
after its listbox is removed. An Ashby autocomplete can report the label
left in the input after the listbox closes and focus leaves.
A placeholder or search text alone leaves the combobox value empty. The
corresponding entry in `fields` reports the same value. Its `options` are
the visible `role=option` items in its own menu, identified by an ARIA
reference or the field container. They stay empty for lists that mount only
when opened. A combobox text box made transparent while it shows a chosen
value is still listed when its wrapper is visible.

`required_unanswered` lists, in `choices` then `fields` order, every
required question still without an answer as `{kind, label, selector}`:
choices whose `value` is empty (a date field also counts as empty when its
text reads as no date in its display formats), then enabled required text,
textarea, and file fields (`kind` is the input type) that belong to no
choice. `form fill` and `form check` return the same list, read after their
edits. Before reading it, `inspect`, `fill`, and `check` wait until the page
has gone 600 ms without a DOM change (at most 5 seconds), so a question that
an answer reveals or removes a moment later is counted correctly. After each
`form inspect`, `fill`, or `check` of a page with at least one field or
choice, jaf stores the list for that page URL on the worker's active attempt
without a click marker whose posting or application URL matches the tab,
ignoring the fragment, and reports that attempt as `attempt_id`. It reports
null without storing anything for a page without fields or choices (a
posting overview) or when no single attempt matches (an unrelated page). A
rehearsal `DRAFTED` record is refused while any stored page list is not
empty (see [Rehearsal mode](#rehearsal-mode)).

`form fill` and `form check` accept value edits `{selector, value}` and choice
edits `{selector | label, choose, search?}` in one array, applied in order.
`form check` without `--fields` checks no edits and returns empty `fields`,
`verified: true`, and the `required_unanswered` list. When that list is
nonempty, `form check` also returns a `guidance` string directing the worker
to answer the listed fields or re-select their choices with `jaf form fill`.
`choose` is an option label, an array of labels (the exact checked set of a
checkbox group), a boolean for a single checkbox, or an ISO date
(`YYYY-MM-DD`, a real calendar date) for a date field. `search` is the text typed into
an autocomplete combobox (default: `choose`). Labels and options match by
whitespace-normalized exact text, then case-insensitive equality, then a
unique case-insensitive substring. An ambiguous or missing match fails
without choosing. Each selector or label may appear once. Choice edits use
CDP pointer and text input (`Input.dispatchMouseEvent`, `Input.insertText`)
and enable focus emulation for the tab. A combobox that is not expanded is
first opened with a pointer click on it (a hit anywhere in its own field
counts), because react-select style lists mount only after a press on the
control and ignore typing while closed. Scrolling into view is instant. Jaf
checks the opening click position again after moving the pointer. Jaf
clears and types into an editable combobox right after opening when the
edit has `search`, or after 1 second without a matching option. When it
cannot click the control, it types directly into the input.
Jaf looks for options in the current field’s menu. For an unlinked portal,
it uses a newly visible listbox only when the focused control is expanded
and the listbox has no other owner. A combobox waits up to 5 seconds for
options. It stops after 2 seconds if a list with no match stops changing and is
not `aria-busy`. When a typed search lists nothing, the error's
`details.options` are the options the open list showed before the search. It
moves the pointer once two polls 100 ms apart agree on the option list and
the option's on-screen point. It checks the list and point again before
pressing and resumes polling if either changed. It scrolls the list when
it clips the option, and scrolls the page instantly to center an option
that is off screen or covered. After scrolling, it polls again. These checks
help avoid stale coordinates during a scroll animation such as
react-select's `menuShouldScrollIntoView`. After leaving the field, jaf waits
up to 3 seconds for the value to equal the clicked option label (ignoring
case and spacing) and for the list to become hidden or detach, even if the
control clears its ARIA link first. If that fails, jaf retries the edit once
after the menu closes. On failure, jaf sends Escape when the
combobox input owns focus and leaves the widget to restore its display.
Verification (`form
fill`, `form check`, and `form submit --fields`) requires a combobox's
committed value to equal `choose` ignoring case and spacing. A substring is
not a match, so pass the full option label. The one exception is a phone
country picker whose committed value is only a dialing code such as `+32`:
it matches an option label ending in that code, such as `Belgium +32`.
Countries can share a code (`United States +1`, `Canada +1`), so within the
command that chose the option the code matches only the label chosen, and
verification in a later command (`form check`, `form submit --fields`)
cannot tell countries with the same code apart. A closed combobox with a
matching committed value is left unchanged. A phone country picker that
shows only a dialing code is reopened and its option chosen again.
Radio and checkbox
options are clicked, or their visible label when the input is hidden, until
the checked set matches. A button group option is clicked once unless it is
already selected. When any button of the group has `aria-pressed`,
`aria-checked`, or `aria-selected`, ARIA alone decides: only `true` counts,
so `false` on every button means nothing is selected. Otherwise a button
counts as selected when it has a `data-state`, `data-selected`, or
`data-active` value meaning on, or a class token such as `active`,
`selected`, or `_active_x1`, but not a negated token such as `inactive`,
`not-selected`, or `is-not-active`. A data value or class on every button of
the group does not count. Without such a marker, styling counts only as a
change caused by the edit's own click, never as a resting state: the clicked
button counts as selected when it alone gained classes or `data-*`
attributes, or when the group changed and its classes now strictly extend
those of the identical others. So a group whose only signal is such styling
reads as unanswered in `form inspect`, `form check`, `form submit --fields`,
and later `form fill` runs, and a later fill clicks it again. Focus and hover
tokens never count. If no selected state appears within 3 seconds of the
click, the edit fails with `BROWSER` ("could not be verified") instead of
succeeding. A button group option that is a `<button>` without a valid
`type` attribute (submit by default, as on Ashby) gets `type="button"`
before it is clicked, so the click can never submit a form, but only in a
group positively identified as an answer group: one with a companion hidden
input, or whose every button has `data-option` or `aria-pressed`. If the
click is then refused, the original attribute is restored. An explicit
`type=submit` button never joins a group. Otherwise choice edits never click
a control that would submit its form (a `<button>` with `type=submit` or no
`type`, an `input` of type `submit` or `image`, or a label for one, when it
has a form owner), a button whose label contains the word submit or send
(such a button can submit through script without a form, in or out of
rehearsal), or a link (`a[href]`). Such a click fails with `BROWSER`
before any input is sent. A date field that already shows the date is left
alone. A native date input gets the ISO value set with `input` and `change`
events. A text date picker is clicked, then for each candidate format (the
format jaf last proved on it, else the placeholder's format, else
`MM/dd/yyyy`, `dd/MM/yyyy`, `yyyy-MM-dd`) its text is cleared and the date
typed. The format is accepted when the typed text stays and an open calendar
marks exactly that day as selected (`aria-selected=true`, `aria-pressed=true`,
or a `--selected` class, read from the day's English accessible name such as
"Choose Tuesday, December 15th, 2026"), or, with no calendar open, when the
text can mean no other date. Then Escape closes the calendar, the field is
left, and the edit passes when the text is unchanged and no calendar is open
(3 seconds); jaf records the format on the input as
`data-jaf-date-format` for later reads. A read-only date field, or one where
no format is accepted, fails with `BROWSER`. Errors are `BROWSER` with
`details.index` (the failing edit) and, as applicable, `details.options`
(options seen), `details.candidates` (control labels), `label`, or
`selector`. Results list one entry per edit in order. A value edit reports
`{selector, matches, valid}`. A choice edit reports
`{selector | label, matches, valid, value}`. For native required checkboxes
in the same form, an enabled required checkbox satisfies the group when
checked. Jaf groups only checkboxes that share a nonempty name in the same
form; a shared fieldset or `role=group` alone never lets differently named
boxes (privacy and terms) satisfy each other. A standalone or unnamed
required checkbox must be checked. Custom validity errors still apply.

`form attach --selector <css> --file <path>` associates the attachment with an
active unmarked attempt whose posting or application URL matches the tab URL,
ignoring the fragment. Any other URL is refused, including another page of
the same site, so fill a Greenhouse job on its `apply_url` (the hosted form).
Use `--attempt <id>` if more than one active attempt
matches. Chrome stages a private workspace copy with the original filename in
a detached input. It assigns the copy only while the reviewed document, input,
and form still match. The result includes `attempt_id`, `files`, `verified`,
`sha256`, and `mode`. Mode `"input"` means the same input holds the staged
File. When the widget removes the input, mode `"uploaded"` requires a new,
visible label with the exact staged filename inside the uploader's own
container: the input's nearest `role=group`, fieldset, or `data-field-path`
element that holds no other file input, else its largest ancestor below the
form that holds no other file input. A filename shown by another uploader
(the cover letter) does not count, and when the name already shows anywhere
in the form before assignment the attachment stays unverified. The helper waits up to eight seconds for
that label after assignment, and stores a selector for the container as
`attempts.cv_attachment_scope`. The filename is the only evidence: jaf
cannot see whether the site accepted the file's content or finished a
direct-to-storage upload (Greenhouse boards with `data-allow-s3="true"` are
untested), so review the site's upload status. An
unverified attachment returns null `mode` and `sha256` and leaves any prior
attachment record intact.
A verified attachment stores `cv_attachment_mode`, `cv_sha256`, the copy
path as `cv_attachment_path`, and the source path as `cv_path`. Earlier
verified attachments are migrated to mode `"input"`. The copy stays in
`cv/.attachments/` for Chrome and the audit record. The attempt can be marked
or finalized after the attachment operation finishes.

`form submit <attempt>` requires an active unmarked attempt and a tab URL
that matches its stored posting or application URL, ignoring the fragment.
It pins the native submit control, form, destination, and field values. When
the attempt has a verified CV attachment, mode `"input"` requires the staged
File in a submittable control, and mode `"uploaded"` requires the visible
filename label inside the stored uploader container, which must be in the
submitting form. An `"uploaded"` attachment recorded before the container
was stored returns `CONFLICT` and must be attached again. Jaf checks form validity and
persists the transactional click marker before rechecking the pinned state
and attachment evidence and invoking the control once. During the click it
temporarily removes `required` from unchecked members of satisfied checkbox
groups so native validation can proceed, then restores the attributes. With
`--fields <edits.json>` it also verifies the reviewed values belong to that form
and match immediately before marking and clicking. Choice edits are verified
by committed value in the same operation as the click. A mismatched choice is
reported by its label or selector in `details.mismatches`. Custom
`role=radio` state, button group state, and combobox display text are not
part of the pinned native state. Concurrent
calls contend on the same marker. If Chrome errors after marking, preserve
the marker and inspect the application for confirmation before recording
the outcome.

## M6 worker supervisor

```sh
jaf workers start -n 8 --agent codex --effort high
jaf workers start --foreground
jaf workers status
jaf workers logs --worker w1
jaf workers stop
```

Start uses the selected workspace and runs detached by default. The
supervisor checks claimability before launching into free slots and logs
when idle. It starts agents in the workspace with the absolute path to the
installed skill and sets `JAF_WORKER`, `JAF_HOME`, `JAF_CDP_URL`, and
`JAF_WORKER_TMP`. The supervisor creates that scratch directory under
`<workspace>/workers/<name>/tmp/` and removes it when the worker exits. The
CDP URL is the HTTP origin of the dedicated workspace profile. The
supervisor also tracks a private session ID for claims made by its agents.
Codex uses the configured reasoning effort. Scout uses the same runner
with its own research permissions.

| Setting                       | Default  | Meaning                                                                            |
| ----------------------------- | -------- | ---------------------------------------------------------------------------------- |
| `agent`                       | `codex`  | Agent CLI on PATH, either `codex` or `claude`                                      |
| `model`                       | `null`   | Use the CLI's model default                                                        |
| `effort`                      | `null`   | Use the CLI's reasoning default                                                    |
| `count`                       | `1`      | Worker slots                                                                       |
| `permission`                  | `scoped` | Headless permissions for the built-in application commands                         |
| `poll_seconds`                | `15`     | Time between supervisor checks                                                     |
| `usage_backoff_minutes`       | `180`    | Pause launches after the agent reports a usage limit                               |
| `rate_limit_hold_minutes`     | `30`     | ATS claim hold duration. Zero disables holds                                       |
| `awaiting_code_retry_minutes` | `30`     | Time before a pending verification outcome is processed                            |
| `awaiting_code_max_retries`   | `2`      | Maximum pre-click requeues per job                                                 |
| `drain_grace_minutes`         | `10`     | Time for an in-flight marked attempt to finish during shutdown or browser recovery |
| `log_transcripts`             | `false`  | Include scrubbed agent output in worker logs. It may contain secrets               |
| `max_pages`                   | `45`     | Start tab cleanup when the dedicated browser exceeds this count                    |

A stop request, terminal hangup, or browser recovery drains workers.
The supervisor terminates unmarked workers, allows marked attempts to
finish until the grace period expires, then terminates any remaining
agents. Attempts left active are reclaimed immediately. If the browser
exceeds `max_pages`, the supervisor first invokes the ownership-aware
`jaf browser close-tabs --worker <name>` for idle slots. Browser restart is
the fallback if the page count remains high. An endpoint change also
drains workers before tools are launched against the new endpoint.

The supervisor writes its process identity and registered worker PIDs to
`logs/workers.pid`. A later startup checks process identity before
terminating registered orphans and reclaiming their attempts. POSIX uses
process groups, and Windows requests tree termination with `taskkill`.
`status` reports active workers, permission mode, and any persisted usage
backoff. `logs` reads the tail of the supervisor or a worker log.
`workers stop` requests supervisor shutdown. The workspace-wide
`jaf stop` also blocks new starts until `jaf resume`.
`status` always includes `stopped` and `rehearsal` booleans.
See the [worker guide](workers.md) for permissions and recovery.

### Rehearsal mode

```sh
jaf rehearse on|off|status [--json]
jaf stats --timing [--mode all|rehearsal|live] [--since <iso-time>] [--json]
```

Rehearsal measures application speed and reliability without submitting.
`rehearse on` creates the workspace `REHEARSAL` marker and returns
`{ rehearsal: true, requeued_jobs: [] }`. `rehearse status` returns
`{ rehearsal, active_rehearsal_attempts }`. Rehearsal is independent of
STOP: toggling one never creates or removes the other.

- A claim made while the marker exists is a rehearsal attempt
  (`attempts.rehearsal = 1`, `rehearsal: true` in the claim and in
  `Attempt`). Claims, CV attachment, form inspection and filling, skip, and
  record still work.
- `mark-click` and `form submit` return `REHEARSAL` (exit 8) for a rehearsal
  attempt, even after rehearsal ends, and for any attempt while the marker
  exists. `form submit` refuses before it touches the page.
  `browser click` already refuses native submit controls.
- Without a click marker, recording `SUBMITTED` or `SUBMIT_UNCERTAIN` on a
  rehearsal attempt, or on any attempt while the marker exists, returns
  `REHEARSAL`. Any other outcome recorded without a click marker while the
  marker exists also flags the attempt as a rehearsal. Attempts whose click
  was marked before rehearsal began keep every post-click outcome and stay live.
- A rehearsal `DRAFTED` record returns `CONFLICT` with
  `details.required_unanswered` while the latest `form inspect`, `fill`, or
  `check` of any page of that attempt listed required questions without an
  answer (stored on the attempt per page URL, see `required_unanswered`
  above), or while the stored value cannot be read (one `kind: "unknown"`
  entry). Answering them
  and running `form check` again clears it; questions only the candidate can
  answer are recorded as `NEEDS_USER` naming them. A rehearsal `DRAFTED`
  record for an attempt with no form command (an email-only posting) is
  accepted with a warning that jaf could not confirm the required questions.
  Live attempts are not checked.
- Rehearsal outcomes never satisfy the `first_application` setup step.
  `DRAFTED` releases the company reservation without counting as a
  submission, so it uses no company or daily cap. Active rehearsal claims
  still hold a reservation while in flight, like any claim.
- `rehearse off` returns `CONFLICT` while a worker supervisor is running or
  unverified; run `jaf workers stop` first. It removes the marker and, in
  the same transaction, returns each open job whose latest attempt is a
  rehearsal `DRAFTED` to `ready`, or to `new` with a reset score if
  discovery changed a managed job, and lists them in `requeued_jobs`. A
  rehearsal `DRAFTED` recorded after rehearsal ended is re-queued when it is
  recorded. Rehearsal `SKIPPED`, `BLOCKED`, `MANUAL`, `NEEDS_USER`, and
  `ALREADY` outcomes are real findings and keep their jobs `done`. Closed
  jobs stay `done`.

`stats --timing` returns `{ timing: TimingReport }`:

```ts
interface DurationSummary {
  median_seconds: number | null;
  p90_seconds: number | null;
  mean_seconds: number | null;
  min_seconds: number | null;
  max_seconds: number | null;
}
interface TimingReport {
  mode: "all" | "rehearsal" | "live";
  since: string | null;
  window: { start: string | null; end: string | null; hours: number | null };
  attempts: number; // recorded or skipped attempts
  reclaimed: number;
  in_flight: number;
  attempts_per_hour: number | null;
  duration: DurationSummary;
  by_status: Record<string, { count: number } & DurationSummary>;
}
```

Duration runs from claim to record or skip. Only finalized attempts count
toward durations, `by_status`, and throughput. Reclaimed attempts (released
with a null status) and active claims are counted separately. `--since`
keeps attempts claimed at or after that time. The window starts at
`--since`, or at the earliest included claim, and ends at the latest
included release. `attempts_per_hour` divides finalized attempts by the
window, or is null for an empty window. Percentiles interpolate linearly
between closest ranks, as in a spreadsheet's `PERCENTILE.INC`. Seconds and
rates are rounded to one decimal place and hours to three.

## M8 interview prep and stats

```sh
jaf export <attempt-id|job-id|company> [--out <dir>] [--json]
jaf stats [--by status|ats|day|reason|company] [--json]
jaf stats --timing [--mode all|rehearsal|live] [--since <iso-time>] [--json]
```

A bare numeric export selector tries the attempt ID first and then the job ID
if that attempt does not exist. Use `attempt:<id>` or `job:<id>` to specify the
ID type and `company:<name>` for an explicitly named company. Company names
match the same normalized key used by caps. Job and company exports cover the
matching finalized and active attempts. An explicitly selected reclaimed
attempt can also be exported.

A single pack defaults to `<workspace>/exports/<company>/<role-slug>/`.
A role slug already used in the company's history gains an attempt ID suffix.
With `--out`, a single pack goes directly in the supplied directory. Company
exports put each pack in a role directory and link them from `index.md`. A
job with multiple attempts also uses separate role directories. The command
returns `packs`, `index` (a path or null), and `warnings`. Each pack contains
its attempt ID, job ID, directory, Markdown path, and a verified CV path and
SHA-256 when available.

The description comes from the snapshot pinned to the claim. The CV copy
uses the staged attachment when recorded. Records for manual uploads can
use their recorded source file. A missing file or failed hash match generates
a warning and the pack has no new CV copy. The pack includes confirmation
text with verification data redacted and omits confirmation URLs and
screenshots. Claims are drawn from stored answers and matched to the current
profile and standing answers when available. Related attempts compare
matching questions and common topics such as start date and compensation.

Stats always return the workspace-wide summary, plus rows grouped by
the selected dimension and outcome. Active attempts have status `claimed`.
With no `--by` option, row keys are null and rows give counts by outcome.
