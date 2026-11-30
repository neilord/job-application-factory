<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img src="docs/assets/logo-light.svg" alt="Job Application Factory" width="460">
  </picture>
</p>

<p align="center">
  <strong>Your coding agent finds jobs that fit, applies on your authorization,<br>and keeps a record of every submission.</strong>
</p>

<p align="center">
  <a href="https://github.com/neilord/job-application-factory/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/neilord/job-application-factory/ci.yml?branch=main&label=CI" alt="CI status"></a>
  <a href="https://github.com/neilord/job-application-factory/releases/latest"><img src="https://img.shields.io/github/v/release/neilord/job-application-factory?label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/neilord/job-application-factory" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A524-339933?logo=nodedotjs&logoColor=white" alt="Node.js 24 or newer">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey" alt="macOS, Linux and Windows">
  <img src="https://img.shields.io/badge/status-pre--alpha-orange" alt="Pre-alpha">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#safety-by-default">Safety</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="docs/operating.md">Docs</a>
</p>

---

`jaf` is a local, open-source CLI for finding jobs, preparing applications,
and keeping a record of what you submitted. It reads public applicant
tracking system (ATS) job boards, screens and ranks postings against your
preferences, and applies through **Codex CLI** or **Claude Code** in a
dedicated Chrome profile. Your application history stays in a local SQLite
workspace for follow-up and interview prep.

<p align="center">
  <img src="docs/assets/demo.gif" alt="Animated chat: a job seeker shares their CV and preferences with their coding agent, which finds 59 matching jobs, asks for approval on the first application, then applies to the rest and reports 3 submitted and 1 needing the user for a CAPTCHA. Illustrative, with fictional data." width="100%">
</p>

<div align="center">

|               1,092                |            7            |                 2                 |                 1,300+                  |
| :--------------------------------: | :---------------------: | :-------------------------------: | :-------------------------------------: |
| verified public job boards shipped | ATS job feeds supported | agent CLIs: Codex and Claude Code | tests in CI on macOS, Linux and Windows |

</div>

## Quick start

`jaf` is built to be run by your coding agent. You talk; it runs the CLI.

```bash
git clone https://github.com/neilord/job-application-factory.git
cd job-application-factory
```

Open the folder in **Claude Code** or **Codex** and say:

```text
Set me up
```

The agent installs what's missing (with your permission), asks for your CV
and preferences, and runs everything. It pauses for your review before the
first application and asks before starting background workers, which then
apply on your authorization. Agents read [AGENTS.md](AGENTS.md).

<details>
<summary><strong>Prefer to run it by hand?</strong></summary>

<br>

```bash
pnpm install && pnpm build
node dist/cli/index.js doctor     # check prerequisites
node dist/cli/index.js init       # create the workspace at ~/.jaf
```

Then follow the [operating manual](docs/operating.md): fill in your profile,
CVs and preferences, import boards, run `jaf discover`, `jaf screen` and
`jaf rank`, and try one supervised application before starting workers.

</details>

### Requirements

- Git, Node.js 24 or newer, and pnpm 11.14.0.
- Chrome or Chromium.
- Codex CLI or Claude Code, signed in, with web search for scouting.
  Before init, either CLI passes the prerequisite check. After init, jaf
  requires the CLI selected in `workers.agent` (Codex in the template).
- Optional: a Gmail account you sign in to yourself in the dedicated Chrome,
  so workers can read security codes.

No browser plugin, Chrome extension, MCP server, or browser-use tool is
needed. jaf drives its own Chrome over the DevTools protocol; the agent only
needs a shell.

## Features

|                             |                                                                                                                                                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Find employers**          | `jaf boards import registry` registers 1,092 verified public boards with no network calls. `jaf scout` has your agent research employers in your own field and region.                                                              |
| **Discover postings**       | Reads the public job feeds of Ashby, Greenhouse, Lever, Personio, Recruitee, Teamtailor and Workable. `jaf scout --postings` finds single postings on career pages, Workday, SmartRecruiters and JOIN.                              |
| **Screen and rank**         | Hard gates for language, sponsorship, location, work authorization, clearance, AI-policy text and seniority, then an agent fit review (apply, borderline or no) and a score from your preferences. Parked jobs keep their evidence. |
| **Apply in a real browser** | Your agent fills each form in a dedicated Chrome profile, with grounded answers and a candidate-approved CV.                                                                                                                        |
| **Parallel workers**        | `jaf workers start -n 2` runs several agents at once. A SQLite store gives each job to exactly one worker.                                                                                                                          |
| **CV variants**             | Use your own PDF unchanged, or generate tailored PDFs per role family from `cv.yaml`.                                                                                                                                               |
| **Rehearsal mode**          | `jaf rehearse on` fills real forms without submitting, so you can measure speed and reliability first.                                                                                                                              |
| **Full record**             | Every attempt keeps its pinned job description, ordered answers and a SHA-256 of the CV sent. `jaf export` builds an interview-prep pack.                                                                                           |

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-dark.svg">
    <img src="docs/assets/pipeline-light.svg" alt="Pipeline: scout employers, discover postings on public ATS feeds, screen for eligibility and fit, rank against your preferences, let your agent apply in Chrome on your authorization, and record every submission." width="100%">
  </picture>
