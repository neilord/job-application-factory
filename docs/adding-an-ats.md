# Adding an ATS

An ATS integration has two surfaces. The CLI reads the public jobs feed,
and the application skill explains how to handle the corresponding live
application form. Current discovery adapters cover Ashby, Greenhouse, Lever,
Personio, Recruitee, Teamtailor, and Workable.

1. **Find the public feed.** Confirm provider terms and robots directives
   for the endpoints you plan to read. Identify the canonical board slug,
   posting ID, display name, posting and application URLs, pagination,
   and completeness signals. Use publicly accessible endpoints.
2. **Register the provider.** Add the ATS to `atsSchema` and define the
   canonical hosted board URL in `boardUrl`. Enforce provider-specific
   slug and region rules in `boardSchema`. Check that a persisted board
   can be reconstructed by `registeredSpec`.
   [Registry schema](../src/registry/schema.ts)
3. **Normalize postings.** Add the feed URL and field mapping in
   `src/discovery/adapters.ts`. Preserve stable provider IDs and use the
   shared normalization for URLs, work mode, location, timestamps, and
   description text. Keep unknown optional values nullable. Use the shared
   `PublicHttp` client for robots policy, crawl pacing, redirects, and
   rate-limit handling. Fail incomplete or inconsistent scans before they
   can close existing jobs. Cover pagination and empty feeds.
   [Adapters](../src/discovery/adapters.ts), [HTTP policy](../src/discovery/http.ts)
4. **Support scout.** Add the ATS to the scout prompt and supply trustworthy
   provider metadata for the employer name. Scout registration corroborates
   the proposal against that metadata. If the feed omits the display name,
   look for an equivalent public provider endpoint or hosted-board metadata.
   [Scout](../src/scout/index.ts), [Board registration](../src/registry/index.ts)
5. **Document the application surface.** Extend the ATS reference with how to
   recognize the live application, its redirects, form controls, upload and
   confirmation behavior, and any manual blockers. Preserve all claim,
   review, click-marker, and authorization checks.
   For discovery-only integrations, document how to open the posting and use
   the generic form helpers.
   [ATS notes](../skill/references/ats.md), [Form helpers](../skill/references/forms.md)
6. **Test locally.** Add a fictionalized feed fixture and tests for field
   mapping, malformed and incomplete feeds, and the refresh behavior. The
   existing tests cover registration, discovery, screening, and job closure.
   Use an isolated workspace when checking the CLI against a permitted live
   public board, and check the application form with a local fixture. Add
   fixtures for the ATS's custom widgets to `test/smoke/fixtures/`, with
   assertions in `test/smoke/choices.mjs`.

```sh
pnpm exec vitest run test/discovery.test.ts test/discovery-review.test.ts test/discovery-store.test.ts
pnpm build
node test/smoke/forms.mjs
node test/smoke/choices.mjs
jaf boards --help
jaf discover --help
```

For an approved public board, replace the placeholders before running
these commands. Registration and validation read the feed. Discovery saves
its jobs and description snapshots in the selected workspace.

```sh
jaf boards add <ats> <slug> --company "<name>"
jaf boards validate <ats> <slug>
jaf discover --ats <ats> --slug <slug>
```

Teamtailor uses `/jobs.rss` on the hosted careers site and reads additional
pages with `offset` after the first 100 postings.
[Teamtailor RSS guide](https://support.teamtailor.com/en/articles/11171756-rss-feed-how-to-guide)

Personio uses `/xml?language=en` on the employer's `jobs.personio.de` or
`jobs.personio.com` host. Preserve the returned description text so screening
can detect its actual language. Employer corroboration reads the hosted page's
title metadata because the XML's optional subcompany names are specific to individual postings.
[Personio XML guide](https://support.personio.de/hc/en-us/articles/207576365)
