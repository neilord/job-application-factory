import { readFileSync, statSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { command as boards } from "../src/cli/commands/boards.js";
import { command as discover } from "../src/cli/commands/discover.js";
import { PublicHttp } from "../src/discovery/http.js";
import { JafError } from "../src/errors.js";
import {
  buildRegistry,
  companyFromSlug,
  parseBlocklist,
  parseDataset,
  summarizePostings,
} from "../src/registry/build.js";
import { boardUrl, registeredSpec } from "../src/registry/schema.js";
import {
  filterRegistry,
  loadRegistry,
  parseCountryList,
  type RegistryEntry,
  registryFileSchema,
  shippedRegistryPath,
} from "../src/registry/shipped.js";
import { Store } from "../src/store/index.js";
import type { DiscoveredJob } from "../src/store/types.js";
import { temporaryWorkspace } from "./workspace.js";

const source = {
  url: "https://example.test/ats-directory",
  commit: "0123456789abcdef0123456789abcdef01234567",
  license: "CC0-1.0",
};

const entry = (overrides: Partial<RegistryEntry> = {}): RegistryEntry => ({
  ats: "greenhouse",
  slug: "example",
  company: "Example",
  postings: 3,
  countries: ["BE"],
  remote: false,
  ...overrides,
});

const file = (boards: unknown[]) => ({
  version: 1,
  source,
  builtAt: "2026-01-02T03:04:05.000Z",
  boards,
});

describe("registry schema", () => {
  it("accepts canonical boards", () => {
    expect(
      registryFileSchema.safeParse(
        file([entry(), entry({ ats: "lever", slug: "example", region: "eu" })]),
      ).success,
    ).toBe(true);
  });

  it.each([
    ["an uppercase slug", { slug: "Example" }],
    ["an unsupported ATS", { ats: "workable" }],
    ["a region outside Lever", { region: "eu" }],
    ["an empty board", { postings: 0 }],
    ["a country name", { countries: ["Belgium"] }],
    ["an unknown country code", { countries: ["XX"] }],
    ["more than ten countries", { countries: Array(11).fill("BE") }],
    ["a missing remote flag", { remote: undefined }],
    ["an unknown field", { extra: true }],
    ["an empty company", { company: " " }],
  ])("rejects %s", (_, overrides) => {
    expect(
      registryFileSchema.safeParse(file([{ ...entry(), ...overrides }]))
        .success,
    ).toBe(false);
  });

  it("rejects duplicate boards and other licenses", () => {
    expect(registryFileSchema.safeParse(file([entry(), entry()])).success).toBe(
      false,
    );
    expect(
      registryFileSchema.safeParse({
        ...file([entry()]),
        source: { ...source, license: "MIT" },
      }).success,
    ).toBe(false);
  });

  it("ships a valid registry of over a thousand live boards", () => {
    const registry = loadRegistry();
    expect(registry.source).toMatchObject({
      url: "https://github.com/moonie0201/ats-directory",
      commit: expect.stringMatching(/^[0-9a-f]{40}$/u),
      license: "CC0-1.0",
    });
    expect(registry.boards.length).toBeGreaterThan(1000);
    expect(statSync(shippedRegistryPath).size).toBeLessThan(2 * 1024 * 1024);
  });
});

describe("registry filters", () => {
  const registry = [
    entry({ slug: "be", countries: ["BE", "NL"] }),
    entry({ slug: "us", countries: ["US"] }),
    entry({ slug: "anywhere", countries: [], remote: true }),
  ];
  const slugs = (filter: Parameters<typeof filterRegistry>[1]) =>
    filterRegistry(registry, filter).map(({ slug }) => slug);

  it("keeps every board without a filter", () => {
    expect(slugs({})).toEqual(["be", "us", "anywhere"]);
  });

  it("matches boards with postings in any listed country", () => {
    expect(slugs({ countries: ["NL", "FR"] })).toEqual(["be"]);
  });

  it("matches remote boards, and either criterion when both are given", () => {
    expect(slugs({ remote: true })).toEqual(["anywhere"]);
    expect(slugs({ countries: ["US"], remote: true })).toEqual([
      "us",
      "anywhere",
    ]);
  });

  it("parses country lists strictly", () => {
    expect(parseCountryList(" be, NL,be ")).toEqual(["BE", "NL"]);
    expect(() => parseCountryList("Belgium")).toThrow(JafError);
    expect(() => parseCountryList(",")).toThrow(JafError);
  });
});

describe("registry builder", () => {
  const row = (fields: Record<string, unknown>) =>
    JSON.stringify({
      site: null,
      region: null,
      name: null,
      domain: null,
      status: "ok",
      ...fields,
    });

  it("keeps supported live rows and normalizes them to board specs", () => {
    const jsonl = [
      row({ provider: "greenhouse", slug: "Acme", name: "Acme Example" }),
      row({ provider: "greenhouse", slug: "acme" }),
      row({ provider: "lever", slug: "eurocorp", region: "eu" }),
      row({ provider: "ashby", slug: "gone", status: "dead" }),
      row({ provider: "lever", slug: "maybe", status: "unconfirmed" }),
      row({ provider: "rippling", slug: "other" }),
      row({ provider: "ashby", slug: "Blocked" }),
      row({ provider: "recruitee", slug: "not_a_dns_label" }),
      "",
    ].join("\n");
    const { candidates, skipped } = parseDataset(
      jsonl,
      "# comment\nashby:blocked\n",
    );
    expect(candidates).toEqual([
      {
        spec: { ats: "greenhouse", slug: "acme", company: "Acme Example" },
        name: "Acme Example",
      },
      {
        spec: {
          ats: "lever",
          slug: "eurocorp",
          company: "eurocorp",
          region: "eu",
        },
        name: null,
      },
    ]);
    expect(skipped).toEqual({
      provider: 1,
      status: 2,
      blocklisted: 1,
      invalid: 1,
      duplicate: 1,
    });
    expect(parseBlocklist("Lever:Foo # why\n\nnot a pair")).toEqual(
      new Set(["lever:foo"]),
    );
  });

  it("summarizes countries by frequency and spots remote postings", () => {
    const job = (location: string | null, work_mode = null): DiscoveredJob => ({
      ats_job_id: String(Math.random()),
      title: "Engineer",
      url: "https://example.test/job",
      apply_url: "https://example.test/job",
      location,
      work_mode,
      posted_at: null,
      description: null,
    });
    expect(
      summarizePostings([
        job("Brussels, Belgium"),
        job("Amsterdam, Netherlands; Antwerp, Belgium"),
        job("EMEA"),
        job(null),
      ]),
    ).toEqual({ postings: 4, countries: ["BE", "NL"], remote: false });
    expect(summarizePostings([job("Remote - Europe")]).remote).toBe(true);
    expect(
      summarizePostings([job("Paris, France", "remote" as never)]).remote,
    ).toBe(true);
  });

  it("probes boards, drops empty or failing ones, and resolves employer names", async () => {
    const greenhouseJob = (id: number, location: string) => ({
      id,
      internal_job_id: id,
      title: "Engineer",
      location: { name: location },
      absolute_url: `https://example.test/jobs/${id}`,
      first_published: "2026-01-02T00:00:00Z",
      content: "<p>Build things.</p>",
    });
    const feeds: Record<string, unknown> = {
      "https://boards-api.greenhouse.io/v1/boards/named/jobs?content=true": {
        meta: { total: 1 },
        jobs: [greenhouseJob(1, "Brussels, Belgium")],
      },
      "https://boards-api.greenhouse.io/v1/boards/meta/jobs?content=true": {
        meta: { total: 2 },
        jobs: [
          greenhouseJob(2, "Remote, Netherlands"),
          greenhouseJob(3, "Amsterdam, Netherlands"),
        ],
      },
      "https://boards-api.greenhouse.io/v1/boards/meta": {
        name: "Meta Example",
      },
      "https://boards-api.greenhouse.io/v1/boards/empty/jobs?content=true": {
        meta: { total: 0 },
        jobs: [],
      },
      "https://example-recruitee.recruitee.com/api/offers/": {
        offers: [
          {
            id: 9,
            title: "Engineer",
            company_name: "Recruitee Example BV",
            careers_url: "https://example-recruitee.recruitee.com/o/engineer",
            location: "Ghent, Belgium",
            description: "<p>Build things.</p>",
          },
        ],
      },
      "https://api.ashbyhq.com/posting-api/job-board/sam-labs": {
        jobs: [
          {
            id: "a1",
            title: "Engineer",
            jobUrl: "https://jobs.ashbyhq.com/sam-labs/a1",
            location: "Berlin, Germany",
          },
        ],
      },
    };
    const http = {
      xml: vi.fn(),
      async json(url: URL | string) {
        const body = feeds[String(url)];
        if (body === undefined)
          throw new JafError("DISCOVERY", "Public feed returned HTTP 404.");
        return body;
      },
      async html(): Promise<string> {
        throw new JafError("DISCOVERY", "robots.txt disallows /sam-labs.");
      },
    };
    const spec = (ats: string, slug: string, name: string | null = null) => ({
      spec: { ats, slug, company: name ?? slug } as never,
      name,
    });
    const { file, report } = await buildRegistry({
      candidates: [
        spec("greenhouse", "named", "Named Example"),
        spec("greenhouse", "meta"),
        spec("greenhouse", "empty"),
        spec("greenhouse", "missing"),
        spec("recruitee", "example-recruitee", "Dataset Name"),
        spec("ashby", "sam-labs"),
      ],
      source: source as never,
      http,
      now: new Date("2026-01-02T03:04:05Z"),
    });
    expect(file.builtAt).toBe("2026-01-02T03:04:05.000Z");
    expect(file.boards).toEqual([
      {
        ats: "ashby",
        slug: "sam-labs",
        company: "Sam Labs",
        postings: 1,
        countries: ["DE"],
        remote: false,
      },
      {
        ats: "greenhouse",
        slug: "meta",
        company: "Meta Example",
        postings: 2,
        countries: ["NL"],
        remote: true,
      },
      {
        ats: "greenhouse",
        slug: "named",
        company: "Named Example",
        postings: 1,
        countries: ["BE"],
        remote: false,
      },
      {
        ats: "recruitee",
        slug: "example-recruitee",
        company: "Recruitee Example BV",
        postings: 1,
        countries: ["BE"],
        remote: false,
      },
    ]);
    expect(report).toMatchObject({
      candidates: 6,
      kept: 4,
      empty: 1,
      failed: 1,
      postings: 5,
      names: { feed: 1, dataset: 1, provider: 1, slug: 1 },
    });
    expect(companyFromSlug("alex_example-labs")).toBe("Alex Example Labs");
  });
});

it.each([
  [
    ["https://example.teamtailor.com/jobs?location=Tokyo"],
    "teamtailor",
    "https://example.teamtailor.com/",
    "jobs.rss",
  ],
  [
    ["personio", "https://example.jobs.personio.com/job/452"],
    "personio",
    "https://example.jobs.personio.com/",
    "xml?language=en",
  ],
] as const)(
  "registers and refreshes hosted XML boards from %j",
  async (args, ats, url, feed) => {
    const temp = temporaryWorkspace();
    const store = Store.open(temp.workspace, { create: true });
    const context = {
      workspace: temp.workspace,
      async withStore<T>(callback: (store: Store) => T | Promise<T>) {
        return callback(store);
      },
    };
    const fixture = readFileSync(
      new URL(`./fixtures/discovery/${ats}.xml`, import.meta.url),
      "utf8",
    );
    let feedBody = fixture;
    const request = vi.fn<typeof fetch>(async (raw) =>
      String(raw).endsWith("/robots.txt")
        ? new Response("User-agent: *\nDisallow: /job/")
        : new Response(feedBody),
    );
    const stub = vi
      .spyOn(PublicHttp, "forWorkspace")
      .mockImplementation(() => new PublicHttp(request, 0));
    try {
      await expect(
        boards.run(["add", ...args, "--company", "Example Co"], context),
      ).resolves.toMatchObject({
        board: { ats, slug: "example", url },
        postings: 1,
      });
      const board = store.getBoard(ats, "example");
      expect(board && registeredSpec(board)).toMatchObject({
        ats,
        slug: "example",
        ...(ats === "personio" ? { region: "com" } : {}),
      });
      const refresh = () =>
        discover.run(["--ats", ats, "--slug", "example"], context);
      await expect(refresh()).resolves.toMatchObject({
        results: [{ fetched: 1, added: 1, snapshots: 1 }],
      });
      feedBody = fixture.slice(0, -20);
      await expect(refresh()).rejects.toMatchObject({ code: "DISCOVERY" });
      feedBody = fixture;
      await expect(refresh()).resolves.toMatchObject({
        results: [{ refreshed: 1, closed: 0, snapshots: 0 }],
      });
      expect(request.mock.calls.map(([url]) => String(url))).toContain(
        new URL(feed, url).href,
      );
    } finally {
      stub.mockRestore();
      store.close();
      temp.cleanup();
    }
  },
);

describe("boards import registry", () => {
  let temp: ReturnType<typeof temporaryWorkspace>;
  let store: Store;
  const run = (args: string[]) =>
    boards.run(["import", ...args], {
      workspace: temp.workspace,
      async withStore(callback) {
        return callback(store);
      },
    }) as Promise<Record<string, unknown>>;

  beforeEach(() => {
    temp = temporaryWorkspace();
    store = Store.open(temp.workspace, { create: true });
  });
  afterEach(() => {
    store.close();
    temp.cleanup();
  });

  it("registers every shipped board once, without network access", async () => {
    const registry = loadRegistry();
    const first = await run(["registry"]);
    expect(first).toMatchObject({
      source: registry.source,
      available: registry.boards.length,
      matched: registry.boards.length,
      added: registry.boards.length,
      existing: 0,
      conflicts: [],
    });
    const listed = store.listBoards();
    expect(listed).toHaveLength(registry.boards.length);
    expect(new Set(listed.map(({ added_by }) => added_by))).toEqual(
      new Set(["registry"]),
    );
    const sample = registry.boards[0] as RegistryEntry;
    expect(store.getBoard(sample.ats, sample.slug)).toMatchObject({
      company: sample.company,
      url: boardUrl(sample),
    });

    expect(await run(["registry"])).toMatchObject({
      added: 0,
      existing: registry.boards.length,
      conflicts: [],
    });
    expect(store.listBoards()).toHaveLength(registry.boards.length);
  });

  it("skips a board registered to another employer and reports the conflict", async () => {
    const sample = loadRegistry().boards[0] as RegistryEntry;
    store.registerBoard({
      ats: sample.ats,
      slug: sample.slug,
      company: "Alex Example Holdings",
      url: boardUrl({ ...sample, company: "Alex Example Holdings" }),
      added_by: "test",
    });
    const result = await run(["registry"]);
    expect(result.conflicts).toEqual([
      { ats: sample.ats, slug: sample.slug, company: "Alex Example Holdings" },
    ]);
    expect(store.getBoard(sample.ats, sample.slug)?.company).toBe(
      "Alex Example Holdings",
    );
  });

  it("imports only boards matching the country and remote filters", async () => {
    const registry = loadRegistry();
    const expected = filterRegistry(registry.boards, { countries: ["NL"] });
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(registry.boards.length);
    expect(await run(["registry", "--countries", "nl"])).toMatchObject({
      matched: expected.length,
      added: expected.length,
      filter: { countries: ["NL"] },
    });
    const remote = filterRegistry(registry.boards, {
      countries: ["NL"],
      remote: true,
    });
    expect(
      await run(["registry", "--countries", "NL", "--remote"]),
    ).toMatchObject({
      matched: remote.length,
      added: remote.length - expected.length,
      existing: expected.length,
    });
  });

  it("rejects filters on a board pack and invalid country codes", async () => {
    await expect(run(["example", "--remote"])).rejects.toMatchObject({
      code: "USAGE",
    });
    await expect(
      run(["registry", "--countries", "Netherlands"]),
    ).rejects.toMatchObject({ code: "USAGE" });
    expect(store.listBoards()).toEqual([]);
  });
});
