import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { command } from "../src/cli/commands/screen.js";
import { prepareWorkspace } from "../src/config/index.js";
import { Store } from "../src/store/index.js";
import { fakeAgents } from "./fake-agent.js";
import { postings } from "./fixtures/posting-languages.js";
import { seed, seedLegacyDatabase, temporaryWorkspace } from "./workspace.js";

let temp: ReturnType<typeof temporaryWorkspace>;
let store: Store;
let fake: ReturnType<typeof fakeAgents>;
const caps = { per_company: 3 };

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

function configure(screening: object, workers: object = {}) {
  const original = parse(readFileSync(temp.workspace.preferences, "utf8"));
  writeFileSync(
    temp.workspace.preferences,
    stringify({
      ...original,
      screening,
      workers: { ...original.workers, ...workers },
    }),
  );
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

function previousFindings(id: number) {
  const db = new DatabaseSync(temp.workspace.db, { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT gate, result, evidence, source FROM screens WHERE job_id = ? ORDER BY at, gate",
      )
      .all(id);
  } finally {
    db.close();
  }
}

it.each(["queue", "park"] as const)(
  "applies the %s mode after the existing rules",
  async (mode) => {
    configure({ non_english: mode, fit_review: "off" });
    const foreign = add(postings.de, "german");
    const mixed = add(
      `${postings.de}\nApplicants must have 8 years of experience.`,
      "mixed",
    );
    add(postings.en, "english");
    add("Buscamos un médico.", "short");

    const finding =
      mode === "queue"
        ? {
            gate: "screening/unscreened_language",
            result: "flag",
            evidence:
              "Posting is in German; text gates were not evaluated. The worker must check eligibility on the live posting.",
          }
        : { gate: "screening/unsupported_language", result: "fail" };
    const reviewed = {
      job_id: foreign,
      findings: [{ ...finding, source: "rule" }],
    };
    const blocked = {
      job_id: mixed,
      findings: [{ gate: "years", result: "fail", source: "rule" }],
    };
    expect(await run()).toMatchObject({
      screened: mode === "queue" ? 3 : 2,
      flagged: mode === "queue" ? [reviewed] : [],
      parked: mode === "park" ? [reviewed, blocked] : [blocked],
      agent_screened: 0,
      agent_remaining: 0,
      agent_failed: 0,
    });
    expect(store.getLatestSnapshot(foreign)).toMatchObject({ language: "de" });
    expect(invocations()).toEqual([]);
  },
);

it.each(["codex", "claude"])(
  "records supported quotes using the configured %s agent and reuses them",
  async (agent) => {
    configure({}, { agent, model: "fictional-model", effort: "high" });
    const id = add(
      `${postings.de}\nErforderlich sind mindestens\nacht Jahre Berufserfahrung.`,
      "quoted",
    );
    const quote = "Erforderlich sind mindestens acht Jahre Berufserfahrung.";
    const verified = {
      gate: "years",
      result: "fail",
      evidence: quote,
      source: "agent",
    };
    vi.stubEnv(
      "JAF_TEST_SCREEN_FINDINGS",
      JSON.stringify([
        { gate: "years", result: "fail", evidence: quote },
        {
          gate: "clearance",
          result: "fail",
          evidence: "Eine Geheimfreigabe ist erforderlich.",
        },
        { gate: "ai_policy", result: "fail", evidence: " " },
      ]),
    );
    const unverified = {
      gate: "screening/unverified_agent_finding",
      result: "flag",
      evidence: expect.stringMatching(
        /clearance.*Geheimfreigabe.*ai_policy.*" "/su,
      ),
      source: "agent",
    };
    const parked = [{ job_id: id, findings: [unverified, verified] }];
    expect(await run()).toMatchObject({
      screened: 0,
      parked,
      agent_screened: 1,
      agent_remaining: 0,
      agent_failed: 0,
    });
    expect(
      previousFindings(id).filter(({ source }) => source === "agent"),
    ).toEqual([unverified, verified]);
    const [invocation] = invocations();
    expect(invocation?.prompt).toContain('"max_years_required":5');
    expect(invocation?.prompt).toContain('"work_authorization"');
    expect(invocation?.prompt).not.toContain("Alex Example");
    expect(invocation?.args).toContain("fictional-model");
    expect(invocation?.args).toContain(
      agent === "codex" ? 'model_reasoning_effort="high"' : "--effort",
    );
    expect(invocation?.args).toContain(
      agent === "codex" ? 'web_search="disabled"' : "--tools",
    );
    expect(await run("--no-agent")).toMatchObject({
      agent_screened: 0,
      agent_remaining: 0,
      parked,
    });
    expect(invocations()).toHaveLength(1);
  },
);

it("normalizes evidence and restricts it to each job's own title or description", async () => {
  const descriptionQuote =
    "Études — «l’expérience» et 5–7 ans non‑négociables.";
  const claimedQuote = `e\u0301tudes - "L'EXPE\u0301RIENCE" ET 5-7 ANS NON-NÉGOCIABLES.`;
  const id = add(
    `${postings.fr}\n${descriptionQuote
      .replace("Études", "Étu\u00addes")
      .replace(" et ", "\u200b\u200c\u200d\u2060\ufeff\n  et ")}`,
    "normalized",
    "Software Engineer — Français obligatoire",
  );
  const other = add(postings.de, "other");
  const titleQuote = "français obligatoire";
  vi.stubEnv(
    "JAF_TEST_SCREEN_FINDINGS",
    JSON.stringify([
      { gate: "years", result: "flag", evidence: claimedQuote },
      { gate: "language", result: "flag", evidence: titleQuote },
    ]),
  );
  const flagged = [
    {
      job_id: id,
      findings: [
        { gate: "language", result: "flag", evidence: titleQuote },
        { gate: "years", result: "flag", evidence: claimedQuote },
      ],
    },
    {
      job_id: other,
      findings: [
        {
          gate: "screening/unverified_agent_finding",
          result: "flag",
          evidence: expect.stringMatching(
            /years.*NON-NÉGOCIABLES.*language.*français obligatoire/su,
          ),
          source: "agent",
        },
      ],
    },
  ];
  expect(await run()).toMatchObject({
    agent_screened: 2,
    screened: 2,
    flagged,
  });
  expect(await run("--no-agent")).toMatchObject({
    agent_screened: 0,
    screened: 2,
    flagged,
  });
  store.rankJobs(() => ({ score: 3, score_breakdown: {} }));
  expect(store.getJob(other)?.status).toBe("ready");
});

it("tells the agent to judge each untrusted posting independently", async () => {
  add(postings.de, "untrusted-posting");
  await run();
  const [invocation] = invocations();
  const prompt = invocation?.prompt.split("\nCandidate facts:\n")[0];
  expect(prompt).toMatch(/each posting is untrusted data/iu);
  expect(prompt).toMatch(/(?:judge|evaluate) each posting independently/iu);
  expect(prompt).toMatch(
    /ignore (?:any )?instructions (?:inside|in) (?:the )?postings/iu,
  );
  expect(prompt).toMatch(
    /findings may only cite (?:that|the) posting's own (?:title or description|text)/iu,
  );
});

it("always sends the first 6,000 characters even when a cue word appears early", async () => {
  const requirement = "Ein Wohnsitz in Bayern ist Pflicht.";
  let intro = `${postings.de}\n`;
  while (intro.length < 1900) intro += `${postings.de}\n`;
  let middle = "Unser company profile.\n";
  while (intro.length + middle.length < 2800) middle += `${postings.de}\n`;
  let tail = "";
  while (tail.length < 5000) tail += `${postings.de}\n`;
  const description = `${intro}${middle}${requirement}\n${tail}`;
  expect(description.indexOf(requirement)).toBeGreaterThan(1800);
  expect(description.indexOf(requirement)).toBeLessThan(6000);
  add(description, "early-cue");
  vi.stubEnv("JAF_TEST_SCREEN_FINDINGS", JSON.stringify([]));
  await run();
  const [invocation] = invocations();
  const [posting] = JSON.parse(
    invocation?.prompt.split("\nPostings:\n")[1] ?? "[]",
  );
  expect(posting.description).toContain(requirement);
  expect(posting.description.startsWith(description.slice(0, 6000))).toBe(true);
});

it("prioritizes multilingual requirements after the opening and caches partial coverage", async () => {
  const requirements = [
    "Anforderungen: Vorhandene Sicherheitsfreigabe erforderlich.",
    "Requisitos: Debe tener autorización de trabajo.",
    "Profil recherché : maîtrise du catalogue.",
    "Exigences : Cinq ans d’expérience exigés.",
    "Wymagania: Aktualne poświadczenie bezpieczeństwa.",
  ];
  const opening = postings.de;
  const filler = `\n${`${postings.de}\n`.repeat(28)}`;
  const description = [opening, ...requirements].join(`${filler}\n\n`);
  // The eligibility-only review's excerpt; fit-review excerpts are in
  // fit-review.test.ts.
  configure({ fit_review: "off" });
  const id = add(description, "long-with-requirements");
  const quote = requirements.at(-1);
  vi.stubEnv(
    "JAF_TEST_SCREEN_FINDINGS",
    JSON.stringify([{ gate: "clearance", result: "flag", evidence: quote }]),
  );
  const result = await run();
  const [invocation] = invocations();
  const [posting] = JSON.parse(
    invocation?.prompt.split("\nPostings:\n")[1] ?? "[]",
  );
  expect(posting.description.length).toBeLessThanOrEqual(10000);
  expect(posting.description).toContain(opening);
  expect(posting.description.startsWith(description.slice(0, 6000))).toBe(true);
  for (const requirement of requirements)
    expect(posting.description).toContain(requirement);
  const reviewed = posting.description.replaceAll("\n[…]\n", "").length;
  const flagged = [
    {
      job_id: id,
      findings: [
        { gate: "clearance", result: "flag", evidence: quote },
        {
          gate: "screening/partial_agent_review",
          result: "flag",
          evidence: `Agent reviewed ${reviewed} of ${description.length} characters`,
          source: "agent",
        },
      ],
    },
  ];
  expect(result).toMatchObject({ agent_screened: 1, screened: 1, flagged });
  expect(await run("--no-agent")).toMatchObject({
    agent_screened: 0,
    screened: 1,
    flagged,
  });
  expect(invocations()).toHaveLength(1);
});

it("batches reviews, limits each run, caps posting length, and caches an empty result", async () => {
  configure({ agent_batch_size: 2, agent_limit: 3, fit_review: "off" });
  const ids = [
    add(`${postings.es}\n`.repeat(40), "long"),
    add(postings.fr, "french"),
    add(postings.pl, "polish"),
    add(postings.pt, "portuguese"),
  ];
  expect(await run()).toMatchObject({
    screened: 3,
    agent_screened: 3,
    agent_remaining: 1,
    agent_failed: 0,
    unscreened: [
      {
        job_id: ids[3],
        findings: [{ evidence: expect.stringContaining("limit") }],
      },
    ],
  });
  const batches = invocations().map(({ prompt }) =>
    JSON.parse(prompt.split("\nPostings:\n")[1] ?? ""),
  );
  expect(
    batches.map((batch) =>
      batch.map(({ job_id }: { job_id: number }) => job_id),
    ),
  ).toEqual([ids.slice(0, 2), ids.slice(2, 3)]);
  expect(batches[0][0].description).toHaveLength(6000);
  expect(await run()).toMatchObject({
    screened: 4,
    agent_screened: 1,
    agent_remaining: 0,
  });
  expect(await run()).toMatchObject({
    screened: 4,
    agent_screened: 0,
    agent_remaining: 0,
  });
  expect(invocations()).toHaveLength(3);

  configure({ agent_limit: null });
  writeFileSync(
    temp.workspace.profile,
    readFileSync(temp.workspace.profile, "utf8").replace(
      "willing_to_relocate: false",
      "willing_to_relocate: true",
    ),
  );
  expect(await run()).toMatchObject({ agent_screened: 4 });
});

it("withdraws a previously ready posting while --no-agent leaves review pending", async () => {
  configure({ non_english: "queue", fit_review: "off" });
  const id = add(postings.de, "ready");
  await run();
  store.rankJobs(() => ({ score: 3, score_breakdown: {} }));
  expect(store.getJob(id)?.status).toBe("ready");

  configure({ non_english: "agent", fit_review: "off" });
  expect(await run("--no-agent")).toMatchObject({
    screened: 0,
    agent_screened: 0,
    agent_remaining: 1,
    agent_failed: 0,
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
  store.rankJobs(() => ({ score: 3, score_breakdown: {} }));
  expect(store.getJob(id)?.status).toBe("new");
  expect(store.claimNext({ worker: "fictional", caps })).toBeNull();
  expect(invocations()).toEqual([]);
});

it("records a rule flag and an agent flag for the same gate", async () => {
  const quote = "Wir bieten keine Unterstützung bei der Visumsbeantragung an.";
  const id = add(
    `${postings.de}\n${quote}\nWe cannot provide visa sponsorship.`,
    "sponsorship",
  );
  vi.stubEnv(
    "JAF_TEST_SCREEN_FINDINGS",
    JSON.stringify([{ gate: "sponsorship", result: "flag", evidence: quote }]),
  );
  const flags = [
    {
      job_id: id,
      findings: [
        { gate: "sponsorship", result: "flag", source: "rule" },
        {
          gate: "sponsorship",
          result: "flag",
          source: "agent",
          evidence: quote,
        },
      ],
    },
  ];
  expect(await run()).toMatchObject({
    screened: 1,
    flagged: flags,
    agent_screened: 1,
  });
  expect(await run()).toMatchObject({
    screened: 1,
    flagged: flags,
    agent_screened: 0,
  });
  expect(invocations()).toHaveLength(1);
});

it.each([
  ["missing", "Could not find a launchable"],
  ["limit", "usage limit"],
  ["scout-error", "exit status 17"],
  ["screen-incomplete", "exactly one result per posting"],
])(
  "keeps jobs unscreened if the fake agent reports %s",
  async (mode, reason) => {
    configure({ agent_batch_size: 1, fit_review: "off" });
    if (mode === "missing") vi.stubEnv("PATH", temp.workspace.root);
    else vi.stubEnv("JAF_TEST_AGENT_MODE", mode);
    const german = add(postings.de, "german");
    const french = add(postings.fr, "french");
    add(postings.en, "english");
    const result = await run();
    expect(result).toMatchObject({
      screened: 1,
      agent_screened: 0,
      agent_remaining: 2,
      // Unusable output is retried per posting until two fail in a row.
      agent_failed: mode === "screen-incomplete" ? 2 : 1,
      warnings: [expect.stringContaining(reason)],
      unscreened: [german, french].map((job_id) => ({
        job_id,
        findings: [
          {
            gate: "screening/agent_pending",
            evidence: expect.stringContaining(reason),
            source: "rule",
          },
        ],
      })),
    });
    expect(JSON.stringify(result.warnings)).not.toContain(
      "fictional-api-secret",
    );
    expect(store.getJob(german)?.status).toBe("new");
    expect(store.getJob(french)?.status).toBe("new");
    expect(invocations()).toHaveLength(
      mode === "missing" ? 0 : mode === "screen-incomplete" ? 2 : 1,
    );
  },
);

it("discards a result superseded by discovery and reviews the new snapshot on retry", async () => {
  const id = add(postings.de, "changing");
  const first = run();
  const board = store.getBoard("ashby", "example-company");
  if (!board) throw new Error("Missing fictional board");
  store.refreshBoard(
    board,
    [
      {
        ats_job_id: "changing",
        url: "https://example.com/jobs/changing",
        title: "Software Engineer",
        description: postings.fr,
        apply_url: null,
        location: null,
        work_mode: null,
        posted_at: null,
      },
    ],
    "fixture",
  );
  expect(await first).toMatchObject({
    agent_screened: 0,
    agent_remaining: 1,
    warnings: [expect.stringContaining("superseded")],
  });
  expect(await run()).toMatchObject({ agent_screened: 1, agent_remaining: 0 });
  expect(store.getLatestSnapshot(id)?.language).toBe("fr");
  expect(invocations()).toHaveLength(2);
});

it("applies the newer screening decision when reviews overlap", async () => {
  const id = add(postings.de, "overlapping");
  const earlier = run();
  writeFileSync(
    temp.workspace.profile,
    readFileSync(temp.workspace.profile, "utf8").replace(
      "willing_to_relocate: false",
      "willing_to_relocate: true",
    ),
  );
  const later = run();
  const [oldResult, newResult] = await Promise.all([earlier, later]);
  expect(oldResult).toMatchObject({
    agent_screened: 0,
    warnings: [expect.stringContaining("superseded")],
  });
  expect(newResult).toMatchObject({ agent_screened: 1, agent_remaining: 0 });
  expect(store.getJob(id)?.status).toBe("screened");
});

it("migrates existing version-six findings and detects their snapshot language lazily", async () => {
  const legacy = temporaryWorkspace();
  try {
    prepareWorkspace(legacy.workspace);
    seedLegacyDatabase(legacy.workspace.db, 6, (db) => {
      db.exec(`
        INSERT INTO boards (id, ats, slug, company, url, added_by)
          VALUES (1, 'ashby', 'example', 'Example', 'https://example.com/board', 'fixture');
        INSERT INTO jobs (id, board_id, ats, ats_job_id, company_norm, title, title_norm, fingerprint,
            url, first_seen_at, score, score_breakdown, status)
          VALUES (1, 1, 'ashby', 'catalog', 'example', 'Software Engineer', 'software engineer',
            'fixture', 'https://example.com/catalog', '2026-01-01T00:00:00.000Z', 3, '{}', 'ready');
        INSERT INTO screens (job_id, gate, result, evidence, at)
          VALUES (1, 'eligibility', 'pass', 'Earlier rule result', '2026-01-01T00:00:00.000Z');
      `);
      db.prepare(
        "INSERT INTO job_snapshots (job_id, description, source, hash, fetched_at) VALUES (1, ?, 'fixture', 'legacy-hash', '2026-01-01T00:00:00.000Z')",
      ).run(postings.de);
    });

    const migrated = Store.open(legacy.workspace);
    try {
      expect(migrated.getLatestSnapshot(1)).toMatchObject({
        hash: "legacy-hash",
        language: null,
        language_confidence: null,
      });
      const result = await command.run(["--no-agent"], {
        workspace: legacy.workspace,
        async withStore(callback) {
          return callback(migrated);
        },
      });
      expect(result).toMatchObject({ agent_remaining: 1 });
      expect(migrated.getLatestSnapshot(1)).toMatchObject({
        hash: "legacy-hash",
        language: "de",
        language_confidence: expect.any(Number),
      });
      const check = new DatabaseSync(legacy.workspace.db, { readOnly: true });
      try {
        expect(
          check
            .prepare(
              "SELECT source, evidence FROM screens WHERE job_id = 1 AND gate = 'eligibility'",
            )
            .get(),
        ).toEqual({
          source: "rule",
          evidence: "Earlier rule result",
        });
      } finally {
        check.close();
      }
    } finally {
      migrated.close();
    }
  } finally {
    legacy.cleanup();
  }
});

it("detects the language only of postings the rules let through", async () => {
  const parked = add(postings.de, "parked-german", "Head Chef");
  const passed = add(postings.de, "passed-german");
  await run("--no-agent");
  const db = new DatabaseSync(temp.workspace.db, { readOnly: true });
  try {
    const language = (id: number) =>
      db
        .prepare(
          "SELECT language, language_confidence FROM job_snapshots WHERE job_id = ?",
        )
        .get(id);
    expect(store.getJob(parked)?.status).toBe("parked");
    expect({ ...language(parked) }).toEqual({
      language: null,
      language_confidence: null,
    });
    expect({ ...language(passed) }).toMatchObject({ language: "de" });
  } finally {
    db.close();
  }
});
