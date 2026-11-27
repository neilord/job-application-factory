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

## The loop

1. Run `jaf setup status --json`. It is read-only.
2. Read `next.step`, `next.detail`, and `next.command` when present. Go to the
   section below with the same name as `next.step`.
3. Finish that step with the user, then run `jaf setup status --json` again.

Steps run in this order: `prerequisites`, `workspace`, `profile`, `answers`,
`preferences`, `cv`, `browser`, `email`, `boards`, `postings`, `queue`,
`first_application`, `workers`. Each has the status `done`, `todo`, or
`optional`. Offer optional steps; skip them if the user declines. In a new
session, run `jaf setup status` first and continue from `next.step`. Never
redo a `done` step unless the user asks.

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
  (it needs web search) and runs as a worker. One is enough.

Install only after the user agrees, using their platform's usual installer.
Leave sign-ins to the agent CLIs to the user. Ask which agent the user wants
workers and scout to use; you will set `workers.agent` in `preferences`.

## workspace

Run `jaf init`. It prints the workspace path: `~/.jaf` by default, or
`JAF_HOME` if set. Keep it outside the checkout. Ask the user before choosing
a different location, and if
they do, keep `JAF_HOME` set for every later command and session. `init`
copies fictional templates (`profile.yaml`, `answers.yaml`,
`preferences.yaml`, `cv.yaml`) and creates the SQLite database.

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
- `canonical_cv_source: cv.yaml`.

Then show the user the drafted facts and ask them to confirm or correct each
one. Never invent or embellish a fact, and keep qualifiers such as "helped
build" or "about 10%". If the CV is silent, ask; do not guess. The template
email `alex@example.com` blocks claims, so it must be replaced.

Collect the gaps in a few grouped questions rather than one at a time. Assume
nothing about country, profession, or language; the user may be a nurse in
Spain or an accountant in Brazil.

1. **Authorization.** For each country they would work in: are they
   authorized, and do they need employer sponsorship? Write
   `work_authorization.<CC>.authorized` and `.requires_sponsorship`. List
   every country where they are authorized; with a populated map, unlisted
   countries are treated as needing sponsorship.
2. **Languages.** Each language and level, such as `native`, `fluent`, `B2`.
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
country or employer.

## preferences

Ask, grouped:

