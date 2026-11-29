import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { command as discover } from "../src/cli/commands/discover.js";
import { command as scout } from "../src/cli/commands/scout.js";
import { prepareWorkspace } from "../src/config/index.js";
import { PublicHttp } from "../src/discovery/http.js";
import { readStructuredPosting } from "../src/scout/posting-page.js";
import { Store } from "../src/store/index.js";
import { fakeAgents } from "./fake-agent.js";
import { temporaryWorkspace } from "./workspace.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const jobs = "https://jobs.orbit.example";
const ld = ({
  title = "Solutions Engineer",
  url = `${jobs}/engineering/solutions`,
  id = "ORB-1234",
  validThrough = "2099-12-31",
  description = "<p>Build public API integrations.</p><p>Use TypeScript.</p>",
} = {}) => `<html><head><script data-kind="job" type='application/ld+json'>
${JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", name: "Orbit" },
    {
      "@type": ["Thing", "schema:JobPosting"],
      title,
      url,
      identifier: { "@type": "PropertyValue", value: id },
      hiringOrganization: { name: "Orbit Systems GmbH" },
      jobLocation: {
        address: { addressLocality: "Berlin", addressCountry: "DE" },
      },
      jobLocationType: "TELECOMMUTE",
      applicantLocationRequirements: [{ name: "NL" }, { name: "Germany" }],
      validThrough,
      datePosted: "2026-09-21",
      description,
    },
  ],
})}</script></head><body><a href="/application/1234">Apply now</a></body></html>`;

function setup() {
  const temp = temporaryWorkspace();
  prepareWorkspace(temp.workspace);
  const agent = fakeAgents(temp.workspace.root);
  for (const [key, value] of Object.entries(agent.env)) vi.stubEnv(key, value);
  const store = Store.open(temp.workspace, { create: true });
  return {
    store,
    agent,
    context: {
      workspace: temp.workspace,
      async withStore<T>(run: (value: Store) => T | Promise<T>) {
        return run(store);
      },
    },
    close() {
      store.close();
      temp.cleanup();
    },
  };
}

function propose(urls: string[], companies: Record<string, string> = {}) {
  vi.stubEnv(
    "JAF_TEST_POSTING_SEARCH",
    JSON.stringify({
      searched: [1, 1, 999],
      candidates: urls.map((url) => ({ url, company: companies[url] ?? null })),
    }),
  );
}

it("parses graph JSON-LD, formats remote eligibility, and treats a date-only deadline as inclusive", () => {
  const html = ld({
    url: "/engineering/solutions?utm_campaign=search#detail",
    validThrough: "2099-12-31",
  });
  const page = { url: new URL(`${jobs}/engineering/solutions`), html };
  expect(
    readStructuredPosting(page, Date.parse("2099-12-31T12:00:00Z")),
  ).toMatchObject({
    state: "open",
    extraction: "json_ld",
    posting: {
      company: "Orbit Systems GmbH",
      title: "Solutions Engineer",
      url: `${jobs}/engineering/solutions`,
      apply_url: `${jobs}/application/1234`,
      description: "Build public API integrations.\n\nUse TypeScript.",
      posted_at: "2026-09-21T00:00:00.000Z",
      valid_through: "2099-12-31T23:59:59.999Z",
      work_mode: "remote",
      location: "Remote, Netherlands; Remote, Germany",
    },
  });
  expect(
    readStructuredPosting(page, Date.parse("2100-01-01T00:00:00Z")),
  ).toMatchObject({ state: "expired" });
});

