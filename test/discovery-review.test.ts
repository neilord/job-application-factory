import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { command as boards } from "../src/cli/commands/boards.js";
import { command as discover } from "../src/cli/commands/discover.js";
import { command as screen } from "../src/cli/commands/screen.js";
import { prepareWorkspace } from "../src/config/index.js";
import { fetchBoard } from "../src/discovery/adapters.js";
import { PublicHttp } from "../src/discovery/http.js";
import { type BoardSpec, boardUrl } from "../src/registry/schema.js";
import { Store } from "../src/store/index.js";
import { temporaryWorkspace } from "./workspace.js";

describe("discovery review probes", () => {
  let temp: ReturnType<typeof temporaryWorkspace>;
  let store: Store;
  const register = (spec: BoardSpec) =>
    store.registerBoard({ ...spec, url: boardUrl(spec), added_by: "test" });
  const run = (args: string[] = []) =>
    discover.run(args, {
      workspace: temp.workspace,
      async withStore(callback) {
        return callback(store);
      },
    });
  const persistedJob = (id: string) => {
    const db = new DatabaseSync(temp.workspace.db, { readOnly: true });
    try {
      return db
        .prepare("SELECT closed_at FROM jobs WHERE ats_job_id = ?")
        .get(id);
    } finally {
      db.close();
    }
  };
  beforeEach(() => {
    temp = temporaryWorkspace();
    store = Store.open(temp.workspace, { create: true });
  });
  afterEach(() => {
    store.close();
    temp.cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps a Lever posting skipped when a deletion shifts the second page", async () => {
    const [fixture] = JSON.parse(
      readFileSync(
        new URL("./fixtures/discovery/lever.json", import.meta.url),
        "utf8",
      ),
    );
    const board = register({
      ats: "lever",
      slug: "example",
      company: "Example",
    });
    const { jobs, source } = await fetchBoard(
      { ...board, ats: "lever" },
      {
        json: async () => [{ ...fixture, id: "shifted" }],
        xml: vi.fn(),
      },
    );
    store.refreshBoard(board, jobs, source);
    const original = Array.from({ length: 101 }, (_, i) => ({
      ...fixture,
      id: i === 100 ? "shifted" : String(i),
    }));
    let postings = original;
    let removeBetweenPages = true;
    const request = vi.fn<typeof fetch>(async (raw) => {
      const url = new URL(String(raw));
      if (url.pathname === "/robots.txt")
        return new Response(null, { status: 404 });
      const skip = Number(url.searchParams.get("skip"));
      const page = postings.slice(skip, skip + 100);
      if (skip === 0 && removeBetweenPages) {
        postings = postings.slice(1);
        removeBetweenPages = false;
      }
      return Response.json(page);
    });
    const http = new PublicHttp(request, 0);
    const refresh = async () => {
      const result = await fetchBoard({ ...board, ats: "lever" }, http);
      const current = store.getBoard("lever", "example");
      if (!current) throw new Error("Expected a registered board");
      return store.refreshBoard(current, result.jobs, result.source);
    };
    expect((await refresh()).closed).toBe(0);
    expect(persistedJob("shifted")).toMatchObject({ closed_at: null });
    postings = postings.filter(({ id }) => id !== "shifted");
    await refresh();
    expect(persistedJob("shifted")).toMatchObject({
      closed_at: expect.any(String),
    });
  });

  it.each([
    { status: 206 },
    { status: 200, headers: { "content-range": "items 0-0/2" } },
  ])(
    "leaves jobs and board timestamps intact on a partial response %j",
    async (init) => {
      const board = register({
        ats: "ashby",
        slug: "example",
        company: "Example",
      });
      store.refreshBoard(
        board,
        [
          {
            ats_job_id: "open",
            title: "Catalog Engineer",
            url: "https://jobs.ashbyhq.com/example/open",
            apply_url: null,
            location: null,
            work_mode: null,
            posted_at: null,
            description: null,
          },
        ],
        "test",
      );
      const before = store.getBoard("ashby", "example");
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (raw) =>
          String(raw).endsWith("/robots.txt")
            ? new Response(null, { status: 404 })
            : Response.json({ jobs: [] }, init),
        ),
      );
      await expect(run()).rejects.toMatchObject({ code: "DISCOVERY" });
      expect(persistedJob("open")).toMatchObject({ closed_at: null });
      expect(store.getBoard("ashby", "example")).toEqual(before);
    },
  );

  it.each([
    ["personio", "452", "<workzag-jobs/>"],
    [
      "teamtailor",
      "00000000-0000-4000-8000-000000000123",
      "<rss><channel><title>Example Co</title><link>https://example.teamtailor.com/jobs</link></channel></rss>",
    ],
  ] as const)(
    "closes postings only after three consecutive empty %s refreshes",
    async (ats, id, empty) => {
      register({ ats, slug: "example", company: "Example Co" });
      const populated = readFileSync(
        new URL(`./fixtures/discovery/${ats}.xml`, import.meta.url),
        "utf8",
      );
      let body = populated;
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (raw) =>
          String(raw).endsWith("/robots.txt")
            ? new Response(null, { status: 404 })
            : new Response(body, {
                headers: { "content-type": "application/xml" },
              }),
        ),
      );

      await expect(run()).resolves.toMatchObject({ results: [{ added: 1 }] });
      const refreshEmpty = (closed: number) =>
        expect(run()).resolves.toMatchObject({
          results: [{ ats, slug: "example", fetched: 0, closed }],
        });
      body = empty;
      await refreshEmpty(0);
      await refreshEmpty(0);
      body = populated;
      await expect(run()).resolves.toMatchObject({ results: [{ fetched: 1 }] });

      body = empty;
      await refreshEmpty(0);
      const before = store.getBoard(ats, "example");
      await expect(
        boards.run(["validate", ats, "example"], {
          workspace: temp.workspace,
          async withStore(callback) {
            return callback(store);
          },
        }),
      ).resolves.toMatchObject({
        results: [
          { ats, slug: "example", postings: 0, note: expect.any(String) },
        ],
        failures: [],
      });
      expect(store.getBoard(ats, "example")).toEqual(before);

      body = "<invalid>";
      await expect(run()).rejects.toMatchObject({ code: "DISCOVERY" });
      expect(store.getBoard(ats, "example")).toEqual(before);

      store.close();
      store = Store.open(temp.workspace);
      body = empty;
      await refreshEmpty(0);
      expect(persistedJob(id)).toMatchObject({ closed_at: null });
      await refreshEmpty(1);
      expect(persistedJob(id)).toMatchObject({ closed_at: expect.any(String) });
      await refreshEmpty(0);

      body = populated;
      await expect(run()).resolves.toMatchObject({
        results: [{ refreshed: 1 }],
      });
      expect(persistedJob(id)).toMatchObject({ closed_at: null });
    },
    20_000,
  );

  it("persists a sponsorship review flag without parking the job", async () => {
    prepareWorkspace(temp.workspace);
    writeFileSync(
      temp.workspace.preferences,
      readFileSync(temp.workspace.preferences, "utf8").replace(
        "fit_review: agent",
        "fit_review: off",
      ),
    );
    const board = register({
      ats: "ashby",
      slug: "example",
      company: "Example",
    });
    store.refreshBoard(
      board,
      [
        {
          ats_job_id: "flagged",
          title: "Software Engineer",
          url: "https://jobs.ashbyhq.com/example/flagged",
          apply_url: null,
          location: "Remote",
          work_mode: "remote",
          posted_at: null,
          description: "No visa sponsorship.",
        },
      ],
      "test",
    );
    await expect(
      screen.run([], {
        workspace: temp.workspace,
        async withStore(callback) {
          return callback(store);
        },
      }),
    ).resolves.toMatchObject({ screened: 1, parked: [] });
    const db = new DatabaseSync(temp.workspace.db, { readOnly: true });
    try {
      expect(db.prepare("SELECT gate, result FROM screens").all()).toEqual([
        { gate: "sponsorship", result: "flag" },
      ]);
    } finally {
      db.close();
    }
  });

  it("limits whole-board refreshes from the CLI", async () => {
    register({ ats: "ashby", slug: "alpha", company: "Alpha" });
    register({ ats: "ashby", slug: "beta", company: "Beta" });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (raw) =>
        String(raw).endsWith("/robots.txt")
          ? new Response(null, { status: 404 })
          : Response.json({ jobs: [] }),
      ),
    );
    await expect(run(["--limit", "1"])).resolves.toMatchObject({
      results: [{ slug: "alpha" }],
    });
    expect(store.getBoard("ashby", "beta")?.last_fetched_at).toBeNull();
  });
});
