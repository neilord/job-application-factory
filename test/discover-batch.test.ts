import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { command as discover } from "../src/cli/commands/discover.js";
import { type BoardSpec, boardUrl } from "../src/registry/schema.js";
import { Store } from "../src/store/index.js";
import { temporaryWorkspace } from "./workspace.js";

describe("batch discovery", () => {
  let temp: ReturnType<typeof temporaryWorkspace>;
  let store: Store;
  const progress = vi.fn();
  const run = (args: string[] = []) =>
    discover.run(args, {
      workspace: temp.workspace,
      async withStore(callback) {
        return callback(store);
      },
      progress,
    }) as Promise<Record<string, unknown>>;
  const register = (slug: string) => {
    const spec: BoardSpec = {
      ats: "recruitee",
      slug,
      company: `${slug} Example`,
    };
    store.registerBoard({ ...spec, url: boardUrl(spec), added_by: "test" });
  };
  let active = 0;
  let peak = 0;
  const feed = (missing: Set<string>) =>
    vi.fn<typeof fetch>(async (raw) => {
      const url = new URL(String(raw));
      if (url.pathname === "/robots.txt")
        return new Response(null, { status: 404 });
      const slug = url.hostname.split(".")[0] as string;
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      if (missing.has(slug)) return new Response(null, { status: 404 });
      return Response.json({
        offers: [
          {
            id: slug.charCodeAt(0),
            title: "Engineer",
            careers_url: `https://${slug}.recruitee.com/o/engineer`,
            location: "Ghent, Belgium",
            description: "<p>Build things.</p>",
          },
        ],
      });
    });

  beforeEach(() => {
    temp = temporaryWorkspace();
    store = Store.open(temp.workspace, { create: true });
    progress.mockClear();
    active = 0;
    peak = 0;
  });
  afterEach(() => {
    store.close();
    temp.cleanup();
    vi.unstubAllGlobals();
  });

  it("refreshes boards concurrently and reports failed boards without failing the batch", async () => {
    for (const slug of ["alpha", "bravo", "charlie", "delta"]) register(slug);
    vi.stubGlobal("fetch", feed(new Set(["charlie"])));
    const result = await run();
    expect(peak).toBeGreaterThan(1);
    expect(result).toMatchObject({
      results: [
        { slug: "alpha", fetched: 1, added: 1 },
        { slug: "bravo", fetched: 1, added: 1 },
        { slug: "delta", fetched: 1, added: 1 },
      ],
      failures: [
        {
          ats: "recruitee",
          slug: "charlie",
          code: "DISCOVERY",
          message: "Public feed returned HTTP 404.",
        },
      ],
      failure_summary: [
        {
          reason: "Public feed returned HTTP 404.",
          count: 1,
          boards: ["recruitee:charlie"],
        },
      ],
      skipped: 0,
      totals: {
        boards: 4,
        succeeded: 3,
        failed: 1,
        fetched: 3,
        added: 3,
        closed: 0,
      },
      elapsed_ms: expect.any(Number),
    });
    expect(progress).toHaveBeenLastCalledWith({
      command: "discover",
      done: 4,
      total: 4,
      failed: 1,
      fetched: 3,
      elapsed_ms: expect.any(Number),
    });
  });

  it("skips disabled boards until they are enabled again", async () => {
    for (const slug of ["alpha", "bravo"]) register(slug);
    store.setBoardEnabled("recruitee", "bravo", false);
    const fetchFeed = feed(new Set());
    vi.stubGlobal("fetch", fetchFeed);
    expect(await run()).toMatchObject({
      results: [{ slug: "alpha" }],
      disabled: 1,
      totals: { boards: 1 },
    });
    expect(
      fetchFeed.mock.calls.some(([url]) => String(url).includes("bravo")),
    ).toBe(false);
    await expect(
      run(["--ats", "recruitee", "--slug", "bravo"]),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("jaf boards enable recruitee bravo"),
    });
    store.setBoardEnabled("recruitee", "bravo", true);
    expect(await run()).toMatchObject({
      results: [{ slug: "alpha" }, { slug: "bravo" }],
      disabled: 0,
    });
  });

  it("fails with DISCOVERY when no board could be refreshed", async () => {
    for (const slug of ["alpha", "bravo"]) register(slug);
    vi.stubGlobal("fetch", feed(new Set(["alpha", "bravo"])));
    await expect(run()).rejects.toMatchObject({
      code: "DISCOVERY",
      message: "2 job board(s) failed.",
      details: { results: [], totals: { failed: 2 } },
    });
  });
});
