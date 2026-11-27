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
  languages: { language: string; level: string }[];
  education: {
    institution: string;
    qualification: string;
    field?: string;
    graduation_year?: number;
  }[];
  experience_claims: { claim: string; evidence: string }[];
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
  exclusions: { titles: string[]; companies: string[]; specialties: string[] };
  geographies: string[];
  work_modes: WorkMode[];
  seniority: { min: Seniority | null; max: Seniority | null };
  max_years_required: number | null;
  ranking_weights: Record<string, number>;
  ranking_terms: { stack: string[]; domain: string[] };
  favorites: string[];
  caps: { per_company: number; daily: number | null };
  workers: {
    agent: "codex" | "claude";
    model: string | null;
    effort: string | null;
    count: number;
    permission: "safe" | "unattended";
    poll_seconds: number;
    usage_backoff_minutes: number;
    rate_limit_hold_minutes: number;
    awaiting_code_retry_minutes: number;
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
  getJob(jobId: number): Job | null;
  getSnapshot(snapshotId: number): JobSnapshot | null;
  getLatestSnapshot(jobId: number): JobSnapshot | null;
  getAttempt(attemptId: number): Attempt | null;
  getAnswers(attemptId: number): Answer[];

  claimNext(options: ClaimOptions): Claim | null;
  markClick(
    attemptId: number,
    formUrl?: string,
    expectedAttachment?: string | null,
  ): Attempt;
  record(
    attemptId: number,
    input: RecordInput,
  ): Promise<Attempt & { warnings?: string[] }>;
  skip(attemptId: number, input: SkipInput): Attempt;
  reclaimStale(maxAgeMinutes: number): ReclaimResult;
  refreshAtsHolds(holdMinutes: number): { ats: string; until_at: string }[];
  requeueAwaitingCode(delayMinutes: number): number[];
  setStopped(stopped: boolean): void;
  stats(by?: StatsGroup): StatsRow[];
  statsReport(by?: StatsGroup): { rows: StatsRow[]; summary: StatsSummary };
}

