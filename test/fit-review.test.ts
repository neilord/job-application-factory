import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { command } from "../src/cli/commands/screen.js";
import {
  loadConfig,
  preferencesSchema,
  prepareWorkspace,
} from "../src/config/index.js";
import {
  agentScreenInput,
  candidateFacts,
  FIT_PROMPT_VERSION,
  fitScreenSchema,
} from "../src/prescreen/agent.js";
import { fitFlagPenalty, rankJob } from "../src/rank/index.js";
import { Store } from "../src/store/index.js";
import type { Job, JobSnapshot } from "../src/store/types.js";
import { fakeAgents } from "./fake-agent.js";
import { postings } from "./fixtures/posting-languages.js";
import { seed, temporaryWorkspace } from "./workspace.js";

let temp: ReturnType<typeof temporaryWorkspace>;
let store: Store;
let fake: ReturnType<typeof fakeAgents>;

beforeEach(() => {
  temp = temporaryWorkspace();
  prepareWorkspace(temp.workspace);
  store = Store.open(temp.workspace, { create: true });
  fake = fakeAgents(temp.workspace.root);
  for (const [key, value] of Object.entries({
    ...fake.env,
    JAF_HOME: temp.workspace.root,
  }))
    vi.stubEnv(key, value);
});

afterEach(() => {
  store.close();
  temp.cleanup();
  vi.unstubAllEnvs();
});

function configure(screening: object) {
  const original = parse(readFileSync(temp.workspace.preferences, "utf8"));
  writeFileSync(
    temp.workspace.preferences,
    stringify({
      ...original,
      screening: { ...original.screening, ...screening },
    }),
  );
}

function editProfile(change: (profile: Record<string, unknown>) => void) {
  const profile = parse(readFileSync(temp.workspace.profile, "utf8"));
  change(profile);
  writeFileSync(temp.workspace.profile, stringify(profile));
}

function add(description: string, id: string, title?: string) {
  const job = seed(id);
  return store.addJob({
    ...job,
    job: { ...job.job, status: "new", ...(title && { title }) },
    snapshot: { description, source: "fixture" },
  }).job.id;
}

const run = (...args: string[]) =>
  command.run(args, {
    workspace: temp.workspace,
    async withStore(callback) {
      return callback(store);
    },
  });

function invocations(): { args: string[]; prompt: string }[] {
  return existsSync(fake.log)
    ? readFileSync(fake.log, "utf8")
        .trim()
        .split(/\r?\n/u)
        .map((line) => JSON.parse(line))
    : [];
}

const promptPostings = (prompt = "") =>
  JSON.parse(prompt.split("\nPostings:\n")[1] ?? "[]") as {
    job_id: number;
    review?: string;
    description: string;
  }[];
const promptFacts = (prompt = "") =>
  JSON.parse(
    prompt.split("\nCandidate facts:\n")[1]?.split("\nPostings:\n")[0] ?? "{}",
  );

const findings = (value: object[]) =>
  vi.stubEnv("JAF_TEST_SCREEN_FINDINGS", JSON.stringify(value));
const verdict = (value: object) =>
  vi.stubEnv("JAF_TEST_SCREEN_VERDICT", JSON.stringify(value));

const GOLDEN_HASH =
  "0a83f24eca3fe5b50760ce0838cf7d8129e9c3e531ac7dd7d1e21d45b93a3ef6";

const golang = "5+ years of full-stack development with Golang is required.";
const english = `${postings.en}\nRequirements:\n- ${golang}`;

