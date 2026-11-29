import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { command } from "../src/cli/commands/scout.js";
import { loadPreferences, prepareWorkspace } from "../src/config/index.js";
import { PublicHttp } from "../src/discovery/http.js";
import { employerKey, verifyAndRegisterBoard } from "../src/registry/index.js";
import {
  parseProposals,
  scoutBoards,
  scoutReport,
  summarizeFailures,
} from "../src/scout/index.js";
import { Store } from "../src/store/index.js";
import { fakeAgents } from "./fake-agent.js";
import { temporaryWorkspace } from "./workspace.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function setupAgent(root: string) {
  const fake = fakeAgents(root);
  for (const [key, value] of Object.entries(fake.env)) vi.stubEnv(key, value);
  return () => JSON.parse(readFileSync(fake.log, "utf8"));
}

it("runs scout through the CLI and validates the proposed board before saving it", async () => {
  const temp = temporaryWorkspace();
  prepareWorkspace(temp.workspace);
  const store = Store.open(temp.workspace, { create: true });
  try {
    const invocation = setupAgent(temp.workspace.root);
    const fetcher = vi.fn<typeof fetch>(async (raw) =>
      String(raw).endsWith("/robots.txt")
        ? new Response(null, { status: 404 })
        : String(raw) === "https://jobs.ashbyhq.com/example"
          ? new Response(
              '<html><head><meta property="og:title" content="Example Jobs" /></head></html>',
            )
          : Response.json({ jobs: [] }),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await command.run(["--count", "1"], {
      workspace: temp.workspace,
      async withStore(run) {
        return run(store);
      },
    });
    const { prompt, args } = invocation();
    expect(args).toContain("read-only");
    expect(args).toContain("shell_tool");
    expect(prompt).toContain("up to 1 distinct new employer job boards");
    expect(prompt).toContain(
      "https://boards-api.greenhouse.io/v1/boards/<slug>/jobs",
    );
    expect(prompt).toContain("https://<slug>.teamtailor.com/jobs.rss");
    expect(prompt).toContain("https://<slug>.jobs.personio.de/xml?language=en");
    expect(prompt).toContain("Propose similar employers too");
    expect(prompt).not.toContain("Alex Example");
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.ashbyhq.com/robots.txt",
      "https://api.ashbyhq.com/posting-api/job-board/example",
      "https://jobs.ashbyhq.com/robots.txt",
      "https://jobs.ashbyhq.com/example",
    ]);
    expect(result).toMatchObject({
      results: [{ postings: 0 }],
      failed: [],
      failure_summary: [],
      empty_boards: [{ ats: "ashby", slug: "example" }],
      rounds: [
        {
          round: 1,
          requested: 1,
          proposed: 1,
          skipped: 0,
          registered: 1,
          failed: 0,
        },
      ],
    });
    expect(store.listBoards()).toMatchObject([
      { ats: "ashby", slug: "example", added_by: "scout" },
    ]);
  } finally {
    store.close();
    temp.cleanup();
  }
});

it.each([
  ["teamtailor", "https://example.teamtailor.com/jobs.rss"],
  ["personio", "https://example.jobs.personio.com/xml?language=en"],
] as const)(
  "corroborates %s scout proposals with provider metadata",
  async (ats, evidence_url) => {
    const [proposal] = parseProposals(
      JSON.stringify({
        boards: [
          {
            ats,
            slug: "example",
            company: "Example Co",
            region: null,
            evidence_url,
          },
        ],
      }),
      1,
    );
    if (!proposal) throw new Error("Expected a board proposal");
    const temp = temporaryWorkspace();
    const store = Store.open(temp.workspace, { create: true });
    const fixture = readFileSync(
      new URL(`./fixtures/discovery/${ats}.xml`, import.meta.url),
      "utf8",
    );
    const request = vi.fn<typeof fetch>(async (raw) => {
      const url = String(raw);
      if (url.endsWith("/robots.txt"))
        return new Response(null, { status: 404 });
      if (url === evidence_url) return new Response(fixture);
      return new Response(
        '<html><head><meta property="og:title" content="Jobs at Example Co"/></head></html>',
      );
    });
    try {
      await expect(
        verifyAndRegisterBoard(
          store,
          new PublicHttp(request, 0),
          proposal.spec,
          "scout",
        ),
      ).resolves.toMatchObject({
        board: { ats, company: "Example Co" },
        postings: 1,
      });
      expect(request.mock.calls.map(([url]) => String(url))).toEqual(
        ats === "personio"
          ? [
              "https://example.jobs.personio.com/robots.txt",
              evidence_url,
              "https://example.jobs.personio.com/?language=en",
            ]
          : ["https://example.teamtailor.com/robots.txt", evidence_url],
      );
    } finally {
      store.close();
      temp.cleanup();
    }
  },
);

