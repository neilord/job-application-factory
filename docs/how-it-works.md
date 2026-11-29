# How it works

An operator agent sets up the workspace with the user and runs the pipeline
below, following the [setup skill](../skill/setup/SKILL.md) and
`jaf setup status`. The [operating manual](operating.md) lists the same steps
as commands. Workers handle the claim-to-record part of the loop.

```mermaid
flowchart TD
    P[Profile, standing answers, preferences] --> R[Scout employers]
    R --> B[Verified public ATS boards]
    B --> D[Discover live postings and save descriptions]
    D --> S[Screen against eligibility and preferences]
    P --> S
    S -->|Pass or review flag| Q[Rank and preview eligible jobs]
    S -->|Gate fails| K[Park with evidence]
    Q --> C[Claim one job and pin its description]
    C --> A[Agent checks posting and prepares answers and CV]
    P --> A
    A -->|Authorized to submit| M[Persist click marker and submit once]
    A -->|Skip, blocker, or draft| O[Record outcome in SQLite]
    M --> O
    O --> E[Stats and interview prep export]
    O -->|Worker requests another job| C
    O -->|Eligible code retry after delay| Q
```

1. **Discovery.** Scout uses your search preferences and verified provider
   metadata to build a board registry. Discovery reads public feeds under
   the HTTP policy and saves changes to posting descriptions. A successful,
   complete feed refresh can mark missing jobs closed.
2. **Screen and rank.** Explicit eligibility and preference conflicts park
   jobs with evidence. Some ambiguities leave a review flag for an agent
   or candidate. By default an agent then reviews each remaining posting
   and gives it one fit verdict (apply, borderline, or no), parking clear
   mismatches and ranking borderline ones below every apply. Ranking uses the configured signals and stores the score
   and its components. `jaf queue` previews jobs in claim order.
3. **Claim and prepare.** The store checks caps, duplicate identities, STOP,
   and ATS holds when reserving a claim. The attempt pins the description it
   received even if discovery refreshes the posting later. The agent uses the
   dedicated Chrome profile to review the live application, read grounded
   answers, and select a candidate-approved CV: a variant generated from
   `cv.yaml` or the candidate's own PDF. The form attachment helper stages
   and hashes the file assigned to Chrome.
4. **Submit and record.** A successful click marker precedes the submit click.
   The agent checks for evidence and records the outcome and ordered answers.
   A stale attempt with a marker becomes `SUBMIT_UNCERTAIN` for manual review.
   An eligible unmarked attempt may be requeued.
5. **Review and continue.** `jaf stats` summarizes outcomes. `jaf export`
   builds interview prep from the attempt and its pinned description, checks
   CV bytes against the recorded SHA-256, and highlights answer differences
   across the company. To add new jobs or revisit parked jobs, run discovery,
   screening, and ranking again. Read the [CLI and Store contracts](CONTRACTS.md)
   for the state transitions and output formats.