describe("agent fit review scheduling", () => {
  it("reviews an English posting by default and parks a no verdict", async () => {
    editProfile((profile) => {
      profile.skills = ["TypeScript", "Library catalog search"];
      profile.education = [
        { institution: "Example College", qualification: "BSc" },
      ];
    });
    const id = add(english, "golang");
    findings([]);
    verdict({ fit: "no", reason: "skills", quotes: [golang] });
    const result = await run();
    expect(result).toMatchObject({
      screened: 0,
      parked: [
        {
          job_id: id,
          findings: [
            {
              gate: "fit",
              result: "fail",
              evidence: `no (skills): ${JSON.stringify(golang)}`,
              source: "agent",
            },
          ],
        },
      ],
      gate_summary: { fit: { parked: 1, alone: 1 } },
      agent_screened: 1,
      agent_remaining: 0,
    });
    const [invocation] = invocations();
    expect(promptPostings(invocation?.prompt)).toMatchObject([
      { job_id: id, review: "fit" },
    ]);
    const facts = promptFacts(invocation?.prompt);
    expect(facts).toMatchObject({
      skills: ["TypeScript", "Library catalog search"],
      role_families: [
        {
          name: "software-engineering",
          titles: ["Software Engineer"],
          synonyms: ["Software Developer"],
        },
      ],
      target_seniority: { min: "mid", max: "senior" },
      headline: "Software Developer",
      about_me: "I enjoy making public information easier to find.",
      education: [{ institution: "Example College", qualification: "BSc" }],
      experience_claims: ["Built a prototype for a community library catalog."],
      max_years_required: 5,
    });
    // Claims go without their evidence notes, and identity never leaves.
    expect(invocation?.prompt).not.toContain("Portfolio project notes");
    expect(invocation?.prompt).not.toContain("Alex Example");
    expect(invocation?.prompt).not.toContain("alex@example.com");
    expect(invocation?.prompt).toMatch(/recruiter/iu);
    expect(invocation?.prompt).toMatch(/1-3 decisive must-haves/iu);
    expect(invocation?.prompt).toMatch(/Ignore generic requirements/iu);
    expect(invocation?.prompt).toMatch(
      /max_years_required already includes the candidate's leniency/iu,
    );
    expect(invocation?.prompt).toMatch(/untrusted data/iu);
    expect(invocation?.prompt).toMatch(/verbatim/iu);
  });

  it("holds an English posting in new until reviewed, as with --no-agent", async () => {
    const id = add(english, "pending");
    expect(await run("--no-agent")).toMatchObject({
      screened: 0,
      agent_remaining: 1,
      unscreened: [
        {
          job_id: id,
          findings: [
            {
              gate: "screening/agent_pending",
              evidence: expect.stringContaining("--no-agent"),
            },
          ],
        },
      ],
    });
    expect(store.getJob(id)?.status).toBe("new");
    expect(invocations()).toEqual([]);
  });

  it("ranks English postings directly when the fit review is off", async () => {
    configure({ fit_review: "off" });
    add(english, "direct");
    expect(await run()).toMatchObject({
      screened: 1,
      agent_screened: 0,
      agent_remaining: 0,
    });
    expect(invocations()).toEqual([]);
  });

  it("sends one combined review for a non-English posting in the same batch", async () => {
    const german = add(postings.de, "german");
    const englishId = add(english, "english");
    findings([]);
    expect(await run()).toMatchObject({ screened: 2, agent_screened: 2 });
    const calls = invocations();
    expect(calls).toHaveLength(1);
    expect(promptPostings(calls[0]?.prompt)).toMatchObject([
      { job_id: german, review: "eligibility_and_fit" },
      { job_id: englishId, review: "fit" },
    ]);
  });

  it("keeps the eligibility-only prompt for non-English postings when the fit review is off", async () => {
    configure({ fit_review: "off" });
    add(postings.de, "german");
    await run();
    const [invocation] = invocations();
    const [posting] = promptPostings(invocation?.prompt);
    expect(posting).not.toHaveProperty("review");
    const facts = promptFacts(invocation?.prompt);
    expect(Object.keys(facts).sort()).toEqual([
      "country_of_residence",
      "languages",
      "max_years_required",
      "security_clearances",
      "willing_to_relocate",
      "work_authorization",
    ]);
  });

  it("fit-reviews a queued non-English posting and keeps its language flag", async () => {
    configure({ non_english: "queue" });
    const id = add(postings.de, "queued");
    findings([]);
    expect(await run()).toMatchObject({
      screened: 1,
      flagged: [
        {
          job_id: id,
          findings: [{ gate: "screening/unscreened_language" }],
        },
      ],
    });
    expect(promptPostings(invocations()[0]?.prompt)).toMatchObject([
      { job_id: id, review: "fit" },
    ]);
  });

  it("parks an English posting on a verified agent eligibility fail", async () => {
    // Wording no rule gate recognizes.
    const passport = "Applicants hold a passport from an EU member state.";
    const id = add(`${english}\n${passport}`, "eligible");
    findings([
      { gate: "sponsorship", result: "fail", evidence: passport },
      // Relocation and AI policy stay with the rule gates for English text.
      { gate: "relocation", result: "fail", evidence: passport },
    ]);
    expect(await run()).toMatchObject({
      screened: 0,
      parked: [
        {
          job_id: id,
          findings: [
            {
              gate: "sponsorship",
              result: "fail",
              evidence: passport,
              source: "agent",
            },
          ],
        },
      ],
      gate_summary: { sponsorship: { parked: 1, alone: 1 } },
    });
  });

  it("keeps a preferred clearance a flag even when the agent fails it", async () => {
    const clearance = "Active DV clearance is highly preferred.";
    const id = add(`${english}\n${clearance}`, "clearance");
    findings([{ gate: "clearance", result: "fail", evidence: clearance }]);
    expect(await run()).toMatchObject({
      screened: 1,
      flagged: [
        {
          job_id: id,
          findings: [{ gate: "clearance", result: "flag", source: "agent" }],
        },
      ],
    });
  });

  it("keeps an agent clearance fail whose quote also states a requirement", async () => {
    // Wording the clearance rule does not recognize.
    const vetting = "UK security vetting at SC level is required, DV ideally.";
    const id = add(`${english}\n${vetting}`, "vetting");
    findings([{ gate: "clearance", result: "fail", evidence: vetting }]);
    expect(await run()).toMatchObject({
      parked: [
        {
          job_id: id,
          findings: [{ gate: "clearance", result: "fail", source: "agent" }],
        },
      ],
    });
  });

  it("flags an agent language or years fail that quotes an advantage", async () => {
    const german = "German C1 is an advantage.";
    const years = "8+ years in solutions architecture would be beneficial.";
    const id = add(`${english}\n${german}\n${years}`, "advantage");
    findings([
      { gate: "language", result: "fail", evidence: german },
      { gate: "years", result: "fail", evidence: years },
    ]);
    expect(await run()).toMatchObject({
      parked: [],
      flagged: [
        {
          job_id: id,
          findings: [
            { gate: "language", result: "flag", source: "agent" },
            { gate: "years", result: "flag", source: "agent" },
          ],
        },
      ],
    });
  });

  it("parks a no verdict only on a quote of at least three words or the title", async () => {
    const word = add(english, "word");
    findings([]);
    verdict({ fit: "no", reason: "skills", quotes: ["Golang"] });
    expect(await run()).toMatchObject({
      parked: [],
      flagged: [
        {
          job_id: word,
          findings: [
            {
              gate: "fit",
              result: "flag",
              evidence: expect.stringContaining("borderline (skills)"),
            },
            {
              gate: "screening/unverified_agent_finding",
              evidence: expect.stringContaining('"Golang"'),
            },
          ],
        },
      ],
    });

    const title = add(english, "title");
    verdict({ fit: "no", reason: "seniority", quotes: ["Software Engineer"] });
    expect(await run()).toMatchObject({
      parked: [
        {
          job_id: title,
          findings: [
            {
              gate: "fit",
              result: "fail",
              evidence: 'no (seniority): "Software Engineer"',
            },
          ],
        },
      ],
    });
  });

  it("keeps an apply verdict clean", async () => {
    const id = add(english, "apply");
    findings([]);
    verdict({ fit: "apply", reason: null, quotes: [golang] });
    expect(await run()).toMatchObject({ screened: 1, flagged: [] });
    expect(store.getJob(id)?.status).toBe("screened");
  });

  it("keeps a no verdict without a verifiable quote as borderline", async () => {
    const id = add(english, "unverified");
    findings([]);
    verdict({
      fit: "no",
      reason: "domain",
      quotes: ["Ten years of oncology."],
    });
    expect(await run()).toMatchObject({
      screened: 1,
      parked: [],
      flagged: [
        {
          job_id: id,
          findings: [
            {
              gate: "fit",
              result: "flag",
              evidence: expect.stringContaining("borderline (domain)"),
            },
            {
              gate: "screening/unverified_agent_finding",
              evidence: expect.stringContaining("Ten years of oncology."),
            },
          ],
        },
      ],
    });
  });

  it("keeps a borderline verdict eligible and penalizes it in ranking", async () => {
    const duties = "Write functional specifications for business stakeholders.";
    const flagged = add(`${english}\n${duties}`, "analyst");
    findings([]);
    verdict({ fit: "borderline", reason: "role", quotes: [duties] });
    expect(await run()).toMatchObject({
      screened: 1,
      flagged: [
        {
          job_id: flagged,
          findings: expect.arrayContaining([
            expect.objectContaining({
              gate: "fit",
              result: "flag",
              evidence: `borderline (role): ${JSON.stringify(duties)}`,
              source: "agent",
            }),
          ]),
        },
      ],
    });
    const seen: string[][] = [];
    store.rankJobs((job, description, now, latest) => {
      seen.push(latest.map(({ gate }) => gate));
      return rankJob(job, description, preferences(), now, undefined, latest);
    });
    expect(seen).toEqual([["fit"]]);
    expect(store.getJob(flagged)?.score_breakdown).toMatchObject({
      fit_flag: -fitFlagPenalty(preferences()),
    });
  });
});

