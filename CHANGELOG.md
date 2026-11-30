# Changelog

All notable changes to this project are documented here. Full notes are on
the [releases page](https://github.com/neilord/job-application-factory/releases).
The project follows [semantic versioning](https://semver.org) and is
pre-alpha, so minor versions may include breaking changes.

## [0.2.0] - 2026-11-30

Smarter screening, Greenhouse and Ashby forms that complete, two new job
sources, and a scout that finds individual postings on employer career pages.

### Added

- Agent fit review (`screening.fit_review: agent`, on by default) rates each
  posting apply, borderline or no using your CV and `profile.skills`.
  Reviews are cached.
- Teamtailor and Personio job sources, added with
  `jaf boards add <url> --company <name>`.
- Posting scout: `jaf scout --postings` finds single postings on employer
  career pages and other ATSs, and `jaf discover --postings` keeps them fresh.

### Changed

- Workers fill Greenhouse's hosted form, and Ashby and react-select dropdowns
  count as answered only once the choice sticks.
- `jaf record DRAFTED` is refused while required questions are unanswered.
- `MANUAL`, `NEEDS_USER` and `BLOCKED` outcomes require `--reason`.
- Each worker gets its own scratch folder.

### Fixed

- Fewer false rejections for team-experience years, multi-level titles,
  optional languages, clearance eligibility and US Georgia.
- Stale dependencies now print a "run pnpm install" message instead of
  crashing.

### Upgrading

Run `pnpm install`, `pnpm build` and `jaf init` to apply the database
migrations.

## [0.1.0] - 2026-11-27

First public release: scouting and discovery on Ashby, Greenhouse, Lever,
Recruitee and Workable boards; screening gates and ranking; parallel Codex
and Claude Code workers in `scoped` permission mode; submit markers and
per-company caps; CV variants; interview-prep exports; and opt-in email for
security codes.

[0.2.0]: https://github.com/neilord/job-application-factory/releases/tag/v0.2.0
[0.1.0]: https://github.com/neilord/job-application-factory/releases/tag/v0.1.0
