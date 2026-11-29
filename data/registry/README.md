# Board registry

`boards.json` is a list of public ATS job boards that answered with at least
one open posting when the file was built. `jaf boards import registry`
registers them in a workspace without any network requests, so a fresh
workspace can discover tens of thousands of postings without an agent.

The list is broad and leans heavily toward technology companies. Screening
and ranking filter its postings against the candidate's preferences, and
`jaf scout` adds employers in other fields and regions.

The shipped registry contains 1,092 boards across four providers.

| ATS        | Boards |
| ---------- | -----: |
| Ashby      |    347 |
| Greenhouse |    359 |
| Lever      |    266 |
| Recruitee  |    120 |

## Source and license

The board identifiers come from
[ats-directory](https://github.com/moonie0201/ats-directory) by moonie0201,
dedicated to the public domain under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The builder
reads `companies.jsonl` and `blocklist.txt` at the commit pinned in
[`scripts/build-registry.mjs`](../../scripts/build-registry.mjs) and recorded
in `source.commit`. It keeps rows whose provider jaf supports (Ashby,
Greenhouse, Lever, Recruitee), whose `status` is `ok`, and that are not on
the blocklist. Everything else in the file (employer names, posting counts,
countries, remote flags) was read from each provider's public API by jaf's
own feed client, which honors robots.txt. The file holds only public board
metadata, no posting text. No other dataset is used.

The pinned dataset has zero Workable, Teamtailor, or Personio rows.
Register boards from those providers with `jaf scout` or `jaf boards add`.

To have a board removed, ask upstream through the ats-directory blocklist
or open an issue here.

## Fields

```json
{
  "version": 1,
  "source": { "url": "…", "commit": "<40-hex SHA>", "license": "CC0-1.0" },
  "builtAt": "<ISO timestamp>",
  "boards": [
    {
      "ats": "lever",
      "slug": "example",
      "region": "eu",
      "company": "Example",
      "postings": 12,
      "countries": ["NL", "BE"],
      "remote": true
    }
  ]
}
```

| Field       | Meaning                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `ats`       | Registry provider ID: `ashby`, `greenhouse`, `lever`, or `recruitee`.                                                            |
| `slug`      | The board identifier, lowercase, as jaf requests it.                                                                             |
| `region`    | `eu` for a Lever board on `jobs.eu.lever.co`; absent otherwise.                                                                  |
| `company`   | Employer name from the feed, else the dataset's provider-reported name, else the provider's board page, else the slug.           |
| `postings`  | Open postings at build time (always at least 1).                                                                                 |
| `countries` | Up to 10 ISO 3166-1 alpha-2 codes named in posting locations, most frequent first. Region labels such as "EMEA" are not counted. |
| `remote`    | Whether any posting was marked remote or had "remote" in its location.                                                           |

`countries`, `postings`, and `remote` describe the board on the build date and
drive the `--countries` and `--remote` import filters. Discovery always
fetches live postings.

## Rebuilding

```sh
pnpm build
node scripts/build-registry.mjs --report /tmp/registry-report.json
```

The builder downloads the dataset at the pinned commit (or reads it from
`--dataset <dir>`), probes each board through jaf's adapters with up to 12
requests in flight and 4 per host (Recruitee counts as one host), and rewrites `boards.json` with one board
per line. It prints a summary of kept, empty, and failed boards and how each
employer name was found; `--report` saves the failures. A run takes about ten
minutes. To move to a newer dataset, update the commit in the script, rebuild,
and review the diff.
