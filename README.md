# Job Application Factory

`jaf` is a local, open-source CLI for finding jobs, preparing applications, and
keeping a record of what you submitted. It reads public applicant tracking
system (ATS) job boards, screens and ranks postings against your preferences,
and coordinates Codex CLI or Claude Code in a dedicated Chrome profile. The
local SQLite workspace keeps your application history for follow-up and
interview prep.

The project is pre-alpha. **macOS is the primary platform. Linux and Windows
are beta.**

## Safety defaults

Email access is off. See [worker permissions](docs/workers.md) for the
default `scoped` mode, `safe` mode, and opt-in `unattended` mode. A
per-company cap defaults to three submissions, with active claims reserving
slots. A daily cap is optional. The CLI deduplicates across ATSs and records a
marker before a submit click. If the outcome is unclear, check it yourself
before taking further action. Workers are instructed to apply only with your
authorization. Use `jaf stop` to stop workers, new claims, and unmarked submit
clicks.

Keep the workspace private. It can contain your profile, answers, CVs,
application evidence, logs, and a signed-in browser session. The selected
agent can receive candidate information while preparing an application.

## Is this allowed?

Apply as yourself and answer truthfully. Check and respect each ATS's or
employer's terms, robots directives, and application instructions. Review the
application and authorize what gets submitted. You are responsible for what
is submitted. Leave CAPTCHA challenges and account sign-ins to the user. The
application skill prohibits CAPTCHA solving, account creation, password entry,
LinkedIn automation, and false “no AI was used” attestations.

## Requirements and installation

- Git, Node.js 24 or newer, and pnpm 11.14.0 for installing from a checkout.
- Chrome or Chromium for applying.
- Codex CLI or Claude Code on your PATH, signed in and able to use web search
  for scouting. You need one agent CLI.
- The built-in browser and form helpers use Chrome DevTools from Node.js.
  An agent with shell access can use them directly.

Install pnpm if needed, then build from GitHub and install the `jaf` command.

```sh
npm install --global pnpm@11.14.0
git clone https://github.com/neilord/job-application-factory.git
cd job-application-factory
pnpm install
pnpm build
npm install --global .
jaf version
jaf --help
```

npm may warn that `job-application-factory` has an install script that is not
covered by `allowScripts`. That `prepare` script only builds the CLI from the
checkout.

Keep the checkout available when using this local install. You can also use
`node dist/cli/index.js` from the checkout in place of `jaf`. If your shell
cannot find `jaf`, check that npm's global executable directory is on PATH.

## First application

1. **Initialize.** Run `jaf init`. It prints the workspace path, which defaults
   to `~/.jaf`. Set `JAF_HOME` in your shell before running commands if you want
   a different workspace.
2. **Replace the fictional configuration.** Edit `profile.yaml` with your
   identity, eligibility, and verifiable experience. Edit `answers.yaml` with
   your standing answers and `preferences.yaml` with your target roles,
   locations, and selected agent (`workers.agent`). Edit `cv.yaml` with your
   experience and align its variant names with the role families. Run
   `jaf doctor` to validate the files and check the installed tools. See the
   [configuration reference](docs/configuration.md). Claims are refused while
   the profile still uses the template email address.
3. **Build and review your CVs.** Run `jaf cv build` and open the PDFs at the
   returned paths. The default variant includes the full CV.
4. **Start your dedicated browser.** Run `jaf browser start`. Bring the Chrome
   window to the foreground if it is minimized. If you want email
   verification, set `email.enabled: true` and `email.provider: gmail` in
   `preferences.yaml`, then sign in to Gmail yourself in this window. See
   [email and verification](skill/references/email.md).
5. **Scout employers in your field.** Run `jaf scout`. This is a required
   onboarding step. The agent researches employers matching **your** roles,
   geography, and preferences. The CLI registers boards when it can verify
   the employer against public ATS data. It proposes up to 100 boards by
   default; use `jaf scout --count 10` for a smaller first run. Review the
   results with `jaf boards list`.
6. **Fetch postings.** Run `jaf discover` to refresh the registered boards.
   `--limit <n>` limits the number of boards fetched, not postings; one board
   can list hundreds of jobs.
7. **Screen.** Run `jaf screen` to apply eligibility and preference gates to
   the descriptions.
8. **Rank.** Run `jaf rank` to score the screened jobs.
9. **Inspect the queue.** Run `jaf queue` to preview the jobs eligible for a
   claim. Revisit the earlier steps if the queue turns up roles you would
   decline.
10. **Try one application interactively.** Start your signed-in Codex CLI or
    Claude Code and give it the absolute path to
    [`skill/SKILL.md`](skill/SKILL.md) in the checkout. Tell it to use your
    workspace, claim one job, and pause for your review before submission.
    Check the live posting, every answer, and the attached CV. Authorize the
    final click only when you are satisfied. The claim returns a
    `claim_token` to pass as `--claim-token` or `JAF_CLAIM_TOKEN` for
    `mark-click`, `form submit`, `record`, and `skip`. The agent can use
    `jaf browser open`, `tabs`, `text`, and `click` to reach the application,
    then `jaf form inspect` to find the submit control. It can save evidence
    with `jaf browser screenshot` and clean up with `jaf browser close-tabs`.
    Review the recorded outcome. See the
    [worker browser commands](docs/skill.md#worker-browser-commands).
11. **Start workers when you are ready.** Run `jaf workers start -n 1` initially.
    Increase the worker count after reviewing the results. See
    [worker setup, permissions, and recovery](docs/workers.md).
12. **Review outcomes and prepare for interviews.** Run `jaf stats` or
    `jaf stats --by company`. Use `jaf export attempt:1` with your attempt ID,
    `jaf export job:1` with a job ID, or `jaf export "Example Company"` for a
    company's application history. Add `--out <dir>` to choose the destination.
    Packs default to the workspace's `exports/` directory and contain the
    recorded answers, pinned job description, and a hash-verified CV when
    available.

Run `jaf --help` or `jaf <command> --help` for command syntax. See
[how it works](docs/how-it-works.md), [adding an ATS](docs/adding-an-ats.md),
and the [original project plan](docs/PLAN.md).
