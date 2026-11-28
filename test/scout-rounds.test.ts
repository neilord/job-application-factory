import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runStructuredAgent } from "../src/agents/structured.js";
import { humanOutput } from "../src/cli/command.js";
import { command } from "../src/cli/commands/scout.js";
import { prepareWorkspace } from "../src/config/index.js";
import { JafError } from "../src/errors.js";
import { boardUrl } from "../src/registry/schema.js";
import { Store } from "../src/store/index.js";
import { seed, temporaryWorkspace } from "./workspace.js";

vi.mock("../src/agents/structured.js", () => ({
  runStructuredAgent: vi.fn(),
}));

const agent = vi.mocked(runStructuredAgent);

type Proposal = { slug: string; company: string };

/** Each call answers with the next queued round; a JafError is thrown. */
function queueRounds(...rounds: (Proposal[] | JafError)[]) {
  for (const round of rounds)
    agent.mockImplementationOnce(async () => {
      if (round instanceof JafError) throw round;
      return JSON.stringify({
        boards: round.map(({ slug, company }) => ({
          ats: "ashby",
          slug,
          company,
          region: null,
          evidence_url: `https://${slug}.example.test/careers`,
        })),
      });
    });
}

const prompts = () => agent.mock.calls.map(([{ prompt }]) => prompt);

/** Ashby feeds: listed slugs corroborate their employer, others return 404. */
function stubFeeds(employers: Record<string, string>) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (raw) => {
      const url = String(raw);
      if (url.endsWith("/robots.txt"))
        return new Response(null, { status: 404 });
      const slug = url.split("/").at(-1) ?? "";
      const company = employers[slug];
      return company
        ? Response.json({ jobs: [], companyName: company })
        : new Response(null, { status: 404 });
    }),
  );
}

let temp: ReturnType<typeof temporaryWorkspace>;
let store: Store;

beforeEach(() => {
  agent.mockReset();
  temp = temporaryWorkspace();
  prepareWorkspace(temp.workspace);
  store = Store.open(temp.workspace, { create: true });
  const existing = {
    ats: "greenhouse" as const,
    slug: "fictional-existing",
    company: "Fictional Existing Co",
  };
  store.registerBoard({
    ...existing,
    url: boardUrl(existing),
    added_by: "cli",
  });
});

afterEach(() => {
  store.close();
  temp.cleanup();
  vi.unstubAllGlobals();
});

function scout(count: number) {
  return command.run(["--count", String(count)], {
    workspace: temp.workspace,
    async withStore(run) {
      return run(store);
    },
  });
}

it("keeps scouting until the target of new boards registers", async () => {
  stubFeeds({
    alpha: "Alpha Fictional",
    beta: "Beta Fictional",
    gamma: "Gamma Fictional",
  });
  queueRounds(
    [
      { slug: "alpha", company: "Alpha Fictional" },
      { slug: "ghost", company: "Ghost Fictional" },
      // Same employer as a registered board, under another slug.
      { slug: "existing-other", company: "Fictional Existing Co" },
    ],
    [
      { slug: "ghost", company: "Ghost Fictional" },
      { slug: "beta", company: "Beta Fictional" },
      { slug: "gamma", company: "Gamma Fictional" },
    ],
    [{ slug: "never-asked", company: "Never Asked" }],
  );
  const result = await scout(3);
  expect(agent).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({
    requested: 3,
    results: [{ slug: "alpha" }, { slug: "beta" }, { slug: "gamma" }],
    failed: [
      { board: { ats: "ashby", slug: "ghost" }, reason: expect.any(String) },
    ],
    failure_summary: [{ count: 1, boards: ["ashby:ghost"] }],
    rounds: [
      {
        round: 1,
        requested: 3,
        proposed: 3,
        skipped: 1,
        registered: 1,
        failed: 1,
      },
      {
        round: 2,
        requested: 2,
        proposed: 3,
        skipped: 1,
        registered: 2,
        failed: 0,
      },
    ],
  });
  expect(store.listBoards().map(({ slug }) => slug)).toEqual([
    "alpha",
    "beta",
    "gamma",
    "fictional-existing",
  ]);

  const [first, second] = prompts();
  expect(first).toContain("up to 3 distinct new employer job boards");
  expect(first).toContain('"board": "greenhouse:fictional-existing"');
  expect(first).toContain('"company": "Fictional Existing Co"');
  expect(first).toContain('"failed_this_run": []');
  expect(second).toContain("up to 2 distinct new employer job boards");
  const excluded = JSON.parse(second?.split("Boards to exclude:\n")[1] ?? "");
  expect(excluded).toEqual({
    already_registered: [
      {
        board: "greenhouse:fictional-existing",
        company: "Fictional Existing Co",
      },
      { board: "ashby:alpha", company: "Alpha Fictional" },
    ],
    failed_this_run: [{ board: "ashby:ghost", company: "Ghost Fictional" }],
  });
  const report = (result as { [humanOutput]?: string })[humanOutput];
  expect(report).toContain(
    "Scout registered 3 new board(s) of 4 attempted (target 3).",
  );
  expect(report).toContain(
    "Round 1: 3 proposed, 1 registered, 1 failed, 1 skipped",
  );
  expect(report).toContain("Round 2: 3 proposed, 2 registered, 0 failed");
});

