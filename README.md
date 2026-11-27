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
Use `jaf jobs add` to seed the queue during development. The
[CLI and Store contracts](docs/CONTRACTS.md) describe the seed format and
how to claim and record applications.

## Is this allowed?

Apply as yourself and answer truthfully. Respect each job board's terms and
robots directives, and leave CAPTCHA challenges to the user. You are responsible
for what is submitted.