</p>

1. **Discovery.** Scout builds a registry of verified boards from your
   search preferences. Discovery reads their public feeds and saves changes
   to posting descriptions.
2. **Screen and rank.** Eligibility and preference conflicts park jobs with
   evidence. An agent gives each remaining posting a fit verdict, and
   `jaf queue` previews jobs in claim order.
3. **Claim and prepare.** A job is claimed by one worker, after checking caps,
   duplicates and the stop switch. The agent reviews the live application in
   the dedicated Chrome, prepares answers and attaches the right CV.
4. **Submit and record.** A click marker is saved before the submit click.
   The outcome, answers and CV hash are recorded. An unclear result becomes
   `SUBMIT_UNCERTAIN` for you to check instead of being retried.
5. **Review and continue.** `jaf stats` summarizes outcomes and `jaf export`
   prepares you for interviews.

The [full pipeline diagram](docs/how-it-works.md) and the
[CLI and store contracts](docs/CONTRACTS.md) cover the details.

## Safety by default

- **You stay in control.** The agent pauses before the first application and
  asks before starting workers. `jaf stop` halts workers, new claims and
  unmarked submit clicks at once.
- **No duplicate submissions.** Jobs are deduplicated across ATSs, each
  company gets at most three submissions unless you change the cap, and a
  daily cap is available.
- **Conservative permissions.** Workers run in `scoped` permission mode.
  Email access is off until you enable it, and then covers only security
  codes from the same ATS or company.
- **Private by design.** The workspace (`~/.jaf` by default) holds your
  profile, answers, CVs, application evidence, logs, and a signed-in browser
  session. Keep it private. The agent CLI you choose receives candidate
  information while preparing an application.

### What jaf will not do

The agents never solve CAPTCHAs, create accounts, enter passwords, automate
LinkedIn, invent facts about you, or tick "no AI was used" attestations.
Those are left to you, and the job is recorded as `MANUAL` or `NEEDS_USER`.

## FAQ

<details>
<summary><strong>Is this allowed?</strong></summary>

<br>

Apply as yourself and answer truthfully. Respect each ATS's or employer's
terms, robots directives, and application instructions. You authorize and are
responsible for what is submitted.

</details>

<details>
<summary><strong>Where do the jobs come from?</strong></summary>

<br>

From the public job feeds of Ashby, Greenhouse, Lever, Personio, Recruitee,
Teamtailor and Workable boards. The shipped registry is built from the CC0
[ats-directory](https://github.com/moonie0201/ats-directory) dataset
([details](data/registry/README.md)) and leans toward technology companies,
so `jaf scout` adds employers in your own field and region. You can also
register a hosted Teamtailor or Personio careers URL with
`jaf boards add <url> --company <name>`, or add a single posting with
`jaf jobs add`.

</details>

<details>
<summary><strong>Can I review applications before anything is submitted?</strong></summary>

<br>

Yes. The first application is supervised: the agent pauses so you can check
the live posting, every answer and the attached CV before you authorize the
click. Rehearsal mode (`jaf rehearse on`) lets workers fill complete forms
without submitting anything.

</details>

<details>
<summary><strong>What does it cost?</strong></summary>

<br>

jaf is free and MIT licensed. Scouting, fit reviews and applications use your
own Codex CLI or Claude Code subscription or API usage.

</details>

<details>
<summary><strong>Which platforms are supported?</strong></summary>

<br>

macOS is the primary platform. Linux and Windows are beta and tested in CI on
every push.

</details>

<details>
<summary><strong>How do I add support for another ATS?</strong></summary>

<br>

See [Adding an ATS](docs/adding-an-ats.md).

</details>

## Documentation

| Guide                                      | What's inside                                                    |
| ------------------------------------------ | ---------------------------------------------------------------- |
| [Operating manual](docs/operating.md)      | The full walkthrough, for running it by hand                     |
| [Configuration](docs/configuration.md)     | `profile.yaml`, `answers.yaml`, `preferences.yaml` and `cv.yaml` |
| [Workers and permissions](docs/workers.md) | Parallel workers, permission modes, recovery and rehearsal       |
| [How it works](docs/how-it-works.md)       | The pipeline from discovery to interview prep                    |
| [Adding an ATS](docs/adding-an-ats.md)     | Extending discovery to a new job feed                            |
| [Changelog](CHANGELOG.md)                  | What changed in each release                                     |

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and
[AGENTS.md](AGENTS.md) first, use fictional data in examples and tests, and
run the checks before opening a pull request. Report vulnerabilities
privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

<p align="center"><sub>If jaf saves you time, a ⭐ helps other job seekers find it.</sub></p>