it("stops early when a round registers no new board", async () => {
  stubFeeds({ alpha: "Alpha Fictional" });
  queueRounds(
    [{ slug: "alpha", company: "Alpha Fictional" }],
    [
      { slug: "alpha", company: "Alpha Fictional" },
      { slug: "ghost", company: "Ghost Fictional" },
    ],
    [{ slug: "never-asked", company: "Never Asked" }],
  );
  const result = await scout(10);
  expect(agent).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({
    results: [{ slug: "alpha" }],
    failed: [{ board: { slug: "ghost" } }],
    rounds: [
      { round: 1, proposed: 1, registered: 1, failed: 0 },
      {
        round: 2,
        requested: 9,
        proposed: 2,
        skipped: 1,
        registered: 0,
        failed: 1,
      },
    ],
  });
});

it("stops after three rounds even when the target is not reached", async () => {
  stubFeeds({ a: "A Fictional", b: "B Fictional", c: "C Fictional" });
  queueRounds(
    [{ slug: "a", company: "A Fictional" }],
    [{ slug: "b", company: "B Fictional" }],
    [{ slug: "c", company: "C Fictional" }],
  );
  const result = await scout(10);
  expect(agent).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject({
    results: [{ slug: "a" }, { slug: "b" }, { slug: "c" }],
    rounds: [{ round: 1 }, { round: 2 }, { round: 3, requested: 8 }],
  });
});

it("keeps earlier registrations and reports a later round's agent failure", async () => {
  stubFeeds({ alpha: "Alpha Fictional" });
  queueRounds(
    [{ slug: "alpha", company: "Alpha Fictional" }],
    new JafError("DISCOVERY", "codex scout failed (exit status 1)."),
  );
  await expect(scout(5)).resolves.toMatchObject({
    results: [{ slug: "alpha" }],
    rounds: [
      { round: 1, registered: 1 },
      {
        round: 2,
        proposed: 0,
        registered: 0,
        error: "codex scout failed (exit status 1).",
      },
    ],
  });
});

it("still scouts employers that only have a seeded or unsupported board", async () => {
  store.addJob(
    seed("fictional-seed-job", {
      ats: "workday",
      company: "Fictional Seed Co",
    }),
  );
  stubFeeds({ "seed-co": "Fictional Seed Co" });
  queueRounds([{ slug: "seed-co", company: "Fictional Seed Co" }]);
  await expect(scout(1)).resolves.toMatchObject({
    results: [{ slug: "seed-co" }],
    rounds: [{ round: 1, proposed: 1, skipped: 0, registered: 1 }],
  });
  const excluded = JSON.parse(
    prompts()[0]?.split("Boards to exclude:\n")[1] ?? "",
  );
  expect(excluded.already_registered).toEqual([
    {
      board: "greenhouse:fictional-existing",
      company: "Fictional Existing Co",
    },
  ]);
});

it("fails when the agent only proposes boards that are already registered", async () => {
  stubFeeds({});
  queueRounds([{ slug: "existing-other", company: "Fictional Existing Co" }]);
  await expect(scout(5)).rejects.toMatchObject({
    code: "DISCOVERY",
    message: "Scout found no valid new board proposals.",
    details: { rounds: [{ round: 1, proposed: 1, skipped: 1 }] },
  });
  expect(agent).toHaveBeenCalledTimes(1);
});