it("imports through the CLI, applies the limit, rejects aggregators before robots or a redirect, and registers feed boards", async () => {
  const temp = setup();
  const good = `${jobs}/engineering/solutions`;
  const alias = `${jobs}/requisition/same-job`;
  const expired = `${jobs}/engineering/expired`;
  const mirror = `${jobs}/engineering/unsafe-redirect`;
  const routing = `${jobs}/engineering/board-redirect`;
  propose([
    `${good}?utm_source=search`,
    good,
    alias,
    expired,
    "https://nl.indeed.com/viewjob?jk=fake",
    "https://www.linkedin.com./jobs/view/fake",
    mirror,
    routing,
    "https://apply.workable.com/j/fictional-code/",
    "https://never-fetched.example/limit",
  ]);
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response(null, { status: 404 });
    if (url === good) return new Response(ld());
    if (url === alias)
      return new Response(
        ld({ url: alias, title: "Customer Solutions Engineer" }).replace(
          "/application/1234",
          "/application/other",
        ),
      );
    if (url === expired)
      return new Response(ld({ url: expired, validThrough: "2000-01-01" }));
    if (url === mirror)
      return Response.redirect("https://uk.indeed.com/viewjob?jk=fake");
    if (url === routing)
      return Response.redirect("https://jobs.ashbyhq.com/orbit/some-job");
    if (url === "https://api.ashbyhq.com/posting-api/job-board/orbit")
      return Response.json({ jobs: [], companyName: "Orbit Systems" });
    throw new Error(`Unexpected fetch ${url}`);
  });
  vi.spyOn(PublicHttp, "forWorkspace").mockImplementation(
    () => new PublicHttp(request, 0),
  );
  try {
    const result = await scout.run(
      ["--postings", "--limit", "9"],
      temp.context,
    );
    expect(result).toMatchObject({
      searched: 1,
      candidates: 9,
      fetched: 3,
      imported: 1,
      json_ld: 1,
      duplicates: 2,
      rejections: { expired: 1, aggregator: 3, feed_host: 2 },
      results: [
        { title: "Solutions Engineer", url: good, extraction: "json_ld" },
      ],
      registered_boards: [
        { board: { ats: "ashby", slug: "orbit", added_by: "scout" } },
      ],
    });
    const [{ job_id } = { job_id: 0 }] = temp.store.scoutedPostingsToCheck(100);
    expect(temp.store.getJob(job_id)).toMatchObject({
      ats: "posting-scout",
      status: "new",
      url: good,
    });
    expect(temp.store.getLatestSnapshot(job_id)).toMatchObject({
      source: "posting-scout",
    });
    const invocation = JSON.parse(readFileSync(temp.agent.log, "utf8"));
    expect(invocation.prompt).toContain("English");
    expect(invocation.prompt).toContain("Software Engineer");
    expect(invocation.prompt).toContain("geography_mode");
    expect(invocation.prompt).toContain("-site:greenhouse.io");
    expect(invocation.prompt).not.toContain("Alex Example");
    expect(invocation.args).toContain('web_search="live"');
    expect(request.mock.calls.map(([url]) => String(url))).not.toEqual(
      expect.arrayContaining([
        "https://nl.indeed.com/robots.txt",
        "https://uk.indeed.com/robots.txt",
        "https://www.linkedin.com/robots.txt",
      ]),
    );
    expect(
      request.mock.calls.every(
        ([url]) => !/indeed|linkedin|some-job|never-fetched/u.test(String(url)),
      ),
    ).toBe(true);
  } finally {
    temp.close();
  }
});

it("deduplicates existing manual and feed jobs by location fingerprint, URL and ATS ID", async () => {
  const temp = setup();
  const candidates = [
    `${jobs}/by-location`,
    `${jobs}/same-url`,
    `${jobs}/by-id`,
    `${jobs}/different-location`,
  ];
  propose(candidates);
  temp.store.addManualJobs([
    {
      company: "Orbit Systems",
      title: "Solutions Engineer",
      url: `${jobs}/manual`,
      location: "Remote, Germany; Remote, Netherlands",
      description: "Build integrations.",
    },
    {
      company: "A Fictional Employer",
      title: "Manual Job",
      url: `${jobs}/same-url/?utm_source=old`,
      description: "Build software.",
    },
  ]);
  temp.store.addJob({
    board: {
      ats: "greenhouse",
      slug: "orbit",
      company: "Orbit Systems",
      url: "https://job-boards.greenhouse.io/orbit",
    },
    job: {
      ats_job_id: "4321",
      title: "A different title",
      url: `${jobs}/landing`,
    },
  });
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response(null, { status: 404 });
    if (url.endsWith("/by-id"))
      return new Response(
        ld({
          url: `${url}?gh_jid=4321`,
          title: "Platform Engineer",
          id: "ANOTHER",
        }),
      );
    const html = ld({ url, id: url });
    return new Response(
      url.endsWith("/different-location") ? html.replace('"NL"', '"FR"') : html,
    );
  });
  vi.spyOn(PublicHttp, "forWorkspace").mockImplementation(
    () => new PublicHttp(request, 0),
  );
  try {
    await expect(
      scout.run(["--postings"], temp.context),
    ).resolves.toMatchObject({
      candidates: 4,
      fetched: 4,
      imported: 1,
      duplicates: 3,
      results: [{ url: `${jobs}/different-location` }],
    });
  } finally {
    temp.close();
  }
});

