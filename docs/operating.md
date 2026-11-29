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

## Update a checkout

After pulling changes, run these commands from the checkout.

```sh
pnpm install
pnpm build
jaf init
```

Use `node dist/cli/index.js init` if you run jaf directly from the checkout.
`jaf init` applies pending database migrations and preserves existing
configuration. Commands that open the database for writing also apply
pending migrations. `jaf doctor` checks the database read-only and tells
you when to run `jaf init`.

## Check progress

`jaf setup status` reports each setup step and the next action. Add `--json`
for the machine-readable result. The steps are `prerequisites`, `workspace`,
`profile`, `answers`, `cv`, `preferences`, `boards`, `postings`, `queue`,
`browser`, `first_application`, `email`, and `workers`. Email and workers
are optional. Profile and preferences warnings show fields that still match
the shipped template. If you stopped the workspace, setup reports
`next.step: "stopped"` until you choose to resume.

## Walkthrough

1. **Check prerequisites.** Run `jaf doctor`. Before init, it checks Node.js,
   Chrome, and whether either agent CLI is available. Once the workspace has
   valid preferences, it requires the CLI selected by `workers.agent`. Each
   failing check includes a fix when one is known. The command exits with
   code 5 while a required check fails.
2. **Initialize.** Run `jaf init`. It prints the workspace path, which defaults
   to `~/.jaf`. Set `JAF_HOME` in your shell before running commands if you
   want a different workspace. The template selects Codex. If you use Claude
   Code, set `workers.agent: claude` in `preferences.yaml`.
3. **Enter your confirmed information.** Edit `profile.yaml` with your
   identity, eligibility, and verifiable experience. Replace the shipped
   `answers.yaml` example with your standing answers. Use `answers: []` if
   you have none yet.
4. **Choose and review your CVs.** In `cv.yaml`, set `variants.default.file`
   to use your own PDF unchanged. Sections are optional for a supplied PDF.
   To generate tailored PDFs, describe your experience in sections and
   entries, then define variants that select entries for each role family.
   You can combine supplied and generated variants. Run `jaf cv build` and
   review the PDFs at the returned paths.
5. **Set preferences.** Edit `preferences.yaml` with your target roles,
   locations, and limits. Map each role family's `cv_variant` to one of the
   names from the CV step. If you allow unmatched roles, make sure you have a
   usable `default`. If you target non-English markets, choose a language for
   free-text answers and decide which translated CVs to use for each posting
   language. Run `jaf doctor` to check the files. See the
   [configuration reference](configuration.md).
6. **Register relevant employers.** For a broad start, run
   `jaf boards import registry` to register the shipped list of verified
   public boards (see [data/registry](../data/registry/README.md)). It needs
   no network or agent usage. Add `--countries BE,NL` or `--remote` to import
   only boards with postings in those countries or remote postings. The list
   is mostly technology companies, so follow it with scout for employers in
   your field and region. Run `jaf scout` to research employers
   matching your roles, geography, and preferences. The CLI registers each
   board it can verify and reports failures with reasons. It aims for 100 new
   boards by default, asking the agent in up to 3 rounds and skipping boards
   already registered. Use `jaf scout --count 10` for a smaller first run
   and review the results with `jaf boards list`. Stop using an off-target
   board with `jaf boards disable <ats> <slug>`: discovery skips it and its
   jobs leave the queue without being deleted (`jaf boards enable` undoes
   it; run the `next_step` it prints if some jobs still need screening or ranking). If scout fails due to
   network or process restrictions in a sandboxed agent, grant the required
   permissions or run it from a normal terminal. You can also register known
   matches with `jaf boards add <ats> <slug> --company <name>`. Hosted
   Personio and Teamtailor URLs also work with `jaf boards add <url>
   --company <name>`. Discovery supports Ashby, Greenhouse, Lever, Personio,
   Recruitee, Teamtailor, and Workable.
