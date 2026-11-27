# Application workers

Try one application interactively with the [application skill](../skill/SKILL.md)
before running a pool. Review your configuration, CVs, queue, and dedicated
Chrome profile. Use `jaf doctor` to check which tools are installed.

## Start, inspect, and stop

```sh
jaf workers start -n 1
jaf workers status
jaf workers logs
jaf workers logs --worker w1
jaf workers stop
```

The supervisor starts in the background by default and keeps up to the
specified number of worker slots filled. Use `jaf workers start --foreground`
to keep it attached to your terminal. The settings under `workers` in
`preferences.yaml` apply at startup. The `-n`, `--agent`, `--model`, and
`--effort` flags override the corresponding settings for this run.
`--effort` is used by Codex workers. See the
[configuration reference](configuration.md#preferencesyaml).

The worker names are `w1`, `w2`, and so on. Each gets the workspace path,
its worker name, the dedicated Chrome DevTools endpoint, and the application
skill. The CLI reserves claims and checks company and daily caps in SQLite.
Refresh the queue with `jaf discover`, `jaf screen`, and `jaf rank` as needed.

`jaf workers stop` shuts down the supervisor and its agents. Use `jaf stop`
when you also want to block new claims and unmarked submit clicks across
the workspace. A click that already has a marker can still finish. Use
`jaf resume` to clear STOP, then `jaf workers start` to launch a supervisor
again. Use `jaf browser stop` to close the dedicated Chrome profile.

Keep `logs/workers.log` and `logs/worker-<name>.log` private. They can contain
agent output from your applications. `jaf workers status` shows the
supervisor, active slots, and any usage backoff.

## Permissions

- **`safe` (default)** keeps the agent CLI's normal approval and permission
  behavior. Background sessions may be unable to complete steps that need
  interactive approval. Establish what the agent can do in an interactive
  run first.
- **`unattended`** requires an explicit choice in `preferences.yaml`. Codex
  bypasses approvals and its sandbox. Claude Code skips permission checks.
  A worker can run commands with your local account's access and use the
  dedicated browser's signed-in sessions. A malicious posting or a mistaken
  agent decision can cause real changes. Scope the authorization you give
  the worker and review outcomes. The skill's submission rules still apply.

## Recovery

- **Interrupted claim.** After 60 minutes, the supervisor releases stale
  unmarked claims. Eligible jobs can be claimed again. A stale marked
  attempt becomes `SUBMIT_UNCERTAIN`. Inspect it yourself before taking
  further action.
- **Browser down or too many tabs.** The supervisor drains workers before
  trying to restart the workspace browser. If a Chrome instance that you
  started still owns the profile and is unresponsive, close that instance
  so the supervisor can recover.
- **ATS rate limit.** A recent `BLOCKED` attempt with rate-limit evidence holds
  claims for that ATS for the configured interval. Feed request backoff is
  handled separately by discovery.
- **Agent usage limit.** The supervisor pauses launches for the configured
  interval. The deadline is specific to the agent CLI and survives a
  supervisor restart.
- **Email verification pending.** An eligible pre-click `AWAITING_CODE`
  attempt can return to the queue after the configured delay. Its history
  remains recorded and the new worker gets a fresh attempt. Handle post-click
  verification manually. See [email and verification](../skill/references/email.md).
