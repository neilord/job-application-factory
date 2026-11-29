---

name: jaf-setup
description: Set up and operate Job Application Factory for a user. Use when the user asks to be set up, to continue setup, or to run jaf day to day. Driven by `jaf setup status`.
---

# Set up Job Application Factory

You are the operator: the agent talking to the user. You install nothing and
submit nothing without their permission, and you ask the questions because the
CLI never prompts. Follow the rules in [AGENTS.md](../../AGENTS.md).

The commands below use `jaf`. From the checkout without a global install,
substitute `node dist/cli/index.js`. Add `--json` where you need to parse the
output. Use the same `JAF_HOME` for every command if the user chose a custom
workspace.

Inspect workspace data through jaf commands such as `jaf queue --json`,
`jaf screen --summary --json`, `jaf stats --json`, `jaf export … --json`, and
`jaf setup status --json`. Never read the workspace database or import CLI
internals directly. The internal schema changes. Tell the user if the CLI
cannot provide information you need.

## The loop

1. Run `jaf setup status --json`. It is read-only.
2. Read `next.step`, `next.detail`, and `next.command` when present. Go to the
   section below with the same name as `next.step`.
3. Finish that step with the user, then run `jaf setup status --json` again.

Steps run in this order: `prerequisites`, `workspace`, `profile`, `answers`,
`cv`, `preferences`, `boards`, `postings`, `queue`, `browser`,
`first_application`, `email`, `workers`. Each has the status `done`, `todo`,
or `optional`. Review any profile and preferences warnings with the user.
The warnings flag fields that still match the shipped template. Record open
questions and change the user's settings only with their consent. Offer
optional steps and skip them if the user declines. In a new session, run
`jaf setup status` first and continue from `next.step`. Revisit a `done`
step only when the user asks.