it("accepts Claude Code's structured output envelope", async () => {
  const temp = temporaryWorkspace();
  try {
    prepareWorkspace(temp.workspace);
    const preferences = loadPreferences(temp.workspace);
    preferences.workers.agent = "claude";
    const invocation = setupAgent(temp.workspace.root);
    await expect(scoutBoards(preferences, 1)).resolves.toEqual([
      {
        spec: {
          ats: "ashby",
          company: "Example",
          slug: "example",
          region: undefined,
        },
        evidence_url: "https://example.com/careers",
      },
    ]);
    expect(invocation().args).toContain("WebSearch,WebFetch");
  } finally {
    temp.cleanup();
  }
});

it("rejects a scout proposal for a board whose provider names a different employer", async () => {
  const temp = temporaryWorkspace();
  prepareWorkspace(temp.workspace);
  const store = Store.open(temp.workspace, { create: true });
  try {
    setupAgent(temp.workspace.root);
    vi.stubEnv("JAF_TEST_SCOUT_EVIDENCE", "https://unrelated.example/careers");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (raw) =>
        String(raw).endsWith("/robots.txt")
          ? new Response(null, { status: 404 })
          : Response.json({ jobs: [], companyName: "Unrelated Employer" }),
      ),
    );
    await expect(
      command.run(["--count", "1"], {
        workspace: temp.workspace,
        async withStore(run) {
          return run(store);
        },
      }),
    ).rejects.toMatchObject({
      code: "DISCOVERY",
      details: {
        results: [],
        failed: [
          {
            board: { ats: "ashby", slug: "example" },
            reason: expect.stringContaining("could not corroborate"),
          },
        ],
      },
    });
    expect(store.listBoards()).toEqual([]);
  } finally {
    store.close();
    temp.cleanup();
  }
});

it("succeeds when at least one board registers and reports the rest", async () => {
  const temp = temporaryWorkspace();
  prepareWorkspace(temp.workspace);
  const store = Store.open(temp.workspace, { create: true });
  try {
    setupAgent(temp.workspace.root);
    vi.stubEnv("JAF_TEST_AGENT_MODE", "scout-partial");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (raw) => {
        const url = String(raw);
        if (url.endsWith("/robots.txt"))
          return new Response(null, { status: 404 });
        return Response.json({
          jobs: [],
          companyName: url.endsWith("/example")
            ? "Example"
            : "Unrelated Employer",
        });
      }),
    );
    await expect(
      command.run(["--count", "2"], {
        workspace: temp.workspace,
        async withStore(run) {
          return run(store);
        },
      }),
    ).resolves.toMatchObject({
      results: [{ ats: "ashby", slug: "example", postings: 0 }],
      failed: [
        {
          board: { ats: "ashby", slug: "fictional-books" },
          reason: expect.stringContaining("could not corroborate"),
        },
      ],
      failure_summary: [
        {
          reason: expect.stringContaining("could not corroborate"),
          count: 1,
          boards: ["ashby:fictional-books"],
        },
      ],
      rounds: [
        { round: 1, requested: 2, proposed: 2, registered: 1, failed: 1 },
        // The agent repeats both boards; neither is registered again.
        { round: 2, requested: 1, proposed: 2, skipped: 2, registered: 0 },
      ],
    });
    expect(store.listBoards()).toMatchObject([{ slug: "example" }]);
  } finally {
    store.close();
    temp.cleanup();
  }
});

it("reports the scout exit status and the last 20 stderr lines with secrets scrubbed", async () => {
  const temp = temporaryWorkspace();
  try {
    prepareWorkspace(temp.workspace);
    setupAgent(temp.workspace.root);
    vi.stubEnv("JAF_TEST_AGENT_MODE", "scout-error");
    const failure = await scoutBoards(loadPreferences(temp.workspace), 1).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "DISCOVERY" });
    if (!(failure instanceof Error)) throw new Error("Expected a scout error.");
    const [summary, label, ...stderr] = failure.message.split("\n");
    expect(summary).toContain("exit status 17");
    expect(label).toBe("Agent stderr:");
    expect(stderr).toHaveLength(20);
    expect(stderr[0]).toBe("Fictional diagnostic 9");
    expect(stderr.at(-1)).toBe("Failed to start the fictional agent sandbox");
    expect(stderr.slice(-4, -1)).toEqual([
      "verification code: [redacted verification data]",
      "OPENAI_API_KEY=[redacted verification data]",
      "Authorization: Bearer [redacted verification data]",
    ]);
    expect(failure.message).not.toContain("Fictional stdout");
  } finally {
    temp.cleanup();
  }
});

it("reports the agent's stdout result when it fails without stderr", async () => {
  const temp = temporaryWorkspace();
  try {
    prepareWorkspace(temp.workspace);
    const preferences = loadPreferences(temp.workspace);
    preferences.workers.agent = "claude";
    setupAgent(temp.workspace.root);
    vi.stubEnv("JAF_TEST_AGENT_MODE", "stdout-error");
    const failure = await scoutBoards(preferences, 1).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "DISCOVERY" });
    if (!(failure instanceof Error)) throw new Error("Expected a scout error.");
    expect(failure.message).toBe(
      "claude scout failed (exit status 1).\nAgent output:\nNot logged in · Please run /login. token=[redacted verification data]",
    );
  } finally {
    temp.cleanup();
  }
});

