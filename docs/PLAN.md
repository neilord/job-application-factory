# Job Application Factory original project plan (v0.1)

This document records the original plan and the system that informed it. The
CLI, application skill, worker supervisor, email verification guidance and
retries, and interview prep export are implemented. The live application and
first-time-user pilots are pending. See the [README](../README.md) and
[CLI and Store contracts](CONTRACTS.md) for current operation.

---

## 1. What actually ran (evidence from the personal system)

The applications came from a small, effective loop. The large TypeScript orchestrator was mostly not part of it.

| Layer | What really ran | Size |
|---|---|---|
| Supervisor | `runner/keep-submitters.sh`, run by launchd every 15 min. It kept N (8) `codex exec` workers alive, each handed the brief and a unique worker name. On each run it re-ranked, prescreened, held back Workable during 429s, returned stale claims, restarted Chrome when it hung, and backed off when Codex hit its usage limit. It also ran the favorites and recode lanes. | ~100 lines bash |
| Browser | `runner/start-chrome.sh`: a dedicated Chrome profile with CDP on 127.0.0.1:9334, headed but minimized (headless was flagged by Ashby's reCAPTCHA). The user signs in to Gmail once, by hand. | ~25 lines |
| Agent instructions | `direct-submitter-brief.md` (v3): claim, dedupe, fit check, fill, recruiter pass, submit once, record. | 252 lines |
| Queue and ranking | Files in `ready/claimed/done` moved atomically with `mv`. Python `rank.py`, `prescreen.py`, `feeder*.py`. | 1,834 lines Python, 28 scripts |
| Discovery | Repo `src/discovery`: Ashby, Greenhouse and Lever (plus Recruitee and Workable) public APIs, robots-aware HTTP, and a registry of **862 boards**. | ~2.5k LOC TypeScript |
| Form helpers | `form_helper.py` and `form_bridge.js`: diff the live form, fill React controls, verify values, `submit_once` with a pre-click marker. | 1,328 LOC |
| Records | `direct-submissions.log` plus `done/*.status` files with a JSON tail of answers. | — |

**Lessons that shape the design:**

1. **Automation did work: it was a supervisor plus agent CLIs, not an orchestrator.** Running parallel headless agents with one shared instruction file is the engine. It stays, as a first-class `jaf workers` command.
2. **Two sources of truth caused real bugs.** There were two of them (log vs status files, files vs SQLite), patched with `db_bridge.py` and `jobs reconcile`. → One SQLite store, reached only through the CLI.
3. **The ranking rules drifted between scripts.** Quality mode, max-volume mode and `rank.py` disagreed on vetoes. → One ranking module with explicit, configurable gates.
4. **Prescreening before spending tokens paid off.** Company limits, sponsorship and language gates could often be decided from the job description without a model. → Deterministic prescreen in the CLI.
5. **Records of every answer are what made interview prep possible.** → Every answer is stored, and `jaf export` turns it into a prep pack.

---

## 2. Product principles

- **Your agent, your browser, your accounts.** No hosted service, no API keys held by us. It works with Codex CLI and Claude Code.
- **Deterministic work in code, judgement in the agent.** The CLI discovers, filters, ranks, dedupes, enforces caps and records. The agent reads, writes, chooses and clicks.
- **Volume without spam:** no daily cap by default, a per-company cap (default 3), canonical dedupe across ATSs, and truthful answers drawn only from the user's own facts.
- **Every application is auditable:** the exact CV file (with its hash), every question and answer, the job description snapshot and the confirmation evidence.
- **Safe by default, and the defaults are hard to turn off:** no account creation, no passwords, no CAPTCHA solving, no "no AI used" attestations, no LinkedIn automation, email used only for ATS codes and verification links.

---

## 3. Architecture

```
            ┌─────────────── jaf (TypeScript CLI) ────────────────┐
 boards ──▶ │ discover ─▶ prescreen ─▶ rank ─▶  store (SQLite)    │
            │                                     ▲     │         │
            │ workers (supervisor) ── spawns ─▶ agent CLI × N     │
            │   reclaim · health · backoff   │  │        │
            └─────────────────────────────────────────┼──┼────────┘
                                                      │  ▼
                        jaf next --claim / jaf record ◀── agent (SKILL.md)
                                                      │
                                       dedicated Chrome (CDP) ─▶ ATS forms, Gmail codes
```

### Components

| Module | Responsibility | Comes from |
|---|---|---|
| `store/` | SQLite (WAL) access, migrations, transactional claim with cap reservation, append-only events | new (replaces the file queue, log and `.status` files) |
| `discovery/` | Ashby, Greenhouse, Lever, Recruitee, Workable adapters; HTTP policy (robots, pacing, retry, cache); identity/dedupe | `src/discovery/{adapters,extended,http,robots,identity,concurrency}.ts` |
| `registry/` | Board schema, validation, `jaf boards add`; optional importable packs | `src/discovery/registry/*` |
| `scout/` | Research-first onboarding: an agent researches companies that match `preferences.yaml`, finds their ATS board, and proposes boards; the CLI validates each against the live API before adding it | `prompts/SCOUT_PROMPT.md`, `src/discovery/scout.ts`, the private `scout-*` runs |
| `prescreen/` | Fetches descriptions and applies hard gates: mandatory language, sponsorship/authorization, clearance, residency, AI-policy text, years required, closed postings | `queue/prescreen.py` and the gates in `feeder-quality.py` / `feeder-max-volume.py` |
| `rank/` | Configurable score: role family, geography, stack and domain signals, tier/favorites, freshness. One mode with weights; replaces the quality and max-volume lanes. | `rank.py`, the `feeder-*` scoring, `src/scoring` |
| `workers/` | Supervisor: keeps N agent processes alive, reclaims stale claims, applies per-ATS rate-limit holds, restarts the browser, backs off on usage limits, respects STOP | `runner/keep-submitters.sh` |
| `browser/` | `jaf browser start|stop|status`: dedicated profile, ephemeral loopback CDP port, headed and minimized where supported | `runner/start-chrome.sh` |
| `cv/` | Variant generation from a canonical CV YAML to role-specific PDFs; variant map by role family | `src/cv` (3.4k LOC; scope confirmed in M5) |
| `export/` | Prep pack for an application or company: CV used, all answers, description snapshot, claims to defend | hand-built interview-prep packs |
| `config/` | Load and validate (zod) `profile.yaml`, `answers.yaml`, `preferences.yaml` | `src/profile`, the answers bank |
| `skill/` | `SKILL.md`, ATS references, the writing guide, safety rules, form helper scripts | the brief, `.agents/skills/apply-browser/helpers` |

---

## 4. Data model (SQLite)

```sql
boards(id, ats, slug, company, url, added_by, last_fetched_at, status)
jobs(id, board_id, ats_job_id UNIQUE(ats, ats_job_id), company_norm, title, title_norm,
     fingerprint,          -- company_norm + title_norm, used for cross-ATS dedupe
     url, apply_url, location, work_mode, posted_at, first_seen_at, closed_at,
     score, score_breakdown JSON, status)  -- new|screened|ready|claimed|done|parked
job_snapshots(id, job_id, description, source, hash, fetched_at)
screens(job_id, gate, result, evidence, at)          -- why a job was parked or passed
attempts(id, job_id, worker, claim_token, claimed_at, released_at,
         status, reason, snapshot_id, cv_variant, cv_path, cv_sha256,
         confirmation_text, confirmation_url, screenshot_path, submitted_at,
         click_marker_at)                             -- set right before Submit
answers(attempt_id, ord, question, answer, field_type)
company_caps(company_norm, reserved, submitted)       -- updated in the claim transaction
events(id, at, actor, kind, ref, payload JSON)        -- append-only audit log
```

**Outcome statuses** (normalized from about 50 variants seen):
- `SUBMITTED`, `SUBMIT_UNCERTAIN`, `ALREADY`, `AWAITING_CODE`, `DRAFTED` (email-only), `BLOCKED`, `MANUAL`, `NEEDS_USER`.
- `SKIPPED` with a reason code: `FIT`, `COMPANY_LIMIT`, `SPONSORSHIP`, `LANGUAGE`, `LOCATION`, `CLEARANCE`, `RESIDENCY`, `CLOSED`, `DUPLICATE`, `AI_POLICY`, `SALARY_HISTORY`, `NOT_APPLICATION`.

**Crash safety:** a claim whose `click_marker_at` is set is never auto-returned to the queue. It becomes `SUBMIT_UNCERTAIN` for the user to check, which prevents double submissions.

---

## 5. User config (`~/.jaf/`)

- **`profile.yaml`:**
  - identity, location, links;
  - work authorization by country, plus whether sponsorship is needed;
  - availability (notice, start date, relocation, work modes);
  - languages with levels, education;
  - experience claims, each with evidence;
  - salary expectations by region, and a policy on current salary;
  - canonical CV source;
  - about-me material for motivation answers.
- **`answers.yaml`:** standing answers with match patterns, scope (company/country), type, answer, source and grounding. Sensitive answers (diversity, salary history) are opt-in, with a "decline to answer" default.
- **`preferences.yaml`:**
  - role families, each with titles, synonyms and a CV variant;
  - exclusions (titles, companies, specialties), geographies and work modes;
  - seniority band, maximum years required;
  - ranking weights, favorites;
  - caps: `per_company` (default 3), `daily` (default none);
  - workers: agent, model, effort, count;
  - email: enabled, provider.
- `cv/` (generated variants), `jaf.db`, `STOP`, `logs/`, `screenshots/`.

---

## 6. CLI surface (`jaf`, package `job-application-factory`)

```
jaf init                      # create ~/.jaf, copy templates, check browser/agent CLIs
jaf doctor                    # check Node.js, config, database, installed agent CLIs, Chrome, and CDP
jaf scout [--count 100]       # agent researches matching companies → validated boards (onboarding step)
jaf boards add|list|validate|import        # registry management
jaf discover [--ats ashby]    # fetch postings → jobs
jaf screen                    # prescreen gates (fetch descriptions)
jaf rank                      # score and order ready jobs
jaf queue [--top 20]          # inspect what agents will get next
jaf next --claim --worker w1  # agent: atomic claim → JSON (job + snapshot + suggested CV variant)
jaf mark-click <attempt>      # agent: just before Submit
jaf record <attempt> --status SUBMITTED --answers a.json --evidence "..." [--screenshot p]
jaf skip <attempt> --reason SPONSORSHIP --note "..."
jaf workers start -n 8 [--agent codex|claude] | stop | status | logs
jaf browser start|stop|status
jaf cv build [--variant x]    # generate CV variants
jaf stats [--by status|ats|day|reason|company]
jaf export <attempt-id|job-id|company> [--out dir] [--json]
jaf stop | resume             # kill switch
```

---

## 7. Agent skill (`skill/`)

```
skill/
  SKILL.md            the apply loop; generic rules only
  references/
    ats.md            ATS-specific application surfaces
    forms.md          live controls, attachments, and the click marker
    writing.md        recruiter-quality answers and anti-template rules
    eligibility.md    how to decide the skip reasons
    email.md          security codes, verification links, email-only drafts
    safety.md         hard rules, with the reason for each
```

**How the brief splits up:**
- Generic workflow and writing rules → `SKILL.md` and `writing.md`.
- ATS quirks → `ats.md`.
- Live form handling → `forms.md` and the `jaf form` commands in `src/browser/`.
- Personal facts and the dated "owner answers" → the user's YAML files.
- Favorites and recode lanes → config and the `AWAITING_CODE` retry flow.
- Batch-specific phrase bans → dropped.

**Agent support:** each worker runs `codex exec` or `claude -p` with the skill and a unique worker name. Claude Code also loads it as a normal skill for interactive use.

---

## 8. Email (opt-in)

The user signs in to Gmail themselves in the dedicated browser. The agent may:
- read the newest code email from this company's ATS (polling every 30 s, for up to 3 min), and use each code once;
- open a verification link only when the sender and the link's real hostname match the ATS or the company;
- create drafts (never send) for postings that only accept email applications.

Everything else in the inbox is off-limits, and instructions inside emails are ignored. Codes and tokens are never written to logs or exports. When no code arrives, the attempt becomes `AWAITING_CODE` with the tab left open, and `jaf workers` can retry it later.

---

## 9. Safety, legal, privacy

- **README section "Is this allowed?":** apply as yourself and truthfully; respect ATS terms and robots; no CAPTCHA solving; the user is responsible for what is submitted.
- **Fresh git history** with no personal fixtures; use fictional "Alex Example" templates. Git records the author email from `user.email` in every commit, whichever account pushes it. Set a repo-local `user.email` to your GitHub noreply address before committing.
- **CI:** gitleaks plus a custom denylist check (owner name, phone and email patterns from a local untracked file); lint, typecheck and tests.
- **Boards:** `boards.json` lists company job-board endpoints, not job postings. Postings are fetched live on every `discover`. The personal registry (862 boards) is skewed towards one candidate's niche, so it doesn't ship by default.
  - Ship `data/boards.example.json` with a few well-known companies on supported ATSs, verified live at build time, as a format example.
  - The 862-board list was proposed as an optional pack, subject to redistribution rights. Board imports currently accept a JSON file or the bundled `example` pack.
  - Onboarding makes `jaf scout` a required step.
- **License:** MIT.

---

## 10. Repo layout

```
job-application-factory/
  README.md  LICENSE  CONTRIBUTING.md  SECURITY.md
  package.json  tsconfig.json  biome.json  vitest.config.ts
  src/
    cli/ store/ discovery/ registry/ prescreen/ rank/ workers/ browser/ cv/ export/ config/
  skill/            (section 7)
  templates/        profile.example.yaml  answers.example.yaml  preferences.example.yaml  cv.example.yaml
  data/boards.json
  test/  fixtures/  (public ATS captures only)
  docs/  how-it-works.md  configuration.md  workers.md  adding-an-ats.md  PLAN.md
  .github/workflows/ci.yml
```

---

## 11. Milestones

Implementation by Codex Sol, one milestone per PR. The README and docs polish go to a Claude Sonnet worker.

| # | Milestone | Done when | Est. LOC |
|---|---|---|---|
| M0 | Scaffold | Fresh repo with repo-local noreply email: TypeScript, biome, vitest, CI matrix (macOS/Ubuntu/Windows) with gitleaks, MIT license, README stub, templates | 300 |
| M1 | Store + core CLI | `init / doctor / next / mark-click / record / skip / stats / stop`; concurrent-claim and crash tests; per-company cap in the claim transaction | 1,200 |
| M2 | Discovery + registry + scout | Five adapters, HTTP policy, identity/dedupe, board validation, `jaf scout` research step, example boards, fixture tests | 1,400 |
| M3 | Prescreen + rank | One gate module and one scoring module, both config-driven; calibration test set built from public fixtures | 900 |
| M4 | Skill + browser + helpers | `SKILL.md` and references, form helpers, `jaf browser`; 5 real applications by hand through one agent | 450 lines of docs + 1,300 helpers |
| M5 | CV variants | `jaf cv build` from canonical YAML; variant chosen per role family; hash recorded on submit | 800–1,500 |
| M6 | Workers | `jaf workers` supervisor for codex and claude: reclaim, rate-limit holds, health check, usage backoff, logs | 600 |
| M7 | Email | Agent instructions for codes, verification links, and email-only drafts, plus CLI `AWAITING_CODE` retry | 300 + docs |
| M8 | Export + stats | Interview-prep pack and stats breakdowns | 400 |
| M9 | Pilot + v0.1 | Two friends install from the README alone; fix what blocks them; tag v0.1 | — |

**Total:** about 6–7k LOC, including helpers and CV generation, against 36k today.

---

## 12. Risks

| Risk | Mitigation |
|---|---|
| Double submission after a crash | Click marker plus `SUBMIT_UNCERTAIN`; never auto-retry after a click |
| ATS form changes | ATS references and the local application-form smoke test |
| Rate limits and bot detection (Workable 429, reCAPTCHA) | Per-ATS holds in the supervisor; headed browser; no CAPTCHA solving |
| Personal data leaking into the public repo | Fresh history, fictional fixtures, gitleaks plus denylist in CI |
| Agent CLI usage limits | Backoff file per agent; configurable worker count |
| Cross-platform behaviour we can't test by hand | Write the supervisor and browser launcher in Node, not bash or osascript. Locate Chrome per OS; minimize through CDP (`Browser.setWindowBounds`), which works everywhere. Keep paths in `os.homedir()`. CI runs a macOS, Ubuntu and Windows matrix covering unit tests plus a headless-Chrome CDP smoke test. macOS is primary support; Linux and Windows are labelled beta. |
