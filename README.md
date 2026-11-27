# Job Application Factory

`jaf` is a local CLI for queuing job applications and keeping an audit trail of
the answers, CVs, and confirmation evidence associated with them.

The project is in pre-alpha. See the [project plan](docs/PLAN.md).

## Quick start

Requires Node.js 24 or later and pnpm. Run these commands from a checkout.

```sh
pnpm install
pnpm build
node dist/cli/index.js init
node dist/cli/index.js doctor
```

Edit the sample YAML files in `~/.jaf` or the directory set by `JAF_HOME`.
Import the example boards and fetch their current postings.

```sh
node dist/cli/index.js boards import example
node dist/cli/index.js discover
node dist/cli/index.js screen
node dist/cli/index.js rank
node dist/cli/index.js queue
```

Use `jaf discover --limit 10` to refresh at most ten registered active boards
in ATS and slug order. Each selected board's feed is read in full. A paginated
Lever board is scanned twice before missing postings can close. Public feed
requests honor robots rules and store provider rate-limit deadlines under the
workspace's `cache/retry-after/` directory.

Run `jaf scout --count 10` to find boards that match `preferences.yaml` using
the configured agent. Scout registers a proposal only when feed or hosted-board
metadata corroborates the proposed employer name.

`screen` parks postings with an explicit conflict or a missing description.
An uncertain sponsorship jurisdiction or a missing work authorization entry
is saved as a review flag and the posting stays eligible for ranking.
`rank` scores the remaining postings from `preferences.yaml` and makes them
available to claim. The [CLI and Store contracts](docs/CONTRACTS.md) describe
the gates, ranking signals, and how to claim jobs and record applications.

## Build CV variants

Edit `cv.yaml` with your verified experience. Give each entry a unique ID and
list the IDs each variant should include. Match each variant name to
`role_families[].cv_variant` in `preferences.yaml`.

```sh
node dist/cli/index.js cv build --variant engineering
```

Omit `--variant` to build every variant, including the full `default` CV. Review
the PDF at the returned path before using it. When the PDF changes, the build
writes a new file so past applications can still reference the CV they used.

## Apply with the dedicated browser

Run `jaf browser start` to launch Chrome with its own profile in the workspace.
Use `jaf browser status` to check it and `jaf browser stop` to close it.
From a checkout, substitute `node dist/cli/index.js` for `jaf`.

The [application skill](skill/SKILL.md) guides an agent through one claimed
application, from checking the posting to recording the result. The
[form helper guide](skill/references/forms.md) covers inspection, entry,
attachments, and marking an attempt before the final click.

## Run application workers

Run `jaf workers start -n 8 --agent codex` to start a background supervisor
with up to eight workers. Use `jaf workers status`, `jaf workers logs`, and
`jaf workers stop` to manage it. See the worker contract for configuration,
browser recovery, and retry behavior. [Worker supervisor](docs/CONTRACTS.md#m6-worker-supervisor)

## Is this allowed?

Apply as yourself and answer truthfully. Respect each job board's terms and
robots directives, and leave CAPTCHA challenges to the user. You are responsible
for what is submitted.