7. **Fetch, screen, and rank postings.** Run `jaf discover` to refresh the
   registered boards. `jaf discover --limit <n>` limits how many boards are
   fetched. Discovery fetches up to 12 boards at once, at most 4 per provider
   host (all of Recruitee counts as one), and prints JSON progress lines on stderr. Individual board failures
   are listed in the result without failing the run. For individual postings
   on employer career sites, Workday, SmartRecruiters, or JOIN, run
   `jaf scout --postings --limit 40`. Use it when registered feeds leave
   gaps in the roles or locations you want. Review `results` and
   `rejections` with `--json`, and run `jaf discover` for any newly
   registered boards. Use `jaf jobs add` with the description for a specific
   posting you already have. Importing an individual posting through either
   command satisfies both the boards and postings setup milestones.
   Run `jaf screen`
   to apply eligibility and preference gates, then `jaf rank` to score the
   screened jobs. By default (`screening.fit_review: agent`) screening also
   has the configured agent review every posting that passes the rules for
   an apply, borderline, or no fit verdict, one call per `agent_batch_size` postings and
   at most `agent_limit` per run, with each review cached. Postings awaiting
   that review stay out of the queue, including after `jaf screen --no-agent`
   or when the agent is unavailable; run `jaf screen` again until
   `agent_remaining` is 0. The first `jaf screen` after upgrading to the fit
   review, or after editing skills, role families, seniority, `about_me`,
   education, experience claims or the CV headline, sends every
   rule-passing posting back for review, so the queue empties and refills
   over several runs. Fill `skills` in `profile.yaml` so the review has
   something to compare against. See the [manual posting commands](CONTRACTS.md#manual-postings-and-queue-review).
8. **Inspect the queue.** Run `jaf queue` to preview jobs eligible for a
   claim and review them with the candidate. Dismiss individual jobs with
   `jaf jobs dismiss <job_id> --reason <text>`. Review them with
   `jaf queue --include-dismissed --json`. Dismissal covers every posting
   with the same company and title; the result lists the others in
   `also_dismissed`. To reconsider one, use `jaf jobs restore <job_id>`. Jobs
   keep their earlier status; run the `next_step` it prints, if any.
   Update `preferences.yaml` with the candidate's consent when the review
   reveals a broader preference. `jaf screen --json` lists
   parked jobs with the evidence for each. If the daily cap is reached, wait
   for it to reset. If the queue is empty, run `jaf discover`, `jaf screen`,
   and `jaf rank` for more jobs.
9. **Start your dedicated browser.** Run `jaf browser start`. Bring the Chrome
   window to the foreground if it is minimized. To let the agent retrieve
   security codes and verification links from the same ATS or company during
   an application, set `email.enabled: true` and `email.provider: gmail` in
   `preferences.yaml` and sign in to Gmail yourself in the dedicated window.
   See [email and verification](../skill/references/email.md).
10. **Try one application interactively.** Start your signed-in Codex CLI or
    Claude Code in the checkout and point it at
    [the application skill](../skill/SKILL.md). Tell it to use your workspace
    and `JAF_WORKER=operator`, run `jaf next --claim --worker operator`, and
    pause for your review before submission. To start with a particular job,
    pick its ID from `jaf queue` and add `--job <id>`; a job that is not
    claimable is refused with the reason instead of claiming another one. Check the live posting, every
    answer, and the attached CV. Authorize the final click when you are
    satisfied. The claim returns a `claim_token` to pass as `--claim-token`
    or `JAF_CLAIM_TOKEN` for `mark-click`, `form submit`, `record`, and
    `skip`. See the [worker browser commands](skill.md#worker-browser-commands).
    Review the recorded outcome. Setup finishes this step when an attempt
    reaches `SUBMITTED`, `SUBMIT_UNCERTAIN`, or `ALREADY`.
11. **Optionally start workers.** Choose `workers.permission` in
    `preferences.yaml`, then run `jaf workers start -n 1`. Increase the
    worker count after reviewing the results. See
    [worker setup, permissions, and recovery](workers.md).
12. **Review outcomes and prepare for interviews.** Run `jaf stats` or
    `jaf stats --by company`. Use `jaf export attempt:1` with your attempt ID,
    `jaf export job:1` with a job ID, or `jaf export "Example Company"` for a
    company's application history. Add `--out <dir>` to choose the
    destination. Packs default to the workspace's `exports/` directory and
    contain the recorded answers, pinned job description, and a hash-verified
    CV when available.

## Day to day

- **Refresh.** Run `jaf discover` for boards and `jaf discover --postings`
  for individually scouted postings. Then run `jaf screen` and `jaf rank`.
  Run `jaf scout` to add employers or `jaf scout --postings` for more
  individual openings. Posting searches use agent time. Pages that
  require JavaScript or block public reads can remain unverified.
- **Review what needs you.** The `needs_user_review` count from `jaf stats`
  includes `NEEDS_USER`, `SUBMIT_UNCERTAIN`, and `MANUAL`. For
  `SUBMIT_UNCERTAIN`, check your email or the ATS and prevent automatic
  retries. For `NEEDS_USER` and `MANUAL`, act on the site yourself.
- **Stop.** `jaf stop` stops workers, new claims, and unmarked submit clicks
  across the workspace. `jaf resume` clears it. `jaf workers stop`
  drains only the worker pool.
- **Rehearse.** `jaf rehearse on` lets workers fill applications completely
  without submitting, so you can measure speed and reliability with
  `jaf stats --timing --mode rehearsal`. Stop the workers, then run
  `jaf rehearse off` to return to real applications; rehearsal drafts go
  back in the queue. See [rehearsal benchmark](workers.md#rehearsal-benchmark).

See [how it works](how-it-works.md) for the pipeline and
[CLI and Store contracts](CONTRACTS.md) for output formats.