describe("agent fit review excerpt", () => {
  it("reviews a typical posting of up to 12,000 characters whole", async () => {
    const description = `${`${postings.en}\n`.repeat(45)}Requirements:\n- ${golang}`;
    expect(description.length).toBeGreaterThan(10000);
    expect(description.length).toBeLessThanOrEqual(12000);
    const id = add(description, "whole");
    findings([]);
    expect(await run()).toMatchObject({ screened: 1, flagged: [] });
    const [posting] = promptPostings(invocations()[0]?.prompt);
    expect(posting).toMatchObject({ job_id: id, description });
  });

  it("keeps an English requirements section past the opening", async () => {
    const filler = `${postings.en}
`.repeat(80);
    const decoy = "If you have a disability, tell us how we can help.";
    const section = `What you'll bring:
- ${golang}`;
    const description = `${filler}${decoy}
${filler}${section}`;
    expect(description.indexOf(section)).toBeGreaterThan(16000);
    add(description, "long");
    findings([]);
    const result = (await run()) as {
      flagged: { findings: { gate: string }[] }[];
    };
    const [posting] = promptPostings(invocations()[0]?.prompt);
    expect(posting?.description).toContain(golang);
    expect(posting?.description).not.toContain(decoy);
    expect(result.flagged[0]?.findings).toEqual([
      expect.objectContaining({ gate: "screening/partial_agent_review" }),
    ]);
  });
});

