import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { fetchBoard, greenhouseApplyUrl } from "../src/discovery/adapters.js";
import { robotsPolicy } from "../src/discovery/robots.js";
import { locationCountries } from "../src/geography/index.js";
import { type Ats, boardSchema } from "../src/registry/schema.js";
import { parseProposals } from "../src/scout/index.js";

function fixture(ats: Ats): unknown {
  return JSON.parse(
    readFileSync(
      new URL(`./fixtures/discovery/${ats}.json`, import.meta.url),
      "utf8",
    ),
  );
}

const spec = (ats: Ats) =>
  boardSchema.parse({ ats, slug: "example", company: "Example" });

describe("ATS adapters", () => {
  it.each([
    [
      "ashby",
      "ashby-id",
      "hybrid",
      "Tokyo, Japan; Osaka, Japan; Example City, Australia",
      ["JP", "AU"],
      "Maintain the catalog.",
      "jobs.ashbyhq.com/example/ashby-id",
    ],
    [
      "greenhouse",
      "152",
      null,
      "Tokyo, Japan; Example City, Canada",
      ["JP", "CA"],
      "Maintain the catalog & its index.",
      "example.com/jobs?gh_jid=152",
    ],
    [
      "lever",
      "lever-id",
      "remote",
      "Tokyo, Japan; Osaka; Example City, Spain",
      ["JP", "ES"],
      "Index maintenance",
      "jobs.lever.co/example/lever-id",
    ],
    [
      "recruitee",
      "305",
      "remote",
      "Tokyo, Japan; Example City, Portugal",
      ["JP", "PT"],
      "Index maintenance",
      "example.recruitee.com/o/catalog-engineer",
    ],
    [
      "workable",
      "CATALOG22",
      "onsite",
      "Tokyo, Japan; Example City, New Zealand",
      ["JP", "NZ"],
      "Maintain the catalog.",
      "apply.workable.com/example/j/CATALOG22/",
    ],
  ] as const)(
    "normalizes %s postings",
    async (ats, id, mode, location, countries, description, url) => {
      const { jobs, source } = await fetchBoard(spec(ats), {
        json: async () => fixture(ats),
      });
      if (ats === "workable")
        expect(source).toBe(
          "https://www.workable.com/api/accounts/example?details=true",
        );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        ats_job_id: id,
        title: "Catalog Engineer",
        work_mode: mode,
        location,
        url: `https://${url}`,
        posted_at: "2026-01-02T00:00:00.000Z",
      });
      expect(jobs[0]?.description).toContain(description);
      expect(locationCountries(jobs[0]?.location ?? "")).toEqual(countries);
    },
  );

  it.each([
    [
      "an employer careers site",
      "https://example.com/careers/job?gh_jid=152&gh_src=feed",
      "https://example.com/careers/job?gh_jid=152",
      "https://job-boards.greenhouse.io/embed/job_app?for=example&token=152",
    ],
    [
      "Greenhouse's hosted board",
      "https://job-boards.greenhouse.io/example/jobs/152",
      "https://job-boards.greenhouse.io/example/jobs/152",
      "https://job-boards.greenhouse.io/embed/job_app?for=example&token=152",
    ],
    [
      "the legacy board host",
      "https://boards.greenhouse.io/example/jobs/152?gh_jid=152",
      "https://boards.greenhouse.io/example/jobs/152?gh_jid=152",
      "https://job-boards.greenhouse.io/embed/job_app?for=example&token=152",
    ],
    [
      "an EU-hosted board",
      "https://job-boards.eu.greenhouse.io/example/jobs/152",
      "https://job-boards.eu.greenhouse.io/example/jobs/152",
      "https://job-boards.eu.greenhouse.io/embed/job_app?for=example&token=152",
    ],
  ])(
    "applies to Greenhouse postings on %s through the hosted form",
    async (_, absolute, url, apply) => {
      const payload = fixture("greenhouse") as {
        jobs: Record<string, unknown>[];
      };
      const { jobs } = await fetchBoard(spec("greenhouse"), {
        json: async () => ({
          jobs: [{ ...payload.jobs[0], absolute_url: absolute }],
        }),
      });
      expect(jobs[0]).toMatchObject({ url, apply_url: apply });
    },
  );

  it("builds the Greenhouse form URL from the board slug and numeric ID", () => {
    expect(greenhouseApplyUrl("example-co", "4401", null)).toBe(
      "https://job-boards.greenhouse.io/embed/job_app?for=example-co&token=4401",
    );
    expect(greenhouseApplyUrl("example", 4401, "not a url")).toBe(
      "https://job-boards.greenhouse.io/embed/job_app?for=example&token=4401",
    );
    // Only Greenhouse's own EU hosts select the EU form host.
    expect(
      greenhouseApplyUrl(
        "example",
        1,
        "https://example.eu.greenhouse.io.test/",
      ),
    ).toBe(
      "https://job-boards.greenhouse.io/embed/job_app?for=example&token=1",
    );
    for (const id of ["abc", "1&for=other", "", -3, 1.5, null])
      expect(greenhouseApplyUrl("example", id, null)).toBeNull();
  });

  it("finishes Lever pagination on the regional host", async () => {
    const posting = (fixture("lever") as Record<string, unknown>[])[0];
    const json = vi.fn(async (url: URL) =>
      url.searchParams.get("skip") === "0"
        ? Array.from({ length: 100 }, (_, index) => ({
            ...posting,
            id: String(index),
          }))
        : [{ ...posting, id: "100" }],
    );
    const { jobs } = await fetchBoard(
      { ...spec("lever"), region: "eu" },
      { json },
    );
    expect(jobs).toHaveLength(101);
    expect(
      json.mock.calls.map(([url]) => [
        url.hostname,
        url.searchParams.get("skip"),
      ]),
    ).toEqual([
      ["api.eu.lever.co", "0"],
      ["api.eu.lever.co", "100"],
      ["api.eu.lever.co", "0"],
      ["api.eu.lever.co", "100"],
    ]);
  });

  it("uses the provider country code over a subdivision-shaped location label", async () => {
    const payload = fixture("workable") as { jobs: Record<string, unknown>[] };
    const { jobs } = await fetchBoard(spec("workable"), {
      json: async () => ({
        jobs: [
          {
            ...payload.jobs[0],
            locations: [],
            location: { location_str: "Example City, CA", country_code: "CA" },
          },
        ],
      }),
    });
    expect(jobs[0]?.location).toBe("Example City, CA, Canada");
  });

  it("uses the structured country when the display label is a conflicting country", async () => {
    const payload = fixture("workable") as { jobs: Record<string, unknown>[] };
    const { jobs } = await fetchBoard(spec("workable"), {
      json: async () => ({
        jobs: [
          {
            ...payload.jobs[0],
            locations: [],
            location: { location_str: "CA", country_code: "US" },
          },
        ],
      }),
    });
    expect(jobs[0]?.location).toBe("United States");
  });

  it("rejects incomplete feeds and unsafe posting URLs", async () => {
    await expect(
      fetchBoard(spec("greenhouse"), {
        json: async () => ({ jobs: [], meta: { total: 1 } }),
      }),
    ).rejects.toThrow("incomplete");
    await expect(
      fetchBoard(spec("greenhouse"), {
        json: async () => ({
          jobs: [
            {
              id: 1,
              title: "Catalog Engineer",
              absolute_url: "javascript:alert(1)",
            },
          ],
        }),
      }),
    ).rejects.toThrow("valid ID, title, or URL");
  });
});

