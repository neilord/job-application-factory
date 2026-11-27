import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { command } from "../src/cli/commands/scout.js";
import { loadPreferences, prepareWorkspace } from "../src/config/index.js";
import { scoutBoards } from "../src/scout/index.js";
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
    expect(prompt).toContain("up to 1 distinct employer job boards");
    expect(prompt).not.toContain("Alex Example");
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.ashbyhq.com/robots.txt",
      "https://api.ashbyhq.com/posting-api/job-board/example",
    ]);
    expect(result).toMatchObject({ results: [{ postings: 0 }], failures: [] });
    expect(store.listBoards()).toMatchObject([
      { ats: "ashby", slug: "example", added_by: "scout" },
    ]);
  } finally {
    store.close();
    temp.cleanup();
  }
});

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