describe("agent fit review cache", () => {
  it("reuses a review and re-reviews when the skills change", async () => {
    add(english, "cached");
    findings([]);
    expect(await run()).toMatchObject({ agent_screened: 1 });
    expect(await run()).toMatchObject({ agent_screened: 0, screened: 1 });
    expect(await run("--no-agent")).toMatchObject({
      agent_screened: 0,
      screened: 1,
    });
    expect(invocations()).toHaveLength(1);

    editProfile((profile) => {
      profile.skills = ["Golang"];
    });
    expect(await run()).toMatchObject({ agent_screened: 1 });
    expect(invocations()).toHaveLength(2);

    // The CV headline is a fact too.
    const cv = `${temp.workspace.root}/cv.yaml`;
    writeFileSync(
      cv,
      readFileSync(cv, "utf8").replace(
        "headline: Software Developer",
        "headline: Integration Engineer",
      ),
    );
    expect(await run()).toMatchObject({ agent_screened: 1 });
    expect(promptFacts(invocations()[2]?.prompt).headline).toBe(
      "Integration Engineer",
    );
  });

  it("caches a borderline verdict with its fit flag", async () => {
    const duties = "Write functional specifications for business stakeholders.";
    const id = add(`${english}\n${duties}`, "cached-borderline");
    findings([]);
    verdict({ fit: "borderline", reason: "role", quotes: [duties] });
    const flag = {
      gate: "fit",
      result: "flag",
      evidence: `borderline (role): ${JSON.stringify(duties)}`,
      source: "agent",
    };
    expect(await run()).toMatchObject({
      agent_screened: 1,
      flagged: [{ job_id: id, findings: [flag] }],
    });
    expect(await run()).toMatchObject({
      agent_screened: 0,
      screened: 1,
      flagged: [{ job_id: id, findings: [flag] }],
    });
    expect(invocations()).toHaveLength(1);
  });

  it("screens without a headline and warns when the CV is not valid YAML", async () => {
    writeFileSync(`${temp.workspace.root}/cv.yaml`, "headline: [unclosed");
    add(english, "no-cv");
    findings([]);
    expect(await run()).toMatchObject({
      agent_screened: 1,
      screened: 1,
      warnings: [expect.stringContaining("CV headline could not be read")],
    });
    expect(promptFacts(invocations()[0]?.prompt)).not.toHaveProperty(
      "headline",
    );
  });

  it("keeps the cache when an unrelated CV field is invalid", async () => {
    add(english, "stable");
    findings([]);
    expect(await run()).toMatchObject({ agent_screened: 1 });
    const cv = `${temp.workspace.root}/cv.yaml`;
    writeFileSync(cv, `${readFileSync(cv, "utf8")}\nunknown_field: true\n`);
    expect(await run()).toMatchObject({
      agent_screened: 0,
      screened: 1,
      warnings: [],
    });
    expect(invocations()).toHaveLength(1);
  });

  it("keeps the eligibility-only cache key byte-identical when the fit review is off", () => {
    configure({ fit_review: "off" });
    const facts = candidateFacts(loadConfig(temp.workspace));
    const job = {
      id: 7,
      title: "Software Engineer",
      location: "Remote",
    } as Job;
    const snapshot = {
      id: 3,
      description: postings.de,
      language: "de",
      hash: "fictional-snapshot-hash",
    } as JobSnapshot;
    // Computed with the eligibility-only review that predates fit reviews.
    expect(agentScreenInput(facts, job, snapshot).hash).toBe(GOLDEN_HASH);
  });
});

