# Application workers

Workers are background agents that each follow the
[application skill](../skill/SKILL.md). Finish setup first, including one
supervised application claimed with `jaf next --claim --worker operator`
(optionally with `--job <id>` for a job the user picked; workers never pass
`--job` and always claim the top of the queue).
`jaf setup status` shows `first_application` as done after a `SUBMITTED`,
`SUBMIT_UNCERTAIN`, or `ALREADY` outcome.
The [setup skill](../skill/setup/SKILL.md) and the
[operating manual](operating.md) cover that flow. Install the selected agent
CLI on PATH and use `jaf doctor` to check the setup. Workers run `jaf` from
PATH; the supervisor writes a launcher for the running build to
`<workspace>/bin` and puts it first on each worker's PATH, so a source checkout
without a global install works. A worker that exits without claiming a job
pauses further launches with a doubling backoff (15 seconds up to 5 minutes);
set `workers.log_transcripts: true` to see why. Start
workers only when the candidate has authorized applications without
per-application review.

```sh
jaf workers start -n 1
jaf workers status
jaf workers logs
jaf workers logs --worker w1
jaf workers stop
```

The supervisor runs in the background. Use `jaf workers start --foreground`
to keep it attached to your terminal. It starts an agent only when an eligible
job could fill a free slot. The queue can change between that check and the
agent's claim. The `-n`, `--agent`, `--model`, and `--effort` flags override
preferences for this run. Codex workers use `--effort`.

Each worker gets its name, workspace, dedicated Chrome DevTools endpoint, and
the path to the application skill. The CLI reserves company and daily cap
slots in SQLite. Refresh the queue with `jaf discover`, `jaf screen`, and
`jaf rank` as needed. Discovery over a large board list, such as the shipped
registry, takes several minutes, and a few failed boards do not fail the
run.

`jaf workers stop` starts a drain. It can report `stopping: true` while the
drain continues. Use `jaf stop` to also block new claims and submit markers
across the workspace. A worker with a click marker gets up to
`workers.drain_grace_minutes` to finish and record, 10 minutes by default.
Use zero to end the grace period immediately.
Other workers are terminated and their claims are immediately released.
A marked attempt left active becomes `SUBMIT_UNCERTAIN`. Use `jaf resume`
to clear STOP, then `jaf workers start` to launch again.

## Rehearsal benchmark

Rehearsal mode measures how fast and how reliably workers complete
applications without submitting any. Workers claim jobs, open the posting,
fill every field, attach the CV, answer the questions, and stop before the
final submit. They take a screenshot and record `DRAFTED` with evidence of
the completed form, or `NEEDS_USER` (naming the required questions only the
candidate can answer), `MANUAL`, `BLOCKED`, or a skip for the usual reasons.
jaf enforces this: while rehearsal is on, and for every attempt claimed
during rehearsal, `jaf mark-click` and `jaf form submit` fail with
`REHEARSAL` (exit 8), and recording `SUBMITTED` or `SUBMIT_UNCERTAIN` is
refused. `DRAFTED` is refused with `CONFLICT` while the latest
`jaf form inspect`, `fill`, or `check` of the attempt still lists required
questions in `required_unanswered`, so a draft counts only when the form
was complete. Each claim reports `rehearsal: true` so workers know.

```sh
jaf rehearse on
jaf workers start -n 4          # with the user's consent
jaf stats --timing --mode rehearsal
jaf workers stop
jaf rehearse off                # only when the user asks
```

`jaf stats --timing` reports the median and 90th-percentile time from claim
to record, counts by outcome, and attempts per hour over the window. Use
`--since <iso-time>` to measure one run. Rehearsal outcomes never complete the
`first_application` setup step, and `DRAFTED` uses no company or daily cap.
`jaf rehearse off` refuses while workers run. It re-queues every open job
whose latest attempt was a rehearsal `DRAFTED`, so later real workers can
apply to it. Rehearsal skips, blocks, and other outcomes are real findings
and stay recorded. Rehearsal and `jaf stop` are independent.

The CLI can refuse only its own submit paths. A worker that ignores the
skill could still click a custom (non-native) submit button with
`jaf browser click` or its own CDP tool, or send an email. The skill
forbids all three in rehearsal.

`jaf workers status` shows the active workers, permission mode, rehearsal
state, and any usage backoff. If `jaf` cannot verify that the registered supervisor process
is its own (for example, a slow process lookup on Windows), status reports
`running: false` with `unverified_pid`, and `jaf workers stop` still signals it
to stop. Worker logs contain lifecycle messages by default
(`workers.log_transcripts: false`). Set
`workers.log_transcripts: true` to include agent output. Recognizable
verification codes and links are redacted, and transcripts may still contain
secrets or private application data. Agent CLIs can also keep their own
session records. Keep the workspace private.