it("uses bounded tool-free agent extraction and refreshes without closing on failed requests", async () => {
  const temp = setup();
  const good = `${jobs}/engineering/solutions`;
  const gone = `${jobs}/engineering/platform`;
  const expired = `${jobs}/engineering/site-reliability`;
  const blocked = `${jobs}/engineering/blocked`;
  const fallback = "https://apply.cloud.example/opening/123";
  propose([good, gone, expired, blocked, fallback]);
  vi.stubEnv(
    "JAF_TEST_POSTING_EXTRACTION",
    JSON.stringify({
      pages: [
        {
          index: 4,
          status: "open",
          company: "Fictional Cloud",
          title: "Full Stack Engineer",
          location: "Dublin, Ireland",
          work_mode: "hybrid",
          date_posted: null,
          valid_through: null,
          posting_id: "cloud-123",
          description_start: "Implement APIs.",
          description_end: "Write tests.",
          closure_evidence: null,
          valid_through_evidence: null,
        },
      ],
    }),
  );
  let refreshing = false;
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response(null, { status: 404 });
    if (url === fallback)
      return new Response(
        "<p>Full Stack Engineer</p><p>Implement APIs. Write tests.</p>",
      );
    if (url === good)
      return new Response(
        ld(refreshing ? { description: "Build services in Rust." } : {}),
      );
    if (url === gone && refreshing) return new Response(null, { status: 410 });
    const title = url.split("/").at(-1);
    if (url === blocked && refreshing)
      return new Response(null, { status: 403 });
    return new Response(
      ld({
        url,
        title,
        id: url,
        ...(url === expired && refreshing
          ? { validThrough: "2000-01-01" }
          : {}),
      })
        .replace('href="/application/1234"', 'href="/other"')
        .replace("Apply now", "Learn more"),
    );
  });
  vi.spyOn(PublicHttp, "forWorkspace").mockImplementation(
    () => new PublicHttp(request, 0),
  );
  try {
    await expect(
      scout.run(["--postings"], temp.context),
    ).resolves.toMatchObject({ imported: 5, json_ld: 4 });
    const calls = readFileSync(temp.agent.log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(calls[1].args).toContain('web_search="disabled"');
    expect(calls[1].prompt).toContain("Implement APIs.");
    const tracked = temp.store.scoutedPostingsToCheck(10);
    const ref = (url: string) => {
      const found = tracked.find((entry) => entry.url === url);
      if (!found) throw new Error(`Missing posting ${url}`);
      return found;
    };
    temp.store.screenJobs(() => ({
      findings: [{ gate: "fixture", result: "pass", evidence: "Fictional" }],
    }));
    expect(temp.store.getJob(ref(good).job_id)?.status).toBe("screened");
    refreshing = true;
    await expect(
      discover.run(["--postings"], temp.context),
    ).resolves.toMatchObject({
      refreshed: 5,
      updated: 1,
      closed: 2,
      unchanged: 1,
      failed: 1,
      failures: [{ url: blocked, reason: "fetch_failed" }],
    });
    expect(temp.store.getLatestSnapshot(ref(good).job_id)?.description).toBe(
      "Build services in Rust.",
    );
    expect(temp.store.getJob(ref(good).job_id)?.status).toBe("new");
    expect(temp.store.getJob(ref(gone).job_id)?.closed_at).toBeTruthy();
    expect(temp.store.getJob(ref(expired).job_id)?.closed_at).toBeTruthy();
    expect(temp.store.getJob(ref(blocked).job_id)?.closed_at).toBeNull();
    expect(() =>
      temp.store.checkScoutedPosting(ref(good), { state: "closed" }),
    ).toThrow("changed during refresh");
  } finally {
    temp.close();
  }
});
