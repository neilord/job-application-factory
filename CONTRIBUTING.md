# Contributing

Use Node.js 24 or later and pnpm. Run `pnpm install`, `pnpm lint`,
`pnpm typecheck`, `pnpm test`, and `pnpm build` before opening a pull request.

Use fictional data in examples and tests. Maintainers can run a local privacy
check with `git grep -niE -f .privacy-denylist` using an untracked file with one
pattern per line. CI accepts the same patterns via the optional repository secret
`JAF_PRIVACY_DENYLIST`.