1. **Target roles.** Role families, each with titles and synonyms, in the
   user's languages and the job market's language. A "Pflegefachkraft" and a
   "Registered Nurse" can be one family. Set `role_families[].cv_variant` for
   each (see [cv](#cv)).
2. **Places.** Countries and cities (`geographies`), whether those are a
   preference (`geography_mode: rank`) or a hard filter (`require`), and
   preferred `work_modes`.
3. **Level.** Seniority range (`seniority.min`/`max` from `intern`, `junior`,
   `mid`, `senior`, `staff`, `principal`, `lead`, `manager`, `director`,
   `executive`, or `null`) and the most years of required experience to
   accept (`max_years_required`).
4. **Exclusions.** Titles, companies, and specialties to avoid. Favorite
   employers to rank higher.
5. **Ranking terms.** Skills, tools, or domain terms that make a posting a
   better fit (`ranking_terms.stack`, `ranking_terms.domain`) with matching
   `ranking_weights`.

Set `workers.agent` to the agent the user chose. Keep `caps.per_company` at 3
unless the user wants otherwise, and offer a `caps.daily` limit. Leave
`workers.permission: scoped` for now; you will discuss it at
[workers](#workers).

Run `jaf doctor` after editing `profile.yaml`, `answers.yaml`, and
`preferences.yaml`. Fix every reported file and field path before moving on.

## cv

Offer two options, and allow both:

- **Use their PDF unchanged.** Copy it into the workspace and add a file
  variant to `cv.yaml` that points at it with an absolute path:

  ```yaml
  variants:
    own-cv:
      file: /Users/alex/.jaf/alex-example-cv.pdf
  ```

  `default` is reserved for the generated full CV, so give the file variant
  its own name and use that name in `role_families[].cv_variant`.
- **Generate tailored variants.** Draft `cv.yaml` sections and entries from
  their CV, then define variants that `include` the entries relevant to each
  role family. Show the user the drafted content and get approval.

Either way, draft the `cv.yaml` sections from their CV so the canonical source
validates. See the [configuration reference](../../docs/configuration.md#canonical-cv-cvyaml-in-the-template)
for the format.

Run `jaf cv build --json`. It renders generated variants and validates and
hashes file variants. Open each returned PDF with the user and fix anything
they flag. If the build reports characters the font cannot render, use their
own PDF for that text.

## browser

Optional, but applying needs it. Run `jaf browser start`. It launches a
dedicated Chrome profile inside the workspace, separate from the user's
normal browser. Ask the user to bring the window to the front if it is
minimized. On Linux without a display, use `jaf browser start --headless`.
Check with `jaf browser status`.

## email

Optional. With email on, workers can read security codes and verification
links from the same ATS or company during an application. Explain that, and
that nothing else in the inbox is read. If the user wants it:

1. Set `email.enabled: true` and `email.provider: gmail` in
   `preferences.yaml`.
2. Ask the user to sign in to Gmail themselves in the dedicated Chrome window.
   Never type their password.

See [email and verification](../references/email.md).

## boards

Run `jaf scout --count <n>`. Scout is required: the agent researches
employers that match **this** user's roles, places, and preferences, and the
CLI registers each public ATS board it can verify. It proposes up to 100
boards by default. Suggest `--count 10` to `20` for a first run; it takes
several minutes and uses agent usage. Review the result with
`jaf boards list` and ask whether the employers look right. If not, adjust
`preferences.yaml` and scout again.

## postings

Fetch and filter:

```sh
jaf discover
jaf screen
jaf rank
```

`jaf discover --limit <n>` limits the number of boards fetched, not postings;
one board can list hundreds of jobs. Rerun `jaf screen` and `jaf rank` after
any preference change.

## queue

Run `jaf queue --top 20` and walk the user through it. If it shows roles they
would decline, ask why and adjust role families, synonyms, exclusions,
seniority, geography mode, or `max_years_required`. Then rerun `jaf screen`
and `jaf rank`. If the queue is empty, read `jaf screen --json`: it lists the
parked job IDs with the evidence for each.

## first_application

Do one supervised application yourself, following
[the application skill](../SKILL.md) step by step.

1. Ask the user's permission to claim a job. Set a unique `JAF_WORKER`, such
   as `operator`, then run `jaf next --claim --worker operator --json`.
2. Prepare the application in the dedicated browser. Use only confirmed
   facts and standing answers. Ask the user when a required answer is
   missing.
3. Before submitting, pause. Show the user the live posting, every answer,
   and the CV you attached. Submit only after they say yes to this specific
   application.
4. Record the outcome as the skill describes and show it to the user with
   `jaf stats`.

## workers

Optional. Workers are background agents started by `jaf workers` that each
follow [the application skill](../SKILL.md). Explain the permission modes in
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

## Day-to-day operation

- **Refresh.** Run `jaf discover`, `jaf screen`, `jaf rank`. Run `jaf scout`
  again when the user wants new employers.
- **Report.** `jaf stats`, `jaf stats --by company`, and `jaf stats --by reason`
  for skip reasons.
- **Items for the user.** `jaf stats` reports `needs_user_review`. A
  `SUBMIT_UNCERTAIN` attempt was clicked but not confirmed; ask the user to
  check their email or the ATS, and never retry it. `NEEDS_USER` and
  `MANUAL` need the user to act on the site themselves. `AWAITING_CODE`
  waits on a verification code.
- **Interview prep.** `jaf export attempt:<id>`, `jaf export job:<id>`, or
  `jaf export "<Company>"`, optionally with `--out <dir>`. Packs contain the
  recorded answers, the pinned job description, and the hash-checked CV.
- **Kill switch.** `jaf stop` and `jaf resume` belong to the user. Tell them
  the commands; run one only when the user explicitly asks you to. Never
  create or delete the workspace `STOP` file yourself.
- **Resume setup.** In a new session, run `jaf setup status` and continue
  from `next.step`.
