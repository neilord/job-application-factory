# Job Application Factory

`jaf` is a local, open-source CLI for finding jobs, preparing applications,
and keeping a record of what you submitted. It reads public applicant tracking
system (ATS) job boards, screens and ranks postings against your preferences,
and applies through Codex CLI or Claude Code in a dedicated Chrome profile.
Your application history stays in a local SQLite workspace for follow-up and
interview prep.

The project is pre-alpha. **macOS is the primary platform. Linux and Windows
are beta** and tested in CI.

## Your coding agent runs this

1. Clone the repository:
   `git clone https://github.com/neilord/job-application-factory.git`
2. Open the folder in Claude Code or Codex.
3. Say "Set me up".

The agent installs what's missing (with your permission), asks for your CV
and preferences, and runs everything. It pauses for your review before the
first application and asks before starting background workers, which then
apply on your authorization. Agents read
[AGENTS.md](AGENTS.md).

## Requirements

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

## Where jobs come from

jaf reads the public job feeds of Ashby, Greenhouse, Lever, Personio,
Recruitee, Teamtailor, and Workable boards. `jaf boards import registry` registers a shipped list of
over a thousand verified public boards, mostly technology companies, built
from the CC0 [ats-directory](https://github.com/moonie0201/ats-directory)
dataset ([details](data/registry/README.md)). `jaf scout` then asks your
agent to find employers in your own field and region. You can also register
a hosted Teamtailor or Personio careers URL with
`jaf boards add <url> --company <name>`.

## Safety defaults

Email access is off. Workers run in `scoped` permission mode by default. Each
company gets at most three submissions unless you change the cap, and a daily
cap is available. The CLI deduplicates jobs across ATSs and records a marker
before every submit click, so an unclear result is flagged for you instead of
retried. Use `jaf stop` to stop workers, new claims, and unmarked submit
clicks.

Keep the workspace (`~/.jaf` by default) private. It holds your profile,
answers, CVs, application evidence, logs, and a signed-in browser session.
The agent CLI you choose receives candidate information while preparing an
application.

## Is this allowed?

Apply as yourself and answer truthfully. Respect each ATS's or employer's
terms, robots directives, and application instructions. You authorize and are
responsible for what is submitted. The agents never solve CAPTCHAs, create
accounts, enter passwords, automate LinkedIn, or tick "no AI was used"
attestations; those are left to you.

## Documentation

- [Operating manual](docs/operating.md): the full walkthrough, for running
  it by hand
- [Configuration](docs/configuration.md)
- [Workers and permissions](docs/workers.md)
- [How it works](docs/how-it-works.md)
- [Adding an ATS](docs/adding-an-ats.md)