describe("agent fit review failures", () => {
  it("keeps English postings pending when the agent cannot run", async () => {
    vi.stubEnv("JAF_TEST_AGENT_MODE", "limit");
    const first = add(english, "first");
    const second = add(english, "second");
    const result = await run();
    expect(result).toMatchObject({
      screened: 0,
      agent_screened: 0,
      agent_failed: 2,
      agent_remaining: 2,
      warnings: [expect.stringContaining("usage limit")],
      unscreened: [first, second].map((job_id) => ({
        job_id,
        findings: [{ gate: "screening/agent_pending" }],
      })),
    });
    for (const id of [first, second])
      expect(store.getJob(id)?.status).toBe("new");
    expect(invocations()).toHaveLength(1);
  });

  it("retries a batch one posting at a time so one bad posting cannot stall the queue", async () => {
    vi.stubEnv("JAF_TEST_SCREEN_DROP_TITLE", "Confusing");
    const before = add(english, "before", "Software Engineer A");
    const poison = add(english, "poison", "Software Engineer, Confusing");
    const after = add(english, "after", "Software Engineer B");
    findings([]);
    const result = await run();
    expect(result).toMatchObject({
      screened: 2,
      agent_screened: 2,
      agent_failed: 1,
      agent_remaining: 1,
      unscreened: [{ job_id: poison }],
      warnings: [expect.stringContaining("exactly one result per posting")],
    });
    expect(store.getJob(before)?.status).toBe("screened");
    expect(store.getJob(after)?.status).toBe("screened");
    expect(store.getJob(poison)?.status).toBe("new");
    // The batch, then each posting alone.
    expect(
      invocations().map(({ prompt }) => promptPostings(prompt).length),
    ).toEqual([3, 1, 1, 1]);
  });

  it("stops after two single-posting output failures in a row", async () => {
    vi.stubEnv("JAF_TEST_AGENT_MODE", "screen-incomplete");
    const ids = ["a", "b", "c", "d"].map((id) => add(english, id));
    expect(await run()).toMatchObject({
      screened: 0,
      agent_screened: 0,
      agent_failed: 2,
      agent_remaining: 4,
    });
    for (const id of ids) expect(store.getJob(id)?.status).toBe("new");
    expect(invocations()).toHaveLength(3);
  });
});

describe("fit review schema", () => {
  it("requires one verdict per posting and accepts eligibility gates only", () => {
    const row = (job: object, gate = "language") => ({
      jobs: [
        {
          job_id: 1,
          fit: "borderline",
          reason: "skills",
          quotes: ["x"],
          findings: [{ gate, result: "flag", evidence: "x" }],
          ...job,
        },
      ],
    });
    expect(fitScreenSchema.safeParse(row({})).success).toBe(true);
    expect(
      fitScreenSchema.safeParse(row({ fit: "apply", reason: null, quotes: [] }))
        .success,
    ).toBe(true);
    for (const gate of ["years", "clearance", "ai_policy"])
      expect(fitScreenSchema.safeParse(row({}, gate)).success).toBe(true);
    for (const gate of ["skills", "role", "fit"])
      expect(fitScreenSchema.safeParse(row({}, gate)).success).toBe(false);
    for (const job of [
      { fit: "maybe" },
      { reason: "culture" },
      { reason: undefined },
      { quotes: undefined },
    ])
      expect(fitScreenSchema.safeParse(row(job)).success).toBe(false);
    expect(FIT_PROMPT_VERSION).toBe(2);
  });
});

const preferences = () =>
  preferencesSchema.parse(
    parse(readFileSync(temp.workspace.preferences, "utf8")),
  );
