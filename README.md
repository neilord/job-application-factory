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
```

Run `node dist/cli/index.js scout --count 10` to find boards that match
`preferences.yaml` using the configured agent.

Discovery stores postings as `new` for the planned prescreen step. Use
`jaf jobs add` to seed the claim queue during development. The
[CLI and Store contracts](docs/CONTRACTS.md) describe the seed format and
how to manage boards, claim jobs, and record applications.

## Is this allowed?

Apply as yourself and answer truthfully. Respect each job board's terms and
robots directives, and leave CAPTCHA challenges to the user. You are responsible
for what is submitted.
