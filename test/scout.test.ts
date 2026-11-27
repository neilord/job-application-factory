import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { command } from "../src/cli/commands/scout.js";
import { loadPreferences, prepareWorkspace } from "../src/config/index.js";
import { scoutBoards } from "../src/scout/index.js";
import { Store } from "../src/store/index.js";
import { temporaryWorkspace } from "./workspace.js";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

const proposal = {
  boards: [
    {
      ats: "ashby",
      slug: "example",
      company: "Example",
      region: null,
      evidence_url: "https://example.com/careers",
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  execFile.mockReset();
});

it("runs scout through the CLI and validates the proposed board before saving it", async () => {
  const temp = temporaryWorkspace();
  prepareWorkspace(temp.workspace);
  const store = Store.open(temp.workspace, { create: true });
  try {
    let input = "";
    execFile.mockImplementation(
      (binary, args: string[], _options, callback) => ({
        stdin: {
          on() {},
          end(prompt: string) {
            input = prompt;
            expect(binary).toBe("codex");
            expect(args).toContain("read-only");
            expect(args).toContain("shell_tool");
            const schemaPath = args[
              args.indexOf("--output-schema") + 1
            ] as string;
            const outputPath = args[
              args.indexOf("--output-last-message") + 1
            ] as string;
            expect(JSON.parse(readFileSync(schemaPath, "utf8"))).toHaveProperty(
              "properties.boards",
            );
            writeFileSync(outputPath, JSON.stringify(proposal));
            callback(null, "");
          },
        },
      }),
    );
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
    expect(input).toContain("up to 1 distinct employer job boards");
    expect(input).not.toContain("Alex Example");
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
    execFile.mockImplementation(
      (binary, args: string[], _options, callback) => ({
        stdin: {
          on() {},
          end() {
            expect(binary).toBe("claude");
            expect(args).toContain("WebSearch,WebFetch");
            const output = JSON.stringify({ structured_output: proposal });
            callback(null, output);
          },
        },
      }),
    );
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
  } finally {
    temp.cleanup();
  }
});