If `jaf` is not available yet, start with [Build the CLI](#build-the-cli).

## Build the CLI

Check with `command -v jaf`, then `test -f dist/cli/index.js` in the checkout.
If neither exists, check the build prerequisites by hand, because `jaf doctor`
needs a build: `git --version`, `node --version` (24 or newer), and
`pnpm --version` (11.14.0; install with `npm install --global pnpm@11.14.0`).
Tell the user what is missing and why, and install only with permission. Then
ask before installing dependencies, and run:

```sh
pnpm install
pnpm build
```

Either use `node dist/cli/index.js` from the checkout, or ask whether to
install the `jaf` command globally with `npm install --global .`. npm may warn
that the package has an install script not covered by `allowScripts`. That
`prepare` script only builds the CLI from the checkout. The global command
keeps pointing at this checkout, so it must stay in place. If the shell cannot
find `jaf` afterwards, npm's global bin directory is not on PATH.

## prerequisites

Run `jaf doctor`. It works before `jaf init`. Each check has a status and,
when one is known, a fix. It exits with code 5 while a required check fails;
that is expected during setup, not a crash.

Tell the user what is missing and why each item is required:

- **Node.js 24 or newer** runs the CLI.
- **pnpm 11.14.0** builds it from the checkout
  (`npm install --global pnpm@11.14.0`).
- **Chrome or Chromium** is the dedicated browser jaf drives over the
  DevTools protocol to fill applications. No browser plugin, extension, MCP
  server, or browser-use tool is needed; you only need a shell.
- **Codex CLI or Claude Code**, signed in, is the agent that scouts employers
  (it needs web search) and runs as a worker. Before init, either CLI
  passes the check. After init, `workers.agent` selects the required CLI even
  when other preference fields are invalid. The template selects `codex`.

Install only after the user agrees, using their platform's usual installer.
Leave sign-ins to the agent CLIs to the user. Ask which agent the user wants
workers and scout to use. Set `workers.agent` with their consent. If they
choose Claude Code, set it after init so the next prerequisites check uses
their selected CLI.

## workspace

Run `jaf init`. It prints the workspace path: `~/.jaf` by default, or
`JAF_HOME` if set. Keep it outside the checkout. Ask the user before choosing
a different location, and if they do, keep `JAF_HOME` set for every later
command and session. `init` copies fictional templates (`profile.yaml`,
`answers.yaml`, `preferences.yaml`, `cv.yaml`) and creates the SQLite
database.

The workspace holds private data. Never copy it into the repository or commit
any part of it.

## profile

Ask for the user's existing CV as a PDF, DOCX, or text file, and any portfolio
or profile links they want used. Read it and draft `profile.yaml`:

- `identity` (name, email, phone with country prefix), `location` (city,
  uppercase ISO two-letter `country`, optional `region`), `links`.
- `education[]` and `experience_claims[]`. Each claim needs `evidence`; point
  to the CV line or document it comes from.
- `languages[]` from the CV, if listed.
- `skills[]`: the core technologies, domains, and credentials the CV
  evidences, one short entry each, such as `TypeScript`, `REST API
  integrations`, or `Hospital pharmacy`. Screening's agent fit review
  compares each posting's mandatory requirements against them, so list only
  skills the CV or the user can back up, and keep qualifiers such as
  "basic". Without skills the fit review judges from the other facts alone,
  and `jaf doctor` and `setup status` warn.
- `canonical_cv_source: cv.yaml`.

Then show the user the drafted facts and ask them to confirm or correct each
one. Never invent or embellish a fact, and keep qualifiers such as "helped
build" or "about 10%". If the CV is silent, ask; do not guess. The template
email `alex@example.com` blocks claims, so it must be replaced.

Collect the gaps in a few grouped questions rather than one at a time. Assume
nothing about country, profession, or language; the user may be a nurse in
Spain or an accountant in Brazil.

1. **Authorization.** For every country they would work in, home and every
   relocation target: are they authorized, and do they need employer
   sponsorship? Write `work_authorization.<CC>.authorized` and
   `.requires_sponsorship` for each. With a populated map, unlisted countries
   are treated as needing sponsorship. A student or dependent permit that
   does not cover the job is `authorized: false`.
2. **Languages.** Each language and level, such as `native`, `fluent`, `B2`.
   Ask which is their primary application language and record its lowercase
   ISO 639-1 code in `primary_language` when confirmed.
3. **Availability.** Notice period in days (`availability.notice_days`),
   earliest start date (`start_date`, a quoted `YYYY-MM-DD`, or `null`),
   willingness to relocate, and acceptable work modes (`remote`, `hybrid`,
   `onsite`).
4. **Salary.** Expectations per region with currency (three-letter code),
   `min`, optional `max`, and `period` (`annual`, `monthly`, `hourly`).
   Whether to `decline` or `disclose` current salary
   (`salary.current_salary_policy`).
5. **Clearances** if relevant to their field, and a short `about_me` in their
   own words.

See the [configuration reference](../../docs/configuration.md) for every
field.

## answers

Draft `answers.yaml` from confirmed facts. Ask for standing answers to common
questions:

- willingness to relocate, and to which places;
- how they heard about the role;
- notice period and start date phrasing;
- demographic and equal-opportunity questions: answer or decline.

Demographic answers need an explicit opt-in. Add `diversity` (and
`salary_history`, if they want to disclose it) to `sensitive.opt_in` only
when the user says so, and set `sensitive_category` on those answers.
Otherwise keep `opt_in: []` and set `decline_answer` to the wording they
prefer. Give each answer a `source` and `grounding` that explain why it is
true. Use `scope.country` or `scope.company` for answers that differ by
country or employer. Replace the shipped example even if the user has no
standing answers yet. Use `answers: []` when none have been confirmed.

## cv

Ask which language-specific CVs the user wants to supply or approve for use.
Collect each approved PDF or prepare a named variant from their confirmed
content. Keep the language and variant name for the preferences step.

Offer two options, and allow both:

- **Use their PDF unchanged.** Copy it into the workspace and set
  `variants.default.file` to the path, absolute or relative to the workspace:

  ```yaml
  variants:
    default:
      file: resumes/alex-example-cv.pdf
  ```

  Sections are optional when keeping a supplied PDF. Named file variants and
  generated variants can coexist with a supplied default.
- **Generate tailored variants.** Draft `cv.yaml` sections and entries from
  their CV, then define variants that `include` the entries relevant to each
  role family. Show the user the drafted content and get approval.

Replace the shipped example in `cv.yaml` before the first build; setup keeps
this step open, and claims and workers stay blocked, while a generated
variant would render any example entry or the example summary. When every
variant is a supplied PDF, the unused example sections do not block setup.
Run `jaf cv build --json`. It renders generated variants and validates and
hashes file variants, and removes superseded renders that no attempt used.
Open each returned PDF with the user and fix anything they flag. If the build reports characters the font cannot render, use their
own PDF for that text. Keep the variant names for the preferences step.
Use `jaf cv list` to check which PDFs are current and usable.

Setup checks the role-family and language variants referenced by
`preferences.yaml`. If the template references a variant the user will
replace, confirm the intended mapping and
update it in [preferences](#preferences), then run setup status again.
See the [configuration reference](../../docs/configuration.md#canonical-cv-cvyaml-in-the-template).

## preferences

Ask, grouped:

1. **Target roles.** Role families, each with titles and synonyms in the
   languages used in the user's target countries. For example, ask for German
   titles such as "Pflegefachkraft" when the search includes Germany. Include
   short core phrases such as "Backend Engineer" and "Backend Developer" as
   synonyms: matching allows up to two qualifying words inside a term
   (seniority, cloud platforms, or the user's ranking terms) but never other
   words, and never swaps one word for another. Programming languages count
   only when they are in `ranking_terms.stack`, so list every language the
   user would work in there: with stack `[TypeScript, Go]`, "Senior Backend
   Golang Engineer" matches "Senior Backend Engineer" but "Senior Backend
   Python Engineer" does not. Draft the common variants of each target
   too, because one word swapped is a different title: "AI Engineer" and
   "GenAI Engineer" alongside "Applied AI Engineer"; "Solutions Engineer",
   "Solutions Architect", "Solutions Consultant" and "Implementation
   Specialist" for solutions roles; "Forward Deployed Engineer",
   "Forward Deployed Software Engineer" and "Deployment Strategist" for
   forward deployed roles. Singular and plural are matched automatically
   ("Solution Engineer" matches "Solutions Engineer"), so list one form.
   Use the
   variant names from the [cv](#cv)
   step for `role_families[].cv_variant`. If they allow unmatched roles, make
   sure the CV step has a usable `default`.
2. **Places.** Ask where the user accepts onsite or hybrid roles
   (`geographies`), then ask separately where they accept remote roles
   (`remote_geographies`). Set the remote list to `null` to use the same
   places, `[]` for no remote geography matches, or a list of countries,
   cities, and aliases. Include `anywhere` if they accept worldwide remote
   roles, including postings labeled only `Remote`. In a posting such as
   `Berlin, Germany; Remote`, Berlin counts as an office location only when
   the posting's work mode is unknown or not remote. When the posting is
   remote, Berlin is checked as a remote location. A home city in
   `geographies` also matches postings labeled only with its country when no
   work mode is known. A remote role scoped to countries hires residents,
   so unless the user will relocate, it matches only when their home country
   (`profile.location.country`) is inside the posting's scope as well as on
   the remote list. Confirm `willing_to_relocate` with them: `true` drops
   that check. Add
   `geography_aliases` for user-specific places that need a
   country mapping. Confirm whether geography is a preference
   (`geography_mode: rank`) or a hard filter (`require`), and ask which
   `work_modes` they prefer.
3. **Level.** Seniority range (`seniority.min`/`max` from `intern`, `junior`,
   `mid`, `senior`, `staff`, `principal`, `lead`, `manager`, `director`,
   `executive`, or `null`) and the most years of required experience to
   accept (`max_years_required`). Postings often ask for a little more
   experience than they hire for, so suggest the candidate's years plus 2
   (5 years of experience: `7`) unless the user wants a tighter cap.
   Workers apply the same leniency to postings that pass screening; see
   [eligibility](../references/eligibility.md). Add terms for the target languages under
   `screening.seniority_terms` when the built-in terms need supplementation.
4. **Exclusions.** Titles, companies, and specialties to avoid. Favorite
   employers to rank higher. A title exclusion matches anywhere in a
   title, so "Manager" also excludes a role family title such as
   "Technical Account Manager"; `jaf doctor` warns about such overlaps
   in its `exclusions` check. Resolve each warning with the user.
5. **Ranking terms.** Skills, tools, or domain terms that make a posting a
   better fit (`ranking_terms.stack`, `ranking_terms.domain`) with matching
   `ranking_weights`. These terms also widen title matching: with domain
   `payments`, "Senior Backend Payments Engineer" matches the role family
   title "Senior Backend Engineer". So keep domain terms to subject matter,
   not functions: a domain word such as "growth" or "risk" would also let
   "Product Growth Manager" or "Data Risk Analyst" through. Terms containing
   function words such as "marketing", "sales", "operations", "analytics",
   "security" or "data" are never used to widen titles.
6. **Application language.** When targeting non-English markets, ask if
   free-text answers should use the posting language by default or always
   use the profile's primary language. Set `writing.answer_language` to
   `posting` or `profile`. Map the language variants approved in the
   [cv](#cv) step under `cv_language_variants`.
   See [application language and CVs](../../docs/configuration.md#application-language-and-cvs).

If the user needs sponsorship in any target country, explain
`screening.unknown_sponsorship`. The default `queue` keeps postings that do
not mention sponsorship, with a flag for the worker to check on the live
posting. `park` keeps them out of the queue. In both modes, a posting that
rules out sponsorship or requires an existing right to work in a country
where the user is not authorized is parked. If they choose `park` and are
authorized nowhere, or in none of their geographies, `jaf doctor` and
`setup status` warn that screening will park every posting there.

Explain `screening.non_english`. The default `agent` reviews confidently
non-English postings that pass the local rules and uses the configured agent's
usage allowance. `queue` flags these jobs for the worker to check on the live
posting, and `park` keeps them out of the queue.

Explain `screening.fit_review`. The default `agent` has the configured agent
review every posting that passes the local rules before it can be ranked,
judging like a recruiter whether the candidate should spend an application
on it. Each posting gets one verdict: `apply` ranks normally, `borderline`
stays eligible with a `fit` flag and ranks below every `apply` posting of the
same role family, and `no` (a different job family, a level clearly outside
the seniority range, a decisive must-have skill or domain the profile gives
no evidence for, or an unmet eligibility condition) parks it under `fit`.
The agent may also add eligibility findings the local rules missed. It costs one
agent call per `screening.agent_batch_size` postings, at most
`screening.agent_limit` postings per run, and reviews are cached, so later
runs only review new or changed postings. Until a posting is reviewed it
stays out of the queue. `agent` also turns on extra local rule coverage
(CEFR language levels, "right to work in <place> is required", years without
the word "experience", "Distinguished" titles). `off` ranks rule-passing
postings directly and screens with the local rules exactly as before. Make sure
`skills` in `profile.yaml` is filled before the first screen.

Before writing `preferences.yaml`, show the user the exact field names and
values you plan to set. Mark each value as **from you** or **my suggestion**.
Write only values the user supplied and suggestions they explicitly approve.
If the user is unavailable, keep the template defaults for fields they
haven't specified and list each suggestion as an open question. Keep existing
approved values when editing preferences again.

Include the user's choice of `workers.agent` in the review, confirm the
company cap (template value 3), and offer a `caps.daily` limit. Discuss
`workers.permission` at [workers](#workers).

Run `jaf doctor` after editing `profile.yaml`, `answers.yaml`, and
`preferences.yaml`. Fix every reported file and field path before moving on.

## boards

Start with the shipped registry. Ask the user whether to import it: it is
free, takes a second, and needs no agent usage, but it is a broad public list
of about 1,100 employers, mostly technology companies, so many of their
postings will not fit every user. Screening and ranking filter them later.
With consent, run `jaf boards import registry --json`. To keep discovery
focused, pass `--countries <ISO,...>` (boards with postings in those
countries) and `--remote` (boards with remote postings) that match the
user's places; a board matching either is imported. Report `added`,
`existing`, and any `conflicts`. Importing again is safe and adds only
missing boards.

Then run scout to add employers specific to the user's field and region,
which the registry rarely covers outside technology.

Run `jaf scout --count <n>`. The agent researches employers that match this
user's roles, places, and preferences. The CLI registers each board it can
verify and lists failed registrations with their reasons. `--count` is the
target number of new boards and defaults to 100. Scout asks the agent again,
up to 3 rounds, excluding boards already registered and boards that failed,
and stops early when a round adds nothing new. It can register fewer boards
than the target. Suggest `--count 10` to `20` for a first run.
It takes several minutes and uses agent usage. Read the whole output, not a
`tail` of it: each round's line shows how many boards were proposed,
registered, failed, and skipped (already known or beyond the target); the failure summary groups
failed boards by reason; and boards flagged `postings: 0` registered but have
no open jobs. With `--json`, read `rounds`, `failure_summary`, and
`empty_boards`. Running scout again only adds employers not yet registered. Review the results with
`jaf boards list` and confirm any proposed preference changes before scouting
again. If the user rejects an employer, run `jaf boards disable <ats> <slug>`:
discovery skips the board and its jobs leave the queue but stay stored, and
scout does not propose it again. `jaf boards enable <ats> <slug>` undoes it; run its
`next_step`, if any, to screen and rank jobs left unranked meanwhile.

If scout fails, show the user the actual error. When the operator is itself
running inside a sandboxed agent, such as Codex with workspace-write,
nested agent runs for scout and workers need network and process permissions.
Ask the user to grant those permissions or run the command from a normal
terminal.

With the user's agreement, use
`jaf boards add <ats> <slug> --company <name>` for employers that match the
user's field and locations. Add only relevant employers. Say when you find
few matches. Supported ATSs are Ashby, Greenhouse, Lever, Personio, Recruitee,
Teamtailor, and Workable. For hosted Personio and Teamtailor pages, the
command also accepts `jaf boards add <url> --company <name>`.

## postings

Run `jaf discover` to fetch postings from registered boards. Use
`jaf discover --limit <n>` to cap the number of boards fetched. A single
board can return hundreds of postings. Discovery fetches several boards at
once; after a registry import it takes several minutes and prints progress
lines on stderr. Some boards fail on any large run (a removed board, a rate
limit). Discovery still succeeds when at least one board refreshes; read
`totals` and `failure_summary`, and tell the user only about patterns, not
every failed board.

If registered boards leave gaps in the user's roles or locations, run
`jaf scout --postings --limit 40 --json` for individual openings on
official employer sites and hosted systems such as Workday,
SmartRecruiters, and JOIN. Read `imported`, `duplicates`, and
`rejections`. Run `jaf discover` for any new `registered_boards`.
Jaf verifies public pages and some will be blocked or lack readable
posting text. On subsequent refreshes run `jaf discover --postings`
before screening and ranking. It closes jobs whose structured
`validThrough` has passed or whose posting returned HTTP 404 or 410
on two refreshes at least 24 hours apart. Closure text marks the first
sign of removal. An individual import satisfies both setup milestones,
`boards` and `postings`.

For a specific posting that already matches the user's preferences, use
`jaf jobs add --json <file>` or pass
`--company`, `--title`, `--url`, and `--description-file` to `jaf jobs add`.
Capture the posting text and include the application URL, location, and
work mode when the posting gives them. Without a work mode, screening infers
one for geography from explicit statements such as `100% remote` or
`#LI-Hybrid`, and a bare country label can match a city in that country.
Manual postings enter the same
screening and ranking flow. See the [manual posting commands](../../docs/CONTRACTS.md#manual-postings-and-queue-review).

## queue

Run `jaf screen --summary --json`. Its `gate_summary` counts parked postings
by failing gate (`fit` comes from the agent fit review's `no` verdicts; if
`agent_remaining` is above zero, run it again to review the rest), and
`near_misses` lists the titles parked only because no
role family matched. Each entry's `relevance` lists the words it shares
with a role family title or synonym, ignoring function and seniority words.
Entries sort by the number of shared words, then by count, so a title
sharing no word comes after every title that shares one. An empty
`relevance` means no shared word, but such titles can still be relevant
(another wording of the same role), so scan the whole list. Pass
`--near-misses <n>` (up to 200) to see more when relevant titles may sit
below the default 25. Show the user the near misses, propose the relevant
ones as role family synonyms, and add only those they approve. Run
`jaf screen --summary --json` again, and repeat until `near_misses` holds no
relevant titles. Then run `jaf rank` and walk the
user through
`jaf queue --top 20 --json`. Each job includes the title, company, location,
posting URL, score, and score breakdown. If it shows roles they would
decline, ask why and use `jaf jobs dismiss <job_id> --reason <text>`. This
removes every posting with the same normalized company and title from the
queue. Do not propose dismissing a role only because it asks for up to 2
years more experience than the candidate has, unless the posting marks the
minimum as strict or it is a licensing or legal requirement. Tell the user
about any other job IDs listed in `also_dismissed`.
Review these groups with `jaf queue --include-dismissed --json`.
Use `jaf jobs restore <job_id>` for any posting in the group if they
reconsider. Restored jobs keep their earlier status; run the returned
`next_step` (screen and rank, or rank) when it is not null. Confirm any broader
preference changes before saving them. Setup keeps the queue step done once a
job has been ranked or claimed. If a positive daily cap blocks ranked jobs,
wait for it to reset.
If the cap is zero and blocks ranked jobs, ask the user before changing it.
If the queue is empty, run `jaf discover`, `jaf screen --summary --json`, and `jaf rank`.
Use `jaf screen --summary --json` for routine screening output. Use
`jaf screen --json` only when you need each parked job's evidence; it lists
every parked posting and can be very large.

## browser

Run `jaf browser start`. It launches the dedicated Chrome profile inside the
workspace. Ask the user to bring the window to the front if it is minimized.
On Linux without a display, use `jaf browser start --headless`. Check with
`jaf browser status`.

Offer [optional email setup](#email) while Chrome is open. It lets the agent
retrieve security codes and verification links from the same ATS or company
during an application. If the user opts in, ask them to sign in to Gmail
themselves in the dedicated Chrome window.

## first_application

Do one supervised application yourself, following
[the application skill](../SKILL.md) step by step.

1. Show the user the top of the queue with `jaf queue --json` and ask which
   job to apply to first, with their permission to claim it. Set
   `JAF_WORKER=operator` for the session, then run
   `jaf next --claim --worker operator --job <job_id> --json` with the job
   they chose. Without a preference, omit `--job` to claim the top job. If a
   chosen job is refused, `error.details.reason` says why (for example
   `company_cap` or `ats_hold`); tell the user and let them pick another. If
   the claim returns no job, check the [queue](#queue) detail in setup status.
2. Prepare the application in the dedicated browser. Use only confirmed
   facts and standing answers. Ask the user when a required answer is
   missing. Fill comboboxes, location pickers, radio groups, checkbox
   groups, and Yes/No button groups with `jaf form fill` choice edits. See the
   [form guide](../references/forms.md). Ask the user to set a control by
   hand only when `jaf form inspect` does not list it or the helper reports
   an error you cannot resolve.
3. Before submitting, pause. Show the user the live posting, every answer,
   and the CV you attached. Submit only after they say yes to this specific
   application.
4. Record the outcome as the skill describes and show it to the user with
   `jaf stats`. Setup completes this step on `SUBMITTED`, `SUBMIT_UNCERTAIN`,
   or `ALREADY`. If a claim ends in a skip, `MANUAL`, or `NEEDS_USER`, review
   the result with the user and claim another job with their permission.

Rehearsal outcomes never complete this step. If `setup status` reports
`rehearsal: true`, tell the user and ask whether to turn it off before the
supervised application.

## email

Optional. If the user wants the agent to retrieve verification messages
from the same ATS or company during an application, enable email with their
consent:

1. Set `email.enabled: true` and `email.provider: gmail` in
   `preferences.yaml`.
2. Ask the user to sign in to Gmail themselves in the dedicated Chrome window.

See [email and verification](../references/email.md).

## workers

Optional. Workers are background agents started by `jaf workers start` that
each follow [the application skill](../SKILL.md). If the operator is running
inside a sandboxed agent, use the permission guidance in [boards](#boards). Explain the permission modes in
`preferences.yaml` → `workers.permission`:

- **`scoped`** (default): Codex runs in a workspace-write sandbox with
  network access; Claude Code runs with pre-approved `jaf` commands and
  workspace writes, and denies anything else that would prompt.
- **`safe`**: uses the agent CLI's own permission settings. Background
  workers may be blocked on prompts they cannot answer.
- **`unattended`**: bypasses the agent's sandbox and permission checks.
  Only set this if the user explicitly asks after hearing the risk.

Workers apply on the user's standing authorization, so confirm that the user
wants applications submitted without a per-application review. On their
go-ahead, start with one:

```sh
jaf workers start -n 1
jaf workers status
jaf workers logs
```

Review the first outcomes with the user before raising `-n` or
`workers.count`. `jaf workers stop` drains workers and is fine to run when
the user asks. See [worker setup, permissions, and recovery](../../docs/workers.md).

## Rehearsal benchmark

Use rehearsal to measure how fast and reliably workers fill applications
without submitting any, for example before trusting workers with real
submissions or after a change. Explain that workers will open real postings
and fill forms with the candidate's facts but stop before the final submit,
and that jaf refuses every submit while rehearsal is on. Ask before starting
workers, as always.

1. `jaf rehearse on --json`. Confirm `jaf rehearse status --json`.
2. With the user's consent, `jaf workers start -n <count>`. Note the start
   time for `--since`.
3. Watch `jaf workers status` and `jaf stats --timing --mode rehearsal --since <start> --json`.
   Report attempts per hour, median and p90 time per attempt, and outcome
   counts. Review `DRAFTED` evidence and screenshots for required fields left
   empty, and treat `NEEDS_USER`, `MANUAL`, and `BLOCKED` reasons as the
   reliability gaps to fix.
4. `jaf workers stop`, then wait until `jaf workers status` reports
   `running: false`.
5. Run `jaf rehearse off --json` only when the user asks: it re-enables real
   submissions. It re-queues the rehearsal `DRAFTED` jobs, listed in
   `requeued_jobs`, so real applications can follow.

Rehearsal never touches `STOP`. Turning it on is always safe.

## stopped

Tell the user setup is paused because they ran `jaf stop`. Ask whether they
want to resume. Run `jaf resume` only when they explicitly ask, then check
`jaf setup status --json` again.

## Day-to-day operation

- **Refresh.** Run `jaf discover` for registered boards and
  `jaf discover --postings` if you use posting scout. Then run
  `jaf screen --summary --json` and `jaf rank`.
  Offer new relevant `near_misses` titles as synonyms; those sharing words
  with a family (`relevance`) are listed first. Run `jaf scout`
  again when the user wants new employers.
- **Report.** `jaf stats`, `jaf stats --by company`, and `jaf stats --by reason`
  for skip reasons.
- **Items for the user.** The `needs_user_review` count from `jaf stats`
  includes `NEEDS_USER`, `SUBMIT_UNCERTAIN`, and `MANUAL`. For
  `SUBMIT_UNCERTAIN`, ask the user to check their email or the ATS and
  prevent automatic retries. For `NEEDS_USER` and `MANUAL`, the user acts
  on the site themselves. `AWAITING_CODE` waits on a verification code.
- **Interview prep.** `jaf export attempt:<id>`, `jaf export job:<id>`, or
  `jaf export "<Company>"`, optionally with `--out <dir>`. Packs contain the
  recorded answers, the pinned job description, and the hash-checked CV.
- **Rehearsal.** `jaf rehearse on` is safe at any time. Run
  `jaf rehearse off` only when the user asks, because it re-enables real
  submissions; it refuses while workers run. See
  [rehearsal benchmark](#rehearsal-benchmark).
- **Kill switch.** `jaf stop` and `jaf resume` belong to the user. Tell them
  the commands; run one only when the user explicitly asks you to. Never
  create or delete the workspace `STOP` file yourself.
- **Resume setup.** In a new session, run `jaf setup status` and continue
  from `next.step`.
