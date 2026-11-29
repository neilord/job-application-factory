# Configuration

Run `jaf doctor` to check for Node.js 24 or newer, Chrome or Chromium, and an
agent CLI on `PATH`. In an initialized workspace, doctor requires the CLI
selected by `workers.agent` even when other preference fields are invalid.
If doctor cannot determine the configured agent, either Codex or Claude Code
passes the agent check. Before initialization, doctor reports
`not_initialized` and points to `jaf init`. Use `--json` to read the full
report programmatically, including when doctor exits with code 5.

Run `jaf init` to create the YAML templates in `JAF_HOME`. The default workspace
is `~/.jaf`. Relative `JAF_HOME` paths resolve from the invoking directory.
Replace the fictional profile, answers, and CV with your own information.
An `example.com` profile email blocks `jaf next --claim` and `jaf form submit`.
When a generated CV variant would render the template summary or an entry
titled like a template entry, `jaf next --claim` and `jaf workers start` are
blocked. A CV made only of supplied PDFs is not checked for template content.
Run `jaf doctor` after editing. It reports placeholder identities and YAML or
validation errors with the affected file and field path. It also validates the
canonical CV at `canonical_cv_source` and the variants referenced by role
families and language mappings.

Run `jaf setup status` for the next setup step. With `--json`, the report
includes the step states and the next command when one is available. Setup
requires a personalized profile, valid standing answers that differ from the
shipped template, usable PDFs for the required variants, and a customized
role family. It also checks posting sources, posting and queue history,
the dedicated browser profile, and a submit outcome. Email and workers
are optional. See the [setup status contract](CONTRACTS.md#setup-status).

Two workspace marker files are not configuration but change behavior.
`STOP`, written by `jaf stop` and removed by `jaf resume`, blocks claims and
submit markers. `REHEARSAL`, written by `jaf rehearse on` and removed by
`jaf rehearse off`, lets workers fill forms completely while jaf refuses
every submit. A rehearsal outcome never counts as the setup step's submit
outcome. See [rehearsal mode](CONTRACTS.md#rehearsal-mode).

The [workspace schemas](../src/config/schema.ts) and
[canonical CV schema](../src/cv/schema.ts) define accepted keys and defaults.
Update this reference when changing a schema. The files use strict objects,
so unknown fixed keys fail validation. Fields are required unless marked
optional or defaulted. A nullable field can be set to `null`. Text is trimmed
and must be nonempty unless noted.

## `profile.yaml`

Store candidate facts and their supporting evidence. Use uppercase two-letter
country codes such as `US`, and the work modes `remote`, `hybrid`, and `onsite`.

| Field                                               | Value                                                                                                                                                                             |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity.name`                                     | Name to use on applications.                                                                                                                                                      |
| `identity.email`                                    | Valid email address.                                                                                                                                                              |
| `identity.phone`                                    | Phone number as text, including the country prefix when appropriate.                                                                                                              |
| `location.city`                                     | Current city.                                                                                                                                                                     |
| `location.country`                                  | Current country code.                                                                                                                                                             |
| `location.region`                                   | Optional region, state, or province.                                                                                                                                              |
| `links.<name>`                                      | URL by label, such as a portfolio. Use `{}` for an empty map.                                                                                                                     |
| `work_authorization.<country>.authorized`           | Boolean for authorization to work in that country. Use `{}` for an empty authorization map.                                                                                       |
| `work_authorization.<country>.requires_sponsorship` | Boolean for whether employer sponsorship is required.                                                                                                                             |
| `availability.notice_days`                          | Nonnegative integer or `null`.                                                                                                                                                    |
| `availability.start_date`                           | ISO calendar date `YYYY-MM-DD` or `null`. Quote dates in YAML.                                                                                                                    |
| `availability.willing_to_relocate`                  | Boolean. When false, titles requiring a move ("Relocation to Cyprus"), scoped remote roles outside the home country, and residence clauses ("must be based in A") fail screening. |
| `availability.work_modes`                           | List of work modes the candidate can accept.                                                                                                                                      |
| `security_clearances`                               | List of current clearances. Defaults to `[]`.                                                                                                                                     |
| `primary_language`                                  | Optional lowercase ISO 639-1 answer language, such as `en` or `de`.                                                                                                               |
| `languages[].language`                              | Language name or code.                                                                                                                                                            |
| `languages[].level`                                 | Proficiency string, such as `fluent`.                                                                                                                                             |
| `education[].institution`                           | School or institution.                                                                                                                                                            |
| `education[].qualification`                         | Qualification or degree.                                                                                                                                                          |
| `education[].field`                                 | Optional field of study.                                                                                                                                                          |
| `education[].graduation_year`                       | Optional positive integer.                                                                                                                                                        |
| `experience_claims[].claim`                         | Factual statement you can substantiate.                                                                                                                                           |
| `experience_claims[].evidence`                      | Supporting fact, record, or pointer to evidence.                                                                                                                                  |
| `skills`                                            | Optional list of core technologies, domains, and credentials the CV evidences, such as `[TypeScript, REST API integrations]`. Unique, case-insensitively. Defaults to `[]`.       |
| `salary.expectations.<region>.currency`             | Three-letter uppercase currency code. Use `{}` for an empty expectations map.                                                                                                     |
| `salary.expectations.<region>.min`                  | Nonnegative number.                                                                                                                                                               |
| `salary.expectations.<region>.max`                  | Optional number at least as large as `min`.                                                                                                                                       |
| `salary.expectations.<region>.period`               | `annual`, `monthly`, or `hourly`.                                                                                                                                                 |
| `salary.current_salary_policy`                      | `decline` or `disclose`.                                                                                                                                                          |
| `canonical_cv_source`                               | Path to your canonical CV YAML. Relative paths resolve from the workspace.                                                                                                        |
| `about_me`                                          | Motivation and context in your own words. May be empty.                                                                                                                           |

## `answers.yaml`

Use `answers: []` if you have no standing answers. Sensitive categories are
`diversity` and `salary_history`.

| Field                          | Value                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------- |
| `sensitive.opt_in`             | Allowed sensitive categories. Defaults to `[]`.                                        |
| `sensitive.decline_answer`     | Fallback phrasing. Defaults to `Decline to answer`.                                    |
| `answers[].match`              | At least one phrase or question wording to match.                                      |
| `answers[].scope.company`      | Limit to this employer. Defaults to `null`.                                            |
| `answers[].scope.country`      | Limit to this uppercase two-letter country code. Defaults to `null`.                   |
| `answers[].type`               | Text label for the answer or form control type.                                        |
| `answers[].answer`             | JSON-compatible YAML value, including text, numbers, booleans, lists, maps, or `null`. |
| `answers[].source`             | Origin of the answer, such as a profile field.                                         |
| `answers[].grounding`          | Context explaining why the answer is true and applicable.                              |
| `answers[].sensitive_category` | A sensitive category or `null` (default). A category requires a matching opt-in.       |

## `preferences.yaml`

Lists may be empty unless a minimum is shown. The seniority levels in order
are `intern`, `junior`, `mid`, `senior`, `staff`, `principal`, `lead`, `manager`,
`director`, and `executive`. Use `null` for an open end of a seniority range.

| Field                                 | Value                                                                                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `role_families[].name`                | A label for a target family of jobs.                                                                                                      |
| `role_families[].titles`              | List of at least one preferred title.                                                                                                     |
| `role_families[].synonyms`            | List of alternate title phrases.                                                                                                          |
| `role_families[].cv_variant`          | Name of the CV variant to suggest for a match.                                                                                            |
| `cv_language_variants.<language>`     | CV variant for a confident lowercase ISO 639-1 posting language. Defaults to `{}`. Overrides the role-family suggestion.                  |
| `writing.answer_language`             | `posting` (default) uses the posting language when confidently detected. `profile` uses the candidate's primary language.                 |
| `exclusions.titles`                   | List of title phrases to exclude.                                                                                                         |
| `exclusions.companies`                | List of employers to exclude.                                                                                                             |
| `exclusions.specialties`              | List of specialty phrases to exclude.                                                                                                     |
| `geographies`                         | Preferred locations, countries, or region aliases for onsite and hybrid work.                                                             |
| `geography_aliases.<name>`            | List of current uppercase ISO 3166-1 alpha-2 codes for a place name. Defaults to `{}`.                                                    |
| `remote_geographies`                  | Preferred remote countries, names, or aliases. Defaults to `null` to reuse `geographies`. Use `[]` for no remote matches.                 |
| `geography_mode`                      | `rank` (default) scores preferred places. `require` also checks them in screening.                                                        |
| `allow_unmatched_roles`               | Defaults to `false`. Set to `true` to allow titles outside the configured role families.                                                  |
| `work_modes`                          | List of preferred `remote`, `hybrid`, or `onsite` modes.                                                                                  |
| `seniority.min`                       | Minimum title seniority or `null`.                                                                                                        |
| `seniority.max`                       | Maximum title seniority or `null`.                                                                                                        |
| `max_years_required`                  | Maximum required years of experience as a nonnegative integer, or `null` for no limit. Usually the candidate's years plus 2.              |
| `ranking_weights.role_family`         | Weight for a matching role family. Omit for zero.                                                                                         |
| `ranking_weights.geography`           | Weight for a matching preferred geography. Omit for zero.                                                                                 |
| `ranking_weights.work_mode`           | Weight for a matching preferred work mode. Omit for zero.                                                                                 |
| `ranking_weights.stack`               | Weight for a matching technology. Omit for zero.                                                                                          |
| `ranking_weights.domain`              | Weight for a matching domain term. Omit for zero.                                                                                         |
| `ranking_weights.favorite`            | Weight for a preferred employer. Omit for zero.                                                                                           |
| `ranking_weights.freshness`           | Weight for posting recency. Omit for zero.                                                                                                |
| `ranking_terms.stack`                 | List of tools or technologies to match against descriptions. Defaults to `[]`.                                                            |
| `ranking_terms.domain`                | List of domain terms to match against titles and descriptions. Defaults to `[]`.                                                          |
| `favorites`                           | List of preferred employers. Scout also treats them as examples and looks for similar employers.                                          |
| `caps.per_company`                    | Nonnegative cap on submissions plus active reservations per normalized company. Defaults to `3`.                                          |
| `caps.daily`                          | Nonnegative cap on today's UTC submissions plus active reservations or `null` for no daily cap. Defaults to `null`.                       |
| `workers.agent`                       | `codex` (default) or `claude`. Also selects the scout agent.                                                                              |
| `workers.model`                       | Model name for the selected CLI or `null` for its default. Defaults to `null`.                                                            |
| `workers.effort`                      | CLI-specific reasoning effort or `null` for its default. Defaults to `null`. The worker flag accepts `low`, `medium`, `high`, or `xhigh`. |
| `workers.count`                       | Positive number of worker slots as an integer. Defaults to `1`.                                                                           |
| `workers.permission`                  | `scoped` (default), `safe`, or `unattended`. See [worker permissions](workers.md#permissions).                                            |
| `workers.poll_seconds`                | Integer from 1 to 3600. Defaults to `15`.                                                                                                 |
| `workers.usage_backoff_minutes`       | Integer from 1 to 525600. Defaults to `180`.                                                                                              |
| `workers.rate_limit_hold_minutes`     | Integer from 0 to 525600. Defaults to `30`. Zero disables ATS holds.                                                                      |
| `workers.awaiting_code_retry_minutes` | Integer from 1 to 525600. Defaults to `30`.                                                                                               |
| `workers.awaiting_code_max_retries`   | Nonnegative integer. Defaults to `2`. Zero sends a pre-click verification wait to user review when the wait expires.                      |
| `workers.drain_grace_minutes`         | Integer from 0 to 525600. Defaults to `10`. Zero ends the drain grace period immediately.                                                 |
| `workers.log_transcripts`             | Boolean. Defaults to `false`. Set to `true` to include redacted agent output in worker logs.                                              |
| `workers.max_pages`                   | Positive integer. Restart Chrome when its page count exceeds this. Defaults to `45`.                                                      |
| `email.enabled`                       | Required boolean. The template sets it to `false`.                                                                                        |
| `email.provider`                      | Required provider name when enabled, such as `gmail`. May be `null` when disabled, as in the template.                                    |

Ranking recognizes `role_family`, `geography`, `work_mode`, `stack`, `domain`,
`favorite`, and `freshness`. Role families prefer exact title or synonym
matches, then whole phrases, then the term's words in order with at most two
extra words inserted in total, using configuration order for ties. An
inserted-words match must lie within one part of the title, where `/`, `|`,
`,`, `(`, `)` and a hyphen or dash with spaces on both sides separate parts.
Every inserted word must be an allowed qualifier: a seniority or level word
("Senior", "Sr", "Junior", "Lead", "Principal", "Staff", "Chief", "Mid-Level",
"Intermediate", "II"), a cloud platform ("Cloud", "AWS", "GCP", "Azure",
"Kubernetes"), "Software" after a software
discipline ("Backend", "Frontend", "Full Stack", "Web", "Mobile", "iOS",
"Android", "ML", "AI", "Data", "Platform", "Software"), "Development" after
one of those disciplines other than "Data" and "Platform" and before
"Engineer" or "Developer", or one of your own `ranking_terms.stack` and
`ranking_terms.domain` terms, compared without regard to case. Programming
languages, runtimes and frameworks are not built in: "Python" in "Senior
Backend Python Engineer" names a different stack, so it counts only when it
is one of your `ranking_terms.stack` terms. Common spellings of a stack term
count as that term: `Go`/`Golang`, `Node`/`NodeJS`/`Node.js`,
`TypeScript`/`TS`, `JavaScript`/`JS`, `.NET`/`dotnet`, `PostgreSQL`/`Postgres`,
`Ruby`/`Rails`/`Ruby on Rails`/`RoR`, `C#`/`CSharp`, `C++`/`CPP`,
`React`/`ReactJS`/`React.js` and `Vue`/`VueJS`/`Vue.js`. A multi-word
term counts each of its words toward the two. Your ranking terms widen title
matching, so a term that names a different function would let that role in:
a term containing "Marketing", "Sales", "Operations", "Ops", "Support",
"Analytics", "Security", "Data", "Design", "Finance", "Legal", "HR",
"Program", "Project" or a testing word is therefore never used as an inserted
word. Other domain words can still change the role, so keep domain terms to
the subject matter you want ("Payments", "Healthcare"), and list a title
such as "Product Growth Manager" as a synonym instead. "Systems Software
Engineer" does not match "Systems Engineer", and "Product Development
Engineer" does not match "Product Engineer". The full built-in list is
`TITLE_QUALIFIERS` in `src/matching.ts`. Words before or after the matched
words are not checked, except that a testing word ("QA", "QC", "Quality",
"Assurance", "Test", "Testing", "Tester", "SDET", "Verification",
"Validation", including dotted forms such as "Q.A.") anywhere in the title
outside the term's own words fails the match. For example, with stack
`Python`, "Senior Backend Python Developer" and "Senior Python Backend
Developer" match the synonym "Senior Backend Developer"; with stack
`TypeScript`, `Go` and `PostgreSQL` they do not, while "Senior Backend Golang
Engineer" matches "Senior Backend Engineer". "Software Development Engineer
II" matches "Software Engineer". "Senior Data Engineer" does not match "Senior
Backend Engineer", "Backend Lead / Data Engineer" does not match "Backend
Engineer", "Software Safety Engineer" and "Software Development Engineer in
Test" do not match "Software Engineer", "Product Category Manager" and
"Product Development Manager" do not match "Product Manager", and "Account
Payable Executive" does not match "Account Executive". With domain
`payments`, "Senior Backend Payments Engineer" matches "Senior Backend
Engineer"; with stack `Full Stack`, so does "Senior Backend Full-Stack
Engineer". Your terms widen matching on purpose, so a domain term such as
"data" also lets "Software Data Engineer" match "Software Engineer". The
allowlist errs toward rejecting: "Backend Services Engineer" and "Data
Platform Engineer" do not match "Backend Engineer" or "Data Engineer" unless
you add the title as a synonym or the word as a ranking term. These rules only
apply to inserted-words matches: an exact or whole-phrase match, such as
"Senior QA Data Engineer" for "Data Engineer", still counts. So does a
language named outside the matched words: "Backend Engineer (Ruby)" and
"Senior Java Software Engineer" still match "Backend Engineer" and "Software
Engineer" whatever your stack, because the matched words are contiguous. Add
such languages to `exclusions.titles` (for example `Ruby`) when you never
want them, or dismiss them in queue review. Title exclusions still apply to
every match.
When no family matches, matching runs again with simple English plurals
folded on both the title and the family side: a trailing "s" is dropped from
words of five or more letters, so "Solution Engineer" matches "Solutions
Engineer" and "Implementation Specialists" matches "Implementation
Specialist". "Sales", "Systems", "Operations", the names "Kubernetes",
"Rails", "Windows" and "Jenkins", and words ending in "ss", "us", "is", "ics"
or "ops" ("Business", "Analysis", "Analytics", "DevOps"), are left unchanged,
so "System Engineer" still does not match "Systems Engineer". A title that
matched without folding keeps its family. Inserted qualifier words and
ranking terms are compared without folding; the term words around an
inserted "Software" or "Development" are folded, so "Software Engineers"
matches "Software Development Engineer" as "Software Engineer" does.
A title exclusion is a whole phrase found anywhere in the title, so
`exclusions.titles: [Manager]` also parks "Technical Account Manager". `jaf
doctor` reports each such overlap with a role family title or synonym once
as an `exclusions` warning; it does not fail.
Unknown ranking weights are configuration errors.
`freshness` falls to zero over 30 UTC days. See the
[scoring contract](CONTRACTS.md#m3-prescreen-and-rank). A cap of zero blocks
claims under that cap. An omitted `workers` object gets all worker defaults.

### Application language and CVs

Ask which language to use for free-text answers when targeting non-English
markets. Set `profile.primary_language` explicitly when possible. If omitted,
jaf uses the first listed profile language when it recognizes the code,
English name, or native name. With `writing.answer_language: posting`, that
profile language is the fallback when detection is unavailable or below the
screening confidence threshold. The claim reports a low-confidence detected
code as `language_guess` and uses the role-family CV suggestion.

Collect and approve language-specific CVs during the setup CV step. In the
preferences step, map each approved language to its variant name in
`preferences.yaml`.

```yaml
cv_language_variants:
  de: german
```

Define `variants.german.file` in `cv.yaml` to use the candidate's translated
PDF. For a generated variant, add translated section headings and entries in
`cv.yaml` with unique IDs, then select those IDs in `variants.german.include`.
Set a translated variant headline and keep any shared summary suitable for all
selected variants, or omit the shared summary. The implicit generated default
includes every entry. To keep two languages in separate PDFs, use named
variants that select their own entries, or set `variants.default.file` to your
approved general PDF.

Run `jaf cv build --variant german` for the language variant and review the
PDF. If the embedded fonts cannot render the translation, use a supplied PDF.
Setup checks that every mapped variant is usable.

### Screening by authorization, geography, role, and seniority

When a posting has a matching location segment, screening checks for work
authorization in at least one country from the matching segments. A scoped
segment can offer several countries. In `rank` mode, if none of the locations
match, screening still checks authorization across the posting's locations.
List every country you would work in, home and relocation targets, with
`authorized` and `requires_sponsorship`. With a populated authorization map,
an unlisted country is treated as `{ authorized: false, requires_sponsorship:
true }`. When you need sponsorship in every country of the posting location,
`screening.unknown_sponsorship` decides: `queue` (default) keeps the posting
with a `screening/unknown_sponsorship` flag, and `park` parks it under
`authorization`. An empty map, or a listed country with `authorized: false`
and `requires_sponsorship: false`, is flagged for review. This applies to
country-restricted remote postings too. Unrestricted remote postings skip
location-based authorization.

Work authorization and sponsorship requirements stated in the posting are
evaluated separately, in both modes. A clause such as "we are unable to offer
visa sponsorship" or "this role is not eligible for visa sponsorship" parks
under `sponsorship` unless you are authorized without
sponsorship in the clause's country or the posting location. A clause such as
"you must already have the right to work in the UK" or "you must hold a valid
work permit" parks under `authorization` unless
you are authorized there. An unlisted country counts as unauthorized; with an
empty map, or a clause that names no country and a posting location with
none, the clause is flagged for review instead.

`jaf doctor` and `jaf setup status` warn when `unknown_sponsorship` is `park`
and you are authorized in no listed country, or in none of the countries your
geographies name, because screening would then park every posting located
there.

Screening parks titles without a role-family match under `FIT/no_role_family`
unless `allow_unmatched_roles` is enabled. It uses the highest recognizable
seniority in the title to check the configured band. Explicit alternatives
such as "Senior / Staff", "Senior or Staff", or "Mid/Senior" pass if any
offered level is within the band. "(All levels)" passes the seniority gate
when attached to the role or level. An explicit hiring clause such as
"filling this opening at Principal level only" or "this specific opening is
for a Principal Engineer" must also meet the band.
"Intermediate", as in "Intermediate Backend Engineer", counts as `mid`,
like "Mid" and "Mid-Level".
Numbered levels such as "Engineer II" or "Engineer III" carry no seniority,
because the same number means different levels at different employers; add
them under `screening.seniority_terms` if your target employers use one
ladder. Run `jaf screen` and
`jaf rank` after changing gates or upgrading from an earlier release so
previously screened postings are reevaluated.

### Location preferences and remote work

Use uppercase ISO country codes, country names, city names, or the aliases below.
Jaf evaluates semicolon-separated location segments individually. A segment
labeled `Remote`, `Hybrid`, or `Onsite` keeps its own label. Unlabeled
segments inherit the posting's work mode, so in `UK (Remote); EMEA` a remote
posting reads EMEA as remote. They are local only when no work mode is known.
For example, `Berlin, Germany; Remote` checks Remote as a worldwide option and
Berlin as a local option only when the posting gives no work mode. When the
feed says, or the description shows, that the posting is remote, Berlin is a
remote location too and is checked against `remote_geographies`. Write
`Berlin, Germany (Hybrid); Remote` to keep Berlin local. Remote segments use `remote_geographies`. The default
`null` reuses `geographies`. Unrestricted
remote labels such as `Remote`, `Worldwide`, or `Anywhere` match only when
the effective remote list includes `anywhere`. For a scoped remote posting,
at least one posting country must occur in the effective list after expanding
names and aliases. For example, `remote_geographies: [ES, anywhere]` matches a
remote role listed in Madrid, Spain, and a worldwide role.

A scoped remote role hires people who live inside its scope. When
`availability.willing_to_relocate` is false, a scoped remote segment also
requires the candidate's home country (`profile.location.country`) to be one
of the segment's countries. A Lisbon resident with
`remote_geographies: [EU]` therefore matches `Remote - Europe`,
`Remote, EMEA`, and `Remote, Portugal; Remote, Spain`, but not
`Remote, Poland` or `Germany (Remote)`, even though Poland and Germany are on
the remote list. Authorization for such a segment is checked for the home
country only, since the candidate works from there. Unrestricted remote
segments and candidates willing to relocate keep the plain list check. Ranking
applies the same rule when `profile.yaml` is valid, and reads geography
without it otherwise. In `rank` mode a non-matching posting loses its
geography points but is not parked for it; screening falls back to
authorization for all the posting's countries.

Screening also parks a remote role whose title names its place, such as
`Software Engineer | Germany | Remote`, and descriptions that list where
eligible candidates live, such as "we are looking for candidates in the UK,
Ireland or Spain", "we would be interested in applications from Germany and
Sweden", "this role is open to residents of Canada", or "candidates must
reside in the EU". Countries, regions, and cities in the list are resolved
like locations. The `residency` gate fails when the home country is not in
the list. A candidate willing to relocate passes unless the clause says
"currently". Phrases that name no place, such as "applications from
everyone" or "customers in 40 countries", do not restrict residence. The
phrase must name candidates, applicants, applications, or residents, so
company copy such as "we are hiring engineers in Berlin" does not count.
Description lists such as "looking for candidates in" apply only to postings
that are not explicitly onsite or hybrid (or carry a `remote` location label)
and whose location does not already name the home country; a hybrid role in
`Lisbon, Portugal` is judged by its location.

Onsite and hybrid segments use `geographies`. An empty `geographies` list
imposes no onsite or hybrid geography requirement. A city preference such as
`Lisbon` can match the city itself for onsite and hybrid work and resolves to
Portugal for remote country matching. When neither the posting nor the segment
states a work mode, a city preference also matches a segment that names only
its own country, so `Lisbon` matches `Portugal; Spain`. A different city in
that country (`Porto, Portugal`) or another country never matches, and the
candidate still needs authorization for the country. A country or region preference matches
any of its resolved countries. Lists joined by `or` or `and` resolve all named
alternatives. Complete place names such as `Trinidad and Tobago` stay intact.

Some feeds, such as Greenhouse, never give a work mode. When the feed gives
none, screening and ranking infer one from explicit statements in the
description, for geography only:

- Remote: `#LI-Remote`, `100% remote`, `fully remote`, `remote-first`, a
  `remote-only` company or role, `this role is remote`,
  `this is a remote position`, and `work remotely from anywhere in`.
- Hybrid: `#LI-Hybrid`, or `hybrid role` in a sentence about the office or
  days per week.
- Onsite: `#LI-Onsite` and `on-site role`.

Required office days (`3 days per week in our office`) also infer hybrid,
unless the sentence makes the office optional or says `from home` or `remote`.
Required relocation (`relocation to Dublin required`, `must relocate`, but not
`no relocation required`) infers onsite.

A remote phrase is ignored in a sentence that also says `but`, `however`,
`except`, `although`, `unless`, `hybrid`, `on-site`, `in-office`, or `office`
(LinkedIn's `#LI-Remote` tag always counts). It is also ignored when the
sentence is about the candidate's experience or the company's customers:
`experience working in`, `familiarity with`, `is a plus`, `customers include`,
or `for remote-first teams`. A denial rules out remote: a negation such as
`not`, `no`, `never`, `cannot`, `unable`, or a `n't` contraction up to four
words before `remote` with no comma or colon between them, or a negated verb
shortly after a remote role, application, or candidate. `No matter`,
`whether or not`, and `no commute, fully remote` are not denials. Examples are
`not a remote position`, `we do not offer remote-only roles`,
`we don't offer fully remote roles`, `no fully remote applicants`, and
`fully remote applications will not be considered`. Conflicting markers
infer nothing. The inferred mode is never stored and never replaces a work
mode from the feed. The `work_mode` gate and ranking signal read only the
feed's work mode.

In `require` mode, at least one segment must meet its geography settings.
An effective remote list of `[]` rules out remote segments. In `rank` mode,
at least one matching segment earns the geography points.

#### Built-in region aliases

| Alias                                                 | Members                                                                                                                                                                       |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EU, European Union                                    | The 27 EU member countries.                                                                                                                                                   |
| EEA, European Economic Area                           | The EU plus Iceland, Liechtenstein and Norway. [Council of the EU](https://www.consilium.europa.eu/en/policies/eu-eea-relations/)                                             |
| Schengen, Schengen Area                               | The EU except Cyprus and Ireland, plus Iceland, Liechtenstein, Norway and Switzerland. [Council of the EU](https://www.consilium.europa.eu/policies/schengen-area/)           |
| Europe                                                | UN M49 geographic Europe, including GB, CH, NO, UA and its other ISO-coded members. [UN M49](https://unstats.un.org/unsd/methodology/m49/overview/)                           |
| DACH                                                  | DE, AT, CH                                                                                                                                                                    |
| Benelux                                               | BE, NL, LU                                                                                                                                                                    |
| Nordics                                               | DK, FI, IS, NO, SE                                                                                                                                                            |
| Baltics                                               | EE, LV, LT                                                                                                                                                                    |
| Iberia                                                | ES, PT                                                                                                                                                                        |
| UK & Ireland                                          | GB, IE                                                                                                                                                                        |
| North America                                         | US, CA                                                                                                                                                                        |
| LATAM, Latin America, Latin America and the Caribbean | UN M49 Latin America and the Caribbean, including its ISO-coded territories. [UN M49](https://unstats.un.org/unsd/methodology/m49/overview/)                                  |
| APAC, Asia Pacific                                    | UN M49 Eastern, South-eastern and Southern Asia plus Oceania, with Taiwan included and Iran assigned to EMEA. [UN M49](https://unstats.un.org/unsd/methodology/m49/overview/) |
| EMEA, Europe, Middle East and Africa                  | UN M49 Europe, Africa and Western Asia plus Iran. [UN M49](https://unstats.un.org/unsd/methodology/m49/overview/)                                                             |
| MENA, Middle East and North Africa                    | AE, BH, DJ, DZ, EG, IL, IQ, IR, JO, KW, LB, LY, MA, MT, OM, PS, QA, SA, SY, TN, YE                                                                                            |

MENA follows the World Bank regional group with Afghanistan and Pakistan
omitted. [World Bank](https://datahelpdesk.worldbank.org/knowledgebase/articles/906519-world-bank-country-and-lending-groups)

Posting labels such as `Remote - EMEA` and `DACH region` resolve to their
members. Set `geography_aliases` to add local names or replace the members of
a built-in alias and its alternate spellings. Alias names are matched
case-insensitively, with accents and common punctuation normalized. Use current,
uppercase ISO codes as values. A qualified alias such as `Bay Area, CA` uses
its alias membership and ignores the state or country qualifier.

```yaml
geographies: [Lisbon]
geography_aliases:
  Bay Area: [US]
  Lisbon: [PT]
  North America: [US, CA, MX]
remote_geographies: [Iberia, Bay Area, anywhere]
```

Country information from the feed takes precedence over city inference unless
a configured alias supplies the countries. A US state or DC abbreviation after
a city resolves to the US unless the table recognizes the city in the country
with that same code. `Atlanta, Georgia` and `Georgia, US` resolve to the US.
`Tbilisi, Georgia`, `Batumi, Georgia`, and bare `Georgia` resolve to GE.
`United States, Tbilisi, Georgia` includes both the US and GE. Canadian province
abbreviations, such as `Toronto, ON`, still resolve to Canada. For bare places,
the [city table](../src/geography/cities.ts) lists national capitals and large
metro areas, with selected local spellings. Alternate names
of one city, such as `Lisbon` and `Lisboa` or `Munich`, `München` and
`Muenchen`, count as the same place, so a city preference, bare or qualified
by its country as in `Lisbon, Portugal`, matches postings that use any of
them. An alternate name must fill a whole comma-separated part of the posting
location, so `Frankfurt am Main` does not match `Frankfurt (Oder), Germany`.
It includes a
shared name only when one city is clearly dominant, such as bare `Paris`
for France. Names shared by major cities, such as `Santiago` or `San José`,
need a country or a configured alias. Unrecognized places have no inferred
country.

### Multilingual screening

All fields in `screening` are optional.

| Field                               | Value                                                                                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `screening.non_english`             | `agent` (default) reviews non-English text after rule screening. `queue` flags the job for review by the worker. `park` blocks it.  |
| `screening.fit_review`              | `agent` (default) gives every posting that passes the rule gates an apply, borderline, or no fit verdict. `off` skips that review.  |
| `screening.unknown_sponsorship`     | `queue` (default) keeps postings in countries where you need sponsorship when the posting does not rule it out. `park` blocks them. |
| `screening.agent_batch_size`        | Integer from 1 to 25. Defaults to 10 jobs per agent call.                                                                           |
| `screening.agent_limit`             | Nonnegative integer or `null` for no limit. Defaults to 50 jobs sent to the agent per screen run.                                   |
| `screening.seniority_terms.<level>` | Extra whole title terms by seniority level. Defaults to `{}`.                                                                       |
| `screening.clearance_terms`         | Extra security-clearance names. Defaults to `[]`.                                                                                   |

List target titles and synonyms in the languages used in your target
markets. Set additional seniority terms for those markets, such as
`seniority_terms: { lead: [Leitung] }`. Screening merges configured
seniority terms and clearance names with the built-ins and matches whole
terms case-insensitively, including accented text. Built-in seniority terms
include `Júnior`, `Sênior`, and `Sénior`. Record any actual clearances in
`profile.yaml` as `security_clearances`.

Agent review uses `workers.agent`, `workers.model`, and `workers.effort` and
counts toward the configured agent's usage. Each batch sends excerpts from
the postings and the candidate facts needed to check eligibility (and, with
the [fit review](#fit-review), fit). For long
descriptions the eligibility-only review sends the first 6,000 characters
unbroken and adds up to 4,000 characters from later requirement and
qualification sections; the fit review sends up to 12,000 unbroken. Partial reviews and unverifiable
quotes are flagged. Flagged jobs can rank and queue, and the worker checks
the live posting. Run
`jaf screen --no-agent` to use local rules and any applicable cached reviews
without a new agent call. Jobs still requiring agent review stay out of the
queue; with the default `fit_review: agent` that is every rule-passing
posting without a cached review, English ones included. See the [screening contract](CONTRACTS.md#m3-prescreen-and-rank).

### Fit review

With `screening.fit_review: agent` (the default), every posting that passes
the rule gates, in English or not, waits in `new` until the agent reviews it
for fit. The agent judges like a recruiter deciding whether you should spend
an application on the job. It compares the posting with your role families
(titles and synonyms), seniority range, the CV `headline`, `about_me`,
`education`, experience claims (without their evidence notes), `profile.yaml`
`skills`, and your eligibility facts (languages, `work_authorization`,
clearances, residence, and `max_years_required`). It first picks the 1-3
decisive must-haves, ignoring generic ones such as Git, code reviews, testing
or communication, and returns one verdict:

- `apply`: the role family and level fit, and your facts credibly meet most
  decisive must-haves. The posting ranks normally.
- `borderline`: a credible application with a partly evidenced must-have, a
  level at the edge of your range, or mixed duties. The posting stays
  eligible with a `fit` flag, and ranks below every `apply` posting of the
  same role family (the `fit_flag` penalty is one more than the sum of the
  absolute values of your other ranking weights; 4 with the example
  weights).
- `no`: a different job family despite the title, a level clearly outside
  your range (such as Staff or Principal for a senior candidate), a decisive
  core technology, specialist discipline or domain your facts show no
  evidence of, or an eligibility condition you cannot meet. The posting parks
  under `fit` in `gate_summary`.

Each verdict carries a reason (`role`, `seniority`, `skills`, `domain`, or
`eligibility`) and up to three verbatim quotes of the decisive requirements.
A `no` parks only on a quote jaf finds in the posting; otherwise it is kept as
`borderline`. Nice-to-have, preferred, ideally and "or equivalent" items are
never decisive on their own. `max_years_required` already carries your
leniency (your years plus about two), so a minimum at or below it never
counts against a posting and one above it is a `years` finding. The agent may also report eligibility findings (language,
sponsorship or authorization, years, clearance, residency) for English
postings that state an explicit requirement the rules missed; they park or
flag like rule findings. A clearance the posting only prefers is a flag, and
so is an agent language or years fail whose quote calls the level an
advantage, beneficial, a plus or preferred. A `no` verdict parks only on a
quote of at least three words, or one equal to the posting title. A
confidently non-English posting under `non_english: agent` gets one combined
review that also covers relocation and application AI policy. Under `queue`
it keeps its language flag.

Fit reviews send postings of up to 12,000 characters whole; longer ones send
the first 12,000 plus up to 4,000 characters from later requirement sections,
and are flagged as partial.

Fill `skills` from the CV. Without it the review still runs on the other
facts, and `jaf doctor` and `jaf setup status` warn. Changing any of these
facts re-reviews postings on the next `jaf screen`.

Cost: one agent call per `agent_batch_size` postings (10 by default), at most
`agent_limit` postings per run (50 by default), and each review is cached per
posting snapshot and inputs, so later runs only review new or changed
postings. If the agent's output for a batch is unusable, jaf retries that
batch one posting at a time, so one posting cannot hold back the rest; two
single-posting failures in a row end the run, as does an agent that cannot
run at all. With `--no-agent` or an unavailable agent, postings without a
cached review stay out of the queue until reviewed. Set `fit_review: off` to
rank rule-passing postings directly, as before.

With the fit review on, the rule gates also recognize some requirement
wording seen in reviewed postings: CEFR levels next to a language ("German
(C1+)") and "fluent in German" when it addresses the candidate; "right to work
in <place> is required"; "8+ years in …" or "a minimum of 8 years in …"
without the word "experience" when it describes the candidate rather than the
team or company; and "Distinguished" titles as `principal`. "Ideally",
"preferably", "is an advantage", "beneficial" or "would be great" keeps that
wording from parking a posting.

In both fit-review modes, the experience limit applies to the candidate's
requirements, such as "10+ years required". A team description counts if
it explicitly says the experience is required for the role. Exemptions
apply within individual clauses, including clauses separated by punctuation,
spaced dashes, or parentheses.
A requirement in another clause still counts. Eligibility to obtain a
clearance is flagged for review.
Eligibility may depend on nationality or residency.
An explicit requirement to already hold or transfer an existing clearance
parks the posting if the profile has no matching clearance.

**After upgrading (including to fit review version 2), or after editing any fit fact**, expect the queue to
shrink before it refills. No posting has a cached fit review yet (or the
edit changed the cache key), so the next `jaf screen` moves every previously
screened rule-passing posting back to `new` with `screening/agent_pending`,
and reviews at most `agent_limit` of them per run. Run `jaf screen` (not
`--no-agent`) repeatedly, or temporarily raise `screening.agent_limit`, until
`agent_remaining` is 0. Editing `cv.yaml` changes the key only through its
`headline`; if `cv.yaml` cannot be parsed, `jaf screen` warns and reviews run
without the headline.

## Canonical CV (`cv.yaml` in the template)

| Field                             | Value                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `headline`                        | Optional default headline.                                                               |
| `summary`                         | Optional summary.                                                                        |
| `sections[].heading`              | Section heading. Include at least one section for generated CVs.                         |
| `sections[].entries[].id`         | Unique entry ID. Include at least one entry per section.                                 |
| `sections[].entries[].title`      | Entry title.                                                                             |
| `sections[].entries[].detail`     | Optional detail.                                                                         |
| `sections[].entries[].dates`      | Optional date or date range as text.                                                     |
| `sections[].entries[].highlights` | List of achievements or details. Defaults to `[]`.                                       |
| `variants.<name>.headline`        | Optional override of the default headline. Defaults to the CV's headline when available. |
| `variants.<name>.include`         | At least one existing entry ID, each used at most once.                                  |
| `variants.<name>.file`            | PDF path, absolute or relative to `JAF_HOME`. Use this by itself for a supplied PDF.     |

Entry IDs and variant names use lowercase letters and digits separated by
single hyphens and are at most 48 characters. The `variants` map defaults to
`{}`. Generated variants keep the source order of sections and entries. With
sections, the implicit `default` includes the full CV. To use your own
default PDF unchanged, set `variants.default.file`. A supplied default
replaces the generated default, and named generated variants can still
select entries from sections. For a file-only CV, omit `sections` or set it
to `[]`. Point each role family's `cv_variant` at the variant you want to
use. Enabling `allow_unmatched_roles` also requires a usable `default`.

```yaml
variants:
  default:
    file: resumes/fictional-default.pdf
  engineering:
    file: resumes/fictional-engineering.pdf
```

Run `jaf cv build` for all variants or `jaf cv build --variant engineering` for
one. Supplied PDFs must be regular files with a `%PDF-` header and a maximum
size of 5 MiB. Build returns the path and SHA-256 for each PDF and removes
superseded generated PDFs that no recorded attempt used. Run `jaf cv list`
to see usable supplied PDFs and current generated builds.

## Job board configuration

Board packs and `jaf boards add` accept `ashby`, `greenhouse`, `lever`,
`personio`, `recruitee`, `teamtailor`, and `workable`. Use a DNS label
for the `slug` of a Personio, Recruitee, or Teamtailor board. Lever's
optional `region` is `global` (the default) or `eu`. For Personio,
`region` selects the hosted domain suffix, `de` (the default) or `com`.
`jaf boards add <url> --company <name>` derives these fields from a
hosted Teamtailor or Personio URL.

### Shipped registry (`data/registry/boards.json`)

The registry ships with the CLI and is not part of the workspace. It is read
only by `jaf boards import registry`, which registers its boards in the
workspace database; after that, the boards behave like any other registered
board. The [registry README](../data/registry/README.md) documents the fields,
source, license, and rebuild steps, and
[`src/registry/shipped.ts`](../src/registry/shipped.ts) holds its schema.
The `--countries` and `--remote` import filters use each board's
`countries` and `remote` fields, which describe its postings at build time.

## Installing the CLI from source

From a local checkout, run `npm install -g /path/to/checkout`. The
`prepare` script builds the CLI and installs missing build dependencies for
a fresh linked checkout. Keep that checkout available after installation.

For a Git URL, use `npm install -g --install-links git+file:///path/to/checkout`.
With npm 11.16, `--install-links` avoids a broken link to npm's temporary Git
checkout. Both installs include the skill, templates, migrations, example
board data, and the DejaVu fonts and license from the runtime dependency.

## Release CI privacy scan

In the GitHub repository, open **Settings → Secrets and variables → Actions**
and add a repository secret named `JAF_PRIVACY_DENYLIST`. Set its value to
one case-insensitive extended regular expression per line. The workflow
checks tracked files and reachable commit history without printing matches or
patterns. An unavailable or blank secret emits a warning. Gitleaks runs with
or without the secret.
