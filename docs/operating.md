# Operating manual

This is the full manual walkthrough, for agents and for people who prefer to
run the commands themselves. An operator agent follows the same flow through
the [setup skill](../skill/setup/SKILL.md). Run `jaf --help` or
`jaf <command> --help` for exact syntax.

## Install from a checkout

Install pnpm if needed, then build and install the `jaf` command.

```sh
npm install --global pnpm@11.14.0
git clone https://github.com/neilord/job-application-factory.git
cd job-application-factory
pnpm install
pnpm build
npm install --global .
jaf version
```

npm may warn that `job-application-factory` has an install script that is not
covered by `allowScripts`. That `prepare` script only builds the CLI from the
checkout. Keep the checkout available when using this local install. You can
also use `node dist/cli/index.js` from the checkout in place of `jaf`. If your
shell cannot find `jaf`, check that npm's global executable directory is on
PATH.

## Check progress

`jaf setup status` reports each setup step as `done`, `todo`, or `optional`,
and the next step with a command when one applies. It only reads the
workspace, so run it whenever you return to setup. Add `--json` to parse it.
The steps, in order, are `prerequisites`, `workspace`, `profile`, `answers`,
`preferences`, `cv`, `browser`, `email`, `boards`, `postings`, `queue`,
`first_application`, and `workers`. The sections below follow the same order.

## Walkthrough

1. **Check prerequisites.** Run `jaf doctor`. Before a workspace exists it
   checks Node.js, Chrome, and the agent CLIs and reports the workspace checks
   as not initialized. Each failing check includes a fix when one is known.
   The command exits with code 5 while a required check fails.
2. **Initialize.** Run `jaf init`. It prints the workspace path, which defaults
   to `~/.jaf`. Set `JAF_HOME` in your shell before running commands if you
   want a different workspace.
3. **Replace the fictional configuration.** Edit `profile.yaml` with your
   identity, eligibility, and verifiable experience. Edit `answers.yaml` with
   your standing answers and `preferences.yaml` with your target roles,
   locations, and selected agent (`workers.agent`). Run `jaf doctor` to
   validate the files. See the [configuration reference](configuration.md).
   Claims are refused while the profile still uses the template email
   address.
4. **Choose your CVs.** In `cv.yaml`, either add a variant that points at
   your own PDF with `file:` to apply with it unchanged, or describe your
   experience in sections and entries and define generated variants that
   include the entries for each role family. You can use both. `default` is
   reserved for the generated full CV. Point each role family's `cv_variant`
   at the variant to use.
5. **Build and review your CVs.** Run `jaf cv build`. It renders generated
   variants and validates and hashes file variants. Open the PDFs at the
   returned paths.
6. **Start your dedicated browser.** Run `jaf browser start`. Bring the Chrome
   window to the foreground if it is minimized. jaf drives this browser over
   the DevTools protocol; no plugin or extension is needed.
7. **Optionally enable email.** For security codes and verification links,
   set `email.enabled: true` and `email.provider: gmail` in
   `preferences.yaml`, then sign in to Gmail yourself in the dedicated
   window. See [email and verification](../skill/references/email.md).
8. **Scout employers in your field.** Run `jaf scout`. This is a required
   onboarding step. The agent researches employers matching **your** roles,
   geography, and preferences. The CLI registers boards when it can verify
   the employer against public ATS data. It proposes up to 100 boards by
   default; use `jaf scout --count 10` for a smaller first run. Review the
   results with `jaf boards list`.
9. **Fetch, screen, and rank postings.** Run `jaf discover` to refresh the
   registered boards. `--limit <n>` limits the number of boards fetched, not
   postings; one board can list hundreds of jobs. Run `jaf screen` to apply
   eligibility and preference gates, then `jaf rank` to score the screened
   jobs.
10. **Inspect the queue.** Run `jaf queue` to preview the jobs eligible for a
    claim. If it turns up roles you would decline, adjust `preferences.yaml`
    and run `jaf screen` and `jaf rank` again. `jaf screen --json` lists the
    parked job IDs with the evidence for each.
11. **Try one application interactively.** Start your signed-in Codex CLI or
    Claude Code in the checkout and point it at
    [`skill/SKILL.md`](../skill/SKILL.md). Tell it to use your workspace,
    claim one job, and pause for your review before submission. Check the
    live posting, every answer, and the attached CV. Authorize the final
    click only when you are satisfied. The claim returns a `claim_token` to
    pass as `--claim-token` or `JAF_CLAIM_TOKEN` for `mark-click`,
    `form submit`, `record`, and `skip`. The agent can use
    `jaf browser open`, `tabs`, `text`, and `click` to reach the application,
    then `jaf form inspect` to find the submit control. It can save evidence
    with `jaf browser screenshot` and clean up with `jaf browser close-tabs`.
    Review the recorded outcome. See the
    [worker browser commands](skill.md#worker-browser-commands).
12. **Start workers when you are ready.** Choose `workers.permission` in
    `preferences.yaml`, then run `jaf workers start -n 1`. Increase the
    worker count after reviewing the results. See
    [worker setup, permissions, and recovery](workers.md).
13. **Review outcomes and prepare for interviews.** Run `jaf stats` or
    `jaf stats --by company`. Use `jaf export attempt:1` with your attempt ID,
    `jaf export job:1` with a job ID, or `jaf export "Example Company"` for a
    company's application history. Add `--out <dir>` to choose the
    destination. Packs default to the workspace's `exports/` directory and
    contain the recorded answers, pinned job description, and a hash-verified
    CV when available.

## Day to day

- **Refresh.** Run `jaf discover`, `jaf screen`, and `jaf rank`. Run
  `jaf scout` again to add employers.
- **Review what needs you.** `jaf stats` reports a `needs_user_review` count.
  A `SUBMIT_UNCERTAIN` attempt was clicked without clear confirmation; check
  your email or the ATS and never resubmit it automatically. `NEEDS_USER` and
  `MANUAL` attempts need you to act on the site.
- **Stop.** `jaf stop` stops workers, new claims, and unmarked submit clicks
  across the workspace. `jaf resume` clears it. `jaf workers stop`
  drains only the worker pool.

See [how it works](how-it-works.md) for the pipeline and
[CLI and Store contracts](CONTRACTS.md) for output formats.