it("groups failure reasons that embed the board slug", () => {
  expect(
    summarizeFailures([
      {
        board: { ats: "recruitee", slug: "a" },
        reason: "Unable to reach a.recruitee.com.",
      },
      {
        board: { ats: "recruitee", slug: "b-2" },
        reason: "Unable to reach b-2.recruitee.com.",
      },
    ]),
  ).toEqual([
    {
      reason: "Unable to reach <slug>.recruitee.com.",
      count: 2,
      boards: ["recruitee:a", "recruitee:b-2"],
    },
  ]);
});

it("matches employer names across punctuation, legal suffixes, and diacritics", () => {
  for (const [proposed, provider] of <[string, string][]>[
    ["Payabl", "payabl."],
    ["Feedzai", "Feedzai, S.A."],
    ["freiheit.com technologies", "freiheit.com technologies GmbH"],
    ["Smith & Jones", "Smith and Jones Ltd"],
    ["Critical Software", "Crítical Software"],
    [
      "ICT Strypes Technical Software",
      "ICT Strypes Technical Software, Unipessoal Lda",
    ],
  ])
    expect(employerKey(proposed)).toBe(employerKey(provider));
  expect(employerKey("Payabl")).not.toBe(employerKey("Unrelated Employer"));
  expect(employerKey("freiheit.com")).not.toBe(
    employerKey("freiheit.com technologies"),
  );
});

it("generalizes a board's URL in failure reasons without touching common words", () => {
  expect(
    summarizeFailures([
      {
        board: { ats: "lever", slug: "lever" },
        reason:
          "The lever feed at https://api.lever.co/v0/postings/lever?mode=json returned HTTP 404.",
      },
      {
        board: { ats: "lever", slug: "example-co" },
        reason:
          "The lever feed at https://api.lever.co/v0/postings/example-co?mode=json returned HTTP 404.",
      },
      {
        board: { ats: "lever", slug: "lever" },
        reason: "Scout could not corroborate lever:lever; lever names differ.",
      },
    ]),
  ).toEqual([
    {
      reason:
        "The lever feed at https://api.lever.co/v0/postings/<slug>?mode=json returned HTTP 404.",
      count: 2,
      boards: ["lever:lever", "lever:example-co"],
    },
    {
      reason: "Scout could not corroborate lever:<slug>; lever names differ.",
      count: 1,
      boards: ["lever:lever"],
    },
  ]);
});

it("strips dotted Iberian legal forms", () => {
  for (const provider of [
    "Acme Example S.L.",
    "Acme Example, S.L.U.",
    "Acme Example Lda.",
    "Acme Example s.l",
  ])
    expect(employerKey(provider)).toBe(employerKey("Acme Example"));
});

it("strips repeated suffixes from long provider names in linear time", () => {
  const name = `Acme${" sl".repeat(50_000)}x`;
  const started = performance.now();
  expect(employerKey(name)).toBe(name.toLowerCase());
  expect(employerKey(`Acme${" sl".repeat(50_000)}`)).toBe("acme");
  expect(performance.now() - started).toBeLessThan(250);
});

it("summarizes scout failures by reason and flags empty boards", () => {
  const failed = [
    {
      board: { ats: "lever", slug: "a" },
      reason: "Public feed returned HTTP 404.",
    },
    {
      board: { ats: "ashby", slug: "b" },
      reason: "Scout could not corroborate.",
    },
    {
      board: { ats: "ashby", slug: "c" },
      reason: "Public feed returned HTTP 404.",
    },
  ];
  expect(summarizeFailures(failed)).toEqual([
    {
      reason: "Public feed returned HTTP 404.",
      count: 2,
      boards: ["lever:a", "ashby:c"],
    },
    { reason: "Scout could not corroborate.", count: 1, boards: ["ashby:b"] },
  ]);
  const report = scoutReport({
    results: [
      { ats: "greenhouse", slug: "example", postings: 4 },
      { ats: "workable", slug: "fictional", postings: 0 },
    ],
    failed,
    requested: 10,
    rounds: [
      {
        round: 1,
        requested: 10,
        proposed: 6,
        skipped: 1,
        registered: 2,
        failed: 3,
      },
    ],
  });
  expect(report).toContain(
    "Scout registered 2 new board(s) of 5 attempted (target 10).",
  );
  expect(report).toContain(
    "Round 1: 6 proposed, 2 registered, 3 failed, 1 skipped",
  );
  expect(report).toContain(
    "workable:fictional · postings: 0 (no open postings)",
  );
  expect(report).toContain("2 × Public feed returned HTTP 404.");
});