interface ClaimOptions {
  worker: string;
  caps: { per_company: number; daily?: number | null };
}
interface Claim {
  job: Job;
  snapshot: JobSnapshot | null;
  attempt_id: number;
  claim_token: string;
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
  skipped_by_reason: Record<string, number>;
  blocked: number;
}
```

- Open one connection per caller or process and call `close()` after pending
  operations finish. Writes use SQLite WAL, a five-second busy timeout, foreign
  keys, and `BEGIN IMMEDIATE`. `open` migrates older databases and defaults to
  requiring an existing file. `check` checks the current schema version and
  SQLite integrity using a read-only connection. Add numbered migrations in
  order and keep released migrations immutable.
- IDs are positive integers. Timestamps in stored rows are UTC ISO strings.
  Snapshots are newest first by `fetched_at`, then by descending ID. A claim
  pins the chosen snapshot ID in its attempt and may return `null` for the
  snapshot if none exists. Missing single rows return `null`. Answer lists are
  sorted by `ord` and may be empty.
- Claiming checks STOP and active ATS holds inside the write transaction. It
  selects ready, open jobs ordered by descending `score`, ascending
  `first_seen_at`, then ascending ID. The company cap counts active
  reservations and all submissions.
  The optional daily cap counts all active reservations plus UTC-day
  submissions. Active attempts, any attempt with a click marker, and
  `SUBMITTED` or `SUBMIT_UNCERTAIN` attempts block duplicates across ATSs.
  Both the attempt's `claim_fingerprint` and the linked job's current
  fingerprint are checked. The upgrade fills in older attempts using the
  linked job's fingerprint at migration time. Selection, the UUID claim token,
  attempt creation, job transition, reservation, and audit event commit
  together. An empty eligible queue returns `null`.
- `markClick` requires an active attempt and an absent STOP marker. It persists
  the pre-click timestamp once. If a form URL is provided, it checks the
  current posting and application URLs within the same transaction. If an
  expected attachment path or null is provided, it also checks the current
  attachment. A second call returns `CONFLICT`. After a
  marked attempt is interrupted, inspect the application before taking any
  further action. `setStopped` serializes writes to STOP with claim and mark
  transactions. An already marked action can finish and outcomes can still be
  recorded while stopped.
- Record and skip finalize a claim in one transaction. After a click marker,
  allowed outcomes are `SUBMITTED`, `SUBMIT_UNCERTAIN`, `ALREADY`, and
  `AWAITING_CODE`. Other outcomes and `skip` return `CONFLICT` and leave the
  attempt active. Use `SUBMIT_UNCERTAIN` when the result of the click is unclear.
  `record` uses the attached CV hash when available and resolves CV and
  screenshot paths from the current process directory. Evidence and skip notes go into
  `confirmation_text`. Answers retain their JSON values and zero-based input
  order. Every outcome releases the reservation. `SUBMITTED` also increments
  the company's submitted count and sets `submitted_at`. Finalized jobs are
  `done`. Finalizing a released attempt returns `CONFLICT`.
- `reclaimStale` considers active attempts strictly older than the threshold.
  It releases the reservations, sets `released_at` and returns the IDs of the
  attempts it changed. Unmarked jobs return to `ready` at their prior score.
  If discovery changed the inputs to screening or ranking for a managed job
  during the claim, the job returns to `new` for screening and ranking.
  The released attempt status stays null. Marked attempts become
  `SUBMIT_UNCERTAIN` and the jobs become `done`.
  A continuing worker holding a released attempt ID receives `CONFLICT`.
- `refreshAtsHolds` uses recent `BLOCKED` attempts with rate-limit evidence in
  the recorded reason or evidence text. It recognizes HTTP 429, rate-limit
  wording, and “too many requests.” The latest matching release per ATS sets an
  expiration at release time plus the configured window. The supervisor
  refreshes the holds each poll. `next --claim` and `queue` exclude held ATSs
  until the expiration, even when the supervisor is offline.
- `requeueAwaitingCode` returns the attempt IDs whose jobs it re-queued. It
  considers the latest, finalized, unmarked attempt on each open, done job.
  After the configured delay, these jobs return to `ready`, or to `new` if
  discovery changed screening or ranking inputs. The original attempt and its
  answers stay in the audit history. The next claim creates a fresh attempt
  and may need a new application tab. A post-click code request keeps its
  duplicate guard and requires manual follow-up on the existing attempt.
- Events are appended in the same transaction as the change. `kind` is
  `job.added`, `attempt.claimed`, `attempt.click_marked`, `attempt.recorded`,
  `attempt.reclaimed`, `attempt.submit_uncertain`, or
  `attempt.code_retry_queued`. `ref` is the decimal job or attempt ID as a
  string. Attempt event payloads include `job_id`, and
  `attempt.recorded` also includes `status` and `reason`. Job event payloads
  include `ats`.
- Stats return observed counts by status and optional key. UTC day is the
  submission, release, or claim date, in that order. Reason grouping uses
  `null` for rows without a reason. Company grouping uses the normalized
  company name. Reclaimed unmarked attempts are omitted. `statsReport`
  reads the grouped counts and workspace-wide summary under one snapshot.

### Developer seeding

`jaf jobs add --json <file>` accepts one job. This development command is
available in the compiled CLI. Its JSON shape also defines the Store's
`addJob` input.

```json
{
  "board": {
    "ats": "ashby",
    "slug": "example-company",
    "company": "Example Company",
    "url": "https://example.com/jobs"
  },
  "job": {
    "ats_job_id": "example-1",
    "title": "Software Engineer",
    "url": "https://example.com/jobs/1",
    "score": 10
  },
  "snapshot": {
    "source": "manual seed",
    "description": "Build a library catalog."
  }
}
```

An existing board is reused by `(ats, slug)` when the normalized company
matches. `board.added_by` defaults to `jobs add`. Jobs are unique by
`(ats, ats_job_id)`. Another seed with that key returns `CONFLICT`.
Optional job fields are `apply_url`, `location`, `work_mode`, `posted_at`,
`first_seen_at`, `closed_at`, `score`, `score_breakdown`, and `status`.
Score defaults to zero, score breakdown to an empty object, and status to
`ready`. Seeds accept `new`, `screened`, `ready`, and `parked`. The snapshot
is optional and accepts an optional `fetched_at`. Missing first-seen and
fetched times default to the current time. Snapshot hashes are SHA-256 of UTF-8
descriptions. `normalizeIdentity` applies NFKC, lowercasing, and whitespace
normalization. Company normalization also treats punctuation as separators
and removes recognized trailing legal suffixes such as Inc, Ltd, GmbH,
B.V., SAS, and LLC. The fingerprint is the JSON-encoded pair
`[company_norm, title_norm]`. Companies that normalize to the same key share
the company cap and the upgrade merges their existing counts. Screening
exclusions and ranking favorites use the same normalized company keys.

### Status and reason values

- Job state is `new`, `screened`, `ready`, `claimed`, `done`, or `parked`.
- Record accepts `SUBMITTED`, `SUBMIT_UNCERTAIN`, `ALREADY`,
  `AWAITING_CODE`, `DRAFTED`, `BLOCKED`, `MANUAL`, and `NEEDS_USER`.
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
named variants that select entries by ID. The `default` variant includes every
entry. Variant selection preserves canonical section and entry order.

The command returns `builds: Array<{ variant: string; path: string; sha256: string }>`.
PDFs are saved under `cv/` with their SHA-256 in the filename. Build the
`suggested_cv_variant` returned by `next`, then pass the actual variant to
`record --cv-variant`. With a verified `form attach`, `record` uses the stored
source path and attachment hash, and `--cv-path` can be omitted. If the source
has changed or is unreadable, `record` returns a warning with the original
attachment hash. For manual uploads without attachment metadata, `--cv-path`
records a hash of the file at record time. An unknown variant returns
`NOT_FOUND`, and malformed YAML or references return `INVALID_CONFIG`.

## CLI output and errors

All commands accept `--json` and write a single compact JSON object to stdout.
The default success output is indented JSON, with text for help. For
`jobs add --json <file>`, the flag takes the seed file and enables compact
output. The global form `jaf --json jobs add --json <file>` is also supported.

Success includes `"ok": true` plus the command's fields. `next` adds
`suggested_cv_variant` from the same role-family matcher used by ranking.
An exact normalized title or synonym wins before a whole-phrase match.
Within either match type, configuration order breaks ties. On an empty queue, all five
`next` result fields are null and exit code is zero. `record` reads a JSON
array of `AnswerInput` and returns the finalized `attempt`. Use `[]` when
no questions were answered. `doctor` reports `node`, `config`, `database`,
`codex`, `claude`, `chrome`, and `browser` checks. Missing programs are warnings.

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

Store business errors are instances of `JafError` from `src/errors.ts`.
Underlying SQLite and filesystem operations may throw native errors. The CLI
maps those to its error shape and exit code.

## M2 board registry and discovery

```sh
jaf boards add lever example --company "Example" --region eu
jaf boards list [--ats <ats>]
jaf boards validate [<ats> <slug>]
jaf boards import <pack.json|example>
jaf scout [--count <1–100>]
jaf discover [--ats <ats> [--slug <slug>]]
```

A board pack has `version: 1` and a `boards` array of objects with `ats`,
`slug`, `company`, and optional `region`. Supported ATS values are
`ashby`, `greenhouse`, `lever`, `recruitee`, and `workable`. Lever
defaults to the global region and accepts `eu` for an EU-hosted board.
The [example pack](../data/boards.example.json) shows the JSON format.

`boards add`, `boards import`, and `scout` register a board after a
successful public feed read. Empty feeds are accepted. `boards validate`
checks the feed again and reports its posting count. `discover` refreshes
registered active boards. Untargeted discovery reports how many manually
seeded or unsupported boards it skipped. Register a supported seed board by
using the same ATS, slug, and company with `boards add`.

Scout reads `preferences.yaml` and uses its configured Codex CLI or Claude
Code agent. The prompt contains role, location, work mode, seniority, company,
and exclusion preferences. The result carries an evidence URL for each
proposal, and the registry independently validates the ATS feed. The count is
an upper limit and defaults to 100.

Successful discovery reports `fetched`, `added`, `refreshed`, `closed`, and
`snapshots` per board. Jobs are upserted by ATS and posting ID. Newly discovered
jobs start in `new`. Changes to a screened posting's title, location, work
mode, publication date, or description reset an unclaimed job to `new`.
Reopening a screened posting also resets it to `new`. Snapshots store
description text and are appended when that text changes.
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
- [Recruitee public offers API](https://docs.recruitee.com/reference/offers)
- [Workable public published-jobs endpoint](https://help.workable.com/hc/en-us/articles/115012771647-Using-the-Workable-API-to-create-a-careers-page)

Batch commands report individual failures with successful results. A batch
with any failed board exits with `DISCOVERY` (6). For JSON output, the results
and failures are in `error.details`. Successful boards in the same batch are
persisted. A failed refresh leaves that board's prior jobs and timestamp intact.

## M3 prescreen and rank

```sh
jaf discover
jaf screen
jaf rank
jaf queue [--top <count>]
```

`screen` uses the latest description snapshot from discovery. It checks open
and closed jobs with status `new` or `screened` and revisits jobs with
previous screen results. Passing jobs become `screened` or keep their
existing `ready` status. A blocked job becomes `parked`. The response
contains a passing count and the parked job IDs with evidence. The
`screens` table retains each changed result. A later pass allows a parked
job to be ranked.

Gates check closure, description availability, configured title, company
and specialty exclusions, known work mode, and recognizable title seniority.
Description checks look for explicit language, minimum experience,
work-authorization, sponsorship, current security-clearance, country
residency, and application AI-policy requirements. The checks recognize
English-language wording and common language names. Add current security
clearances to `profile.yaml` as `security_clearances`, for example
`[Top Secret]`. Missing authorization entries and ambiguous country
references leave authorization for later review. A missing description
parks the job until a subsequent discovery run supplies one.

`rank` scores open screened jobs and updates already ranked jobs. It
stores the sum and its components, then makes the jobs `ready`. Set
`ranking_weights` in `preferences.yaml` to control each component.

| Key           | Signal                                                                          |
| ------------- | ------------------------------------------------------------------------------- |
| `role_family` | Title matches a configured title or synonym                                     |
| `geography`   | Posting location matches a configured place or country                          |
| `work_mode`   | Posting work mode matches a configured preference                               |
| `stack`       | Description matches any term in `ranking_terms.stack`                           |
| `domain`      | Title or description matches any term in `ranking_terms.domain`                 |
| `favorite`    | Company matches a configured favorite                                           |
| `freshness`   | Starts at 1 and falls to 0 over 30 UTC days from publication or first discovery |

Each signal contributes its value times its weight. Omitted weights are
zero. Stack and domain terms default to empty lists. Existing
`profile.yaml` and `preferences.yaml` files can omit the new settings.
Run `screen` followed by `rank` after editing gates or ranking
preferences. Use `jaf jobs add` with a `ready` seed to supply a manually
scored job.

`queue` previews up to 20 jobs by default. It uses the same eligibility
checks as the next claim, including caps, duplicate guards, ATS holds, and
STOP. It orders jobs by score descending, first-seen time
ascending, then job ID. Previewing creates no claims or cap reservations.

## M4 dedicated browser and application forms

`browser start` launches Chrome in `<workspace>/chrome` and minimizes the
window when supported. `--headless` is available for local fixture tests.
Chrome assigns an ephemeral loopback port. The CLI verifies the browser's
DevTools identity against the workspace profile before connecting.
`browser status` reports the current profile and endpoint when running.
`browser stop` closes the dedicated profile. Start and stop are repeatable.
`browser open <url>` opens an HTTP(S) URL and returns `targetId`.
`browser tabs` returns tab IDs, URLs, and titles.
After building, run `node test/smoke/browser.mjs` and
`node test/smoke/forms.mjs` with Chrome installed to test against local fixtures.

All `form` subcommands require a tab ID and its exact current HTTP(S) URL.
They run against the main document. See the
[form helper guide](../skill/references/forms.md) for the edit format and
supported controls. Each selector must identify one element.

`form attach --selector <css> --file <path>` associates the attachment with an
active unmarked attempt whose posting or application URL matches the tab URL,
ignoring the fragment. Use `--attempt <id>` if more than one active attempt
matches. Chrome stages a private workspace copy with the original filename in
a detached input. It assigns the copy only while the reviewed document, input,
and form still match.
A verified attachment stores its SHA-256, its copy path as
`cv_attachment_path`, and its source path as `cv_path`. The copy stays in
`cv/.attachments/` for Chrome and the audit record. The attempt can be marked
or finalized after the attachment operation finishes.

`form submit <attempt>` requires an active unmarked attempt and a tab URL
that matches its stored posting or application URL, ignoring the fragment.
It pins the native submit control, form, destination, and field values. When
the attempt has a verified CV attachment, the form must contain that staged
copy. It checks form validity and persists the transactional click marker
before rechecking the pinned state and invoking the control once. With
`--fields <edits.json>` it also verifies the reviewed values belong to that form
and match immediately before marking and clicking. Concurrent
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

Start uses the selected workspace and runs detached by default. The supervisor
keeps up to the configured count alive with names such as `w1` and `w2`.
It starts agents in the workspace, supplies an absolute path to the installed
`skill/SKILL.md`, and sets `JAF_WORKER`, `JAF_HOME`, and `JAF_CDP_URL`.
The CDP URL is the HTTP origin of the dedicated workspace profile. Codex
uses the configured reasoning effort. Scout uses the same runner with its own
research permissions.
On Windows, doctor and the launchers look for native executables and can
resolve forwarding batch shims to a native executable or an npm-style Node
entry point. Chrome and Chromium use native browser executables. On macOS,
both browser bundles are discovered in system and user Applications folders.

| Setting                       | Default | Meaning                                                              |
| ----------------------------- | ------- | -------------------------------------------------------------------- |
| `agent`                       | `codex` | Agent CLI on PATH, either `codex` or `claude`                        |
| `model`                       | `null`  | Use the CLI's model default                                          |
| `effort`                      | `null`  | Use the CLI's reasoning default                                      |
| `count`                       | `1`     | Worker slots                                                         |
| `permission`                  | `safe`  | Use the agent CLI's normal permission checks                         |
| `poll_seconds`                | `15`    | Time between supervisor checks                                       |
| `usage_backoff_minutes`       | `180`   | Pause new launches when the selected agent reports a usage limit     |
| `rate_limit_hold_minutes`     | `30`    | Hold an ATS after a rate-limit outcome. Zero disables holds          |
| `awaiting_code_retry_minutes` | `30`    | Re-queue the job after a pre-click `AWAITING_CODE` outcome           |
| `max_pages`                   | `45`    | Restart the dedicated browser when its page count exceeds this value |

**Warning.** Explicitly setting `workers.permission: unattended` in
`preferences.yaml` bypasses the selected agent's approval and sandbox or
permission checks. Commands can act with the local account's access. Review
the workspace, browser session, and candidate authorization before opting in.

The supervisor reclaims claims older than 60 minutes. If DevTools is
unreachable or Chrome has too many pages, it shuts down workers before
attempting to restart the dedicated browser. A hung Chrome launched by the
current supervisor can be terminated by the supervisor. If a Chrome process
started elsewhere is unresponsive and still owns the workspace profile, close
that process before expecting the restart to succeed. Browser and agent
sessions can contain private data. Keep workspace logs private.

The supervisor records its PID and worker list in `logs/workers.pid`.
`status` reports the active workers and any usage backoff deadline. Backoff
persists across supervisor restarts for the affected CLI. `logs` reads the
tail of `logs/workers.log` or `logs/worker-<name>.log`. `workers stop` requests
shutdown of the current supervisor. The workspace-wide `jaf stop` also
shuts down the supervisor and blocks starts until `jaf resume`. Use
`workers start` to launch a new supervisor after shutdown.

## M8 interview prep and stats

```sh
jaf export <attempt-id|job-id|company> [--out <dir>] [--json]
jaf stats [--by status|ats|day|reason|company] [--json]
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