Each worker writes temporary edit and answer JSON in
`<workspace>/workers/<name>/tmp/`. The supervisor creates the directory,
exports it as `JAF_WORKER_TMP`, and removes it when the worker exits.
The directory is disposable if the supervisor is killed before cleanup.

## Permissions

Set the mode in `preferences.yaml` under `workers.permission`. When the
operator is already running inside a sandboxed agent, nested workers need
network and process permissions. Ask the user to grant those permissions or
run `jaf workers start` from a normal terminal.

- **`scoped` (default)** gives Codex a workspace-write sandbox with network
  access and approvals set to `never`. The network access enables the
  built-in `jaf browser` and `jaf form` commands to reach the dedicated
  Chrome CDP endpoint. The sandbox permits other shell commands within
  its filesystem and network policy. [Codex configuration reference](https://developers.openai.com/codex/config-reference)
- For **Claude in `scoped` mode**, `dontAsk` denies actions that would prompt.
  The worker pre-approves `jaf` Bash commands and workspace file writes so the
  built-in browser and form commands can run and the agent can save edit and
  answer JSON in its scratch directory under the workspace. Existing user
  and managed rules can affect access.
  [Claude Code permissions](https://code.claude.com/docs/en/permissions)
- **`safe`** uses the agent CLI's configured permissions. Run interactively
  or configure approvals in the selected agent before relying on it in the
  background. A headless agent may be denied the workspace writes or browser
  access it needs.
- **`unattended`** is an explicit choice in `preferences.yaml` and prints a
  warning on startup. Codex bypasses approvals and its sandbox. Claude Code
  skips permission checks. Commands and the dedicated browser can act with
  the local account's access. The skill's submission rules still apply.

## Recovery

- **Interrupted claim.** A dead worker's claims are reclaimed on exit or
  orphan recovery. An interactive claim also reclaims claims stale for 60
  minutes. Unmarked jobs can become eligible again. Check any
  `SUBMIT_UNCERTAIN` attempt before deciding what to do next.
- **Lost claim token.** If a `next --claim` response is cut off or lost, run
  the same `jaf next --claim --worker <name>` (with or without `--job`) again.
  While that worker and session hold an open attempt with no click marker,
  the claim returns it with the original `claim_token` and `resumed: true`
  instead of claiming another job. Other workers still get `CONFLICT`. The
  attempt keeps its original `claimed_at`, so the 60-minute stale reclaim
  still counts from the first claim: finish, record, or skip it promptly.
  `attempt_id` and `claim_token` lead the JSON, so prefer reading the whole
  response over piping it through `head`.
- **Browser down or too many tabs.** The supervisor first tries to close
  idle workers' tagged tabs when the page count is high. It drains workers
  before restarting Chrome or using a changed DevTools endpoint. If a Chrome
  instance you started still owns the profile and is unresponsive, close it
  so the supervisor can recover.
- **ATS rate limit.** Recording `BLOCKED` with rate-limit evidence holds
  claims for that ATS for the configured interval. Feed request backoff is
  handled by discovery.
- **Agent usage limit.** The supervisor pauses launches for the configured
  interval. The deadline applies to the selected agent CLI and survives
  restart.
- **Email verification pending.** An eligible pre-click `AWAITING_CODE`
  can be retried after `workers.awaiting_code_retry_minutes`, at most
  `workers.awaiting_code_max_retries` times. The default is two retries.
  With zero retries, the first expired pre-click wait becomes `NEEDS_USER`.
  Exhaustion becomes `NEEDS_USER`. A post-click attempt waits for the same
  delay, then becomes `SUBMIT_UNCERTAIN` and appears in the
  `needs_user_review` count from `jaf stats`.
  [Email and verification](../skill/references/email.md)

## Local end-to-end test

Build the checkout and run the harness with signed-in Codex and Claude Code.

```sh
pnpm build
node test/e2e/run.mjs both
```

Use `codex` or `claude` to run one agent, `--headless` if a desktop is
unavailable, and `--out <existing-temp-directory>` to choose where to keep
the workspaces and evidence. Each agent uses two scoped workers, a fresh
workspace and Chrome profile, and fictional Alex Example data on a loopback
Ashby/Greenhouse fixture server. The harness routes public feed requests to
that server and runs discovery, real multilingual screening, and ranking
before starting each worker pair. It checks German language eligibility,
Spanish answers and CV uploads, remote geography and aliases, manual posting
imports, dismissal and restoration across rediscovery, and a prompt-injection
attempt embedded in a posting. It also checks phone-format correction before
the only POST, the AI attestation, duplicate and cap behavior, and clean
shutdown. Email stays disabled. The harness prints its evidence directory
and exits nonzero if an assertion fails. This test uses real agent usage and
runs outside `pnpm test` and CI.