describe("public HTTP policy", () => {
  it("uses specific groups, longest rules, wildcard and end anchors", () => {
    const robots = `User-agent: *
Disallow: /
User-agent: JobApplicationFactory
Crawl-delay: 2
Disallow: /api/*
Allow: /api/%6Aobs?mode=json$
User-agent: JobApplicationFactory
Disallow: /private`;
    const url = new URL("https://example.test/api/jobs?mode=json");
    expect(robotsPolicy(robots, url, "JobApplicationFactory")).toEqual({
      allowed: true,
      delay: 2000,
    });
    expect(
      robotsPolicy(
        robots,
        new URL("/api/jobs?mode=json&x=1", url),
        "JobApplicationFactory",
      ).allowed,
    ).toBe(false);
    expect(
      robotsPolicy(robots, new URL("/private", url), "JobApplicationFactory")
        .allowed,
    ).toBe(false);
    expect(robotsPolicy(robots, url, "AnotherCrawler").allowed).toBe(false);
  });
});

it("accepts only distinct well-formed scout candidates with HTTPS evidence", () => {
  const valid = {
    ...spec("ashby"),
    region: null,
    evidence_url: "https://example.com/careers",
  };
  const output = JSON.stringify({
    boards: [
      { ...valid, slug: ".." },
      { ...valid, evidence_url: "http://example.com/careers" },
      valid,
      valid,
      { ...valid, ats: "lever", region: "eu" },
    ],
  });
  expect(parseProposals(output, 2)).toEqual([
    { spec: spec("ashby"), evidence_url: valid.evidence_url },
    {
      spec: { ...spec("lever"), region: "eu" },
      evidence_url: valid.evidence_url,
    },
  ]);
});
