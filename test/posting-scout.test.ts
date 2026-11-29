import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { command as discover } from "../src/cli/commands/discover.js";
import { command as scout } from "../src/cli/commands/scout.js";
import { prepareWorkspace } from "../src/config/index.js";
import { PublicHttp } from "../src/discovery/http.js";
import { canonicalJobUrl } from "../src/discovery/posting-url.js";
import { postingGeography } from "../src/geography/index.js";
import {
  readAgentPosting,
  readStructuredPosting,
  visiblePostingText,
} from "../src/scout/posting-page.js";
import { Store } from "../src/store/index.js";
import { fakeAgents } from "./fake-agent.js";
import { seedLegacyDatabase, temporaryWorkspace } from "./workspace.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const jobs = "https://jobs.orbit.example";
const ld = ({
  title = "Solutions Engineer",
  company = "Orbit Systems GmbH",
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
      hiringOrganization: { name: company },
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

const agentPosting = {
  index: 0,
  status: "open",
  company: "Fictional Cloud",
  title: "Full Stack Engineer",
  location: "Dublin, Ireland",
  work_mode: "hybrid",
  date_posted: null,
  valid_through: null,
  posting_id: null,
  description_start: "Implement APIs.",
  description_end: "Write tests.",
  closure_evidence: null,
  valid_through_evidence: null,
} as const;

const agentBody =
  "<h1>Full Stack Engineer</h1><p>Fictional Cloud</p>" +
  "<p>Dublin, Ireland</p><p>Implement APIs. Write tests.</p>";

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
    JSON.stringify({ pages: [{ ...agentPosting, index: 4 }] }),
  );
  let refreshing = false;
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response(null, { status: 404 });
    if (url === fallback) return new Response(agentBody);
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
      closed: 1,
      unchanged: 2,
      failed: 1,
      failures: [{ url: blocked, reason: "fetch_failed" }],
    });
    expect(temp.store.getLatestSnapshot(ref(good).job_id)?.description).toBe(
      "Build services in Rust.",
    );
    expect(temp.store.getJob(ref(good).job_id)?.status).toBe("new");
    expect(temp.store.getJob(ref(gone).job_id)?.closed_at).toBeNull();
    expect(temp.store.getJob(ref(expired).job_id)?.closed_at).toBeTruthy();
    expect(temp.store.getJob(ref(blocked).job_id)?.closed_at).toBeNull();
    expect(() =>
      temp.store.checkScoutedPosting(ref(good), { state: "expired" }),
    ).toThrow("changed during refresh");
  } finally {
    temp.close();
  }
});

it("keeps a first removal strike across sessions and requires HTTP observations at least 24 hours apart", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.parse("2026-10-01T00:00:00Z");
  const hour = 60 * 60 * 1000;
  vi.setSystemTime(start);
  const temp = setup();
  const url = `${jobs}/engineering/full-stack`;
  propose([url]);
  let body = agentBody;
  let status = 200;
  const request = vi.fn<typeof fetch>(async (input) =>
    String(input).endsWith("/robots.txt")
      ? new Response(null, { status: 404 })
      : new Response(status === 200 ? body : null, { status }),
  );
  vi.spyOn(PublicHttp, "forWorkspace").mockImplementation(
    () => new PublicHttp(request, 0),
  );
  const agent = (posting: object) =>
    vi.stubEnv(
      "JAF_TEST_POSTING_EXTRACTION",
      JSON.stringify({ pages: [posting] }),
    );
  agent(agentPosting);
  let reopened: Store | undefined;
  try {
    await expect(
      scout.run(["--postings"], temp.context),
    ).resolves.toMatchObject({
      imported: 1,
    });
    const [job] = temp.store.scoutedPostingsToCheck(1);
    if (!job) throw new Error("Missing imported job.");

    body += "<p>Applications close on September 30, 2026.</p>";
    agent({
      ...agentPosting,
      valid_through: "2026-09-30",
      valid_through_evidence: "Applications close on September 30, 2026.",
    });
    const refresh = (at: number, closed = 0, store = temp.store) => {
      vi.setSystemTime(start + at);
      return expect(
        discover.run(["--postings"], {
          ...temp.context,
          async withStore(run) {
            return run(store);
          },
        }),
      ).resolves.toMatchObject({ refreshed: 1, closed, failed: 0 });
    };
    await refresh(0);

    body = "<p>This position has been closed.</p>";
    agent({
      ...agentPosting,
      status: "gone",
      closure_evidence: "This position has been closed.",
    });
    await refresh(hour);
    await refresh(25 * hour);
    expect(temp.store.scoutedPostingsToCheck(1)).toMatchObject([
      {
        first_gone_at: new Date(start + hour).toISOString(),
        first_http_gone_at: null,
      },
    ]);

    status = 410;
    await refresh(26 * hour);
    reopened = Store.open(temp.context.workspace);
    expect(reopened.scoutedPostingsToCheck(1)).toMatchObject([
      {
        first_gone_at: new Date(start + hour).toISOString(),
        first_http_gone_at: new Date(start + 26 * hour).toISOString(),
      },
    ]);
    status = 404;
    await refresh(50 * hour - 1, 0, reopened);

    status = 200;
    body = agentBody;
    agent(agentPosting);
    await refresh(50 * hour, 0, reopened);
    expect(reopened.scoutedPostingsToCheck(1)).toMatchObject([
      {
        first_gone_at: null,
        first_http_gone_at: null,
      },
    ]);

    status = 404;
    await refresh(51 * hour, 0, reopened);
    await refresh(75 * hour - 1, 0, reopened);
    status = 410;
    await refresh(75 * hour, 1, reopened);
    expect(reopened.getJob(job.job_id)?.closed_at).toBe(
      new Date(start + 75 * hour).toISOString(),
    );
  } finally {
    reopened?.close();
    temp.close();
  }
});

it("finds a valid canonical link after a large run of malformed link tags within one second", () => {
  const url = new URL(`${jobs}/opening/requested`);
  const html =
    ld({ url: "" }) + '<link rel="alternate" href="/feed"\n'.repeat(30_000);
  const start = performance.now();
  const malformed = readStructuredPosting({ url, html });
  const recovered = readStructuredPosting({
    url,
    html: `${html}<link href="/opening/canonical" rel="alternate canonical">`,
  });
  expect(performance.now() - start).toBeLessThan(1000);
  expect(malformed).toMatchObject({ posting: { url: url.href } });
  expect(recovered).toMatchObject({
    posting: { url: `${jobs}/opening/canonical` },
  });
});

it("grounds agent titles and companies in page text or the title tag and drops unsupported locations", () => {
  const page = {
    url: new URL(`${jobs}/opening/fictional`),
    html:
      "<title>Full&nbsp;Stack Engineer | Fictional &amp; Cloud</title>" +
      "<p>Dublin, Ireland</p><p>Implement APIs. Write tests.</p>",
  };
  const visible = visiblePostingText(page.html);
  const extract = (
    overrides: Partial<Parameters<typeof readAgentPosting>[2]>,
  ) =>
    readAgentPosting(page, visible, {
      ...agentPosting,
      title: "Full   Stack Engineer",
      company: "Fictional &amp;amp; Cloud",
      ...overrides,
    });
  expect(
    extract({ location: "Dublin, Ireland; Toronto, Canada" }),
  ).toMatchObject({
    state: "open",
    posting: {
      title: "Full Stack Engineer",
      company: "Fictional & Cloud",
      location: "Dublin, Ireland",
    },
  });
  expect(extract({ location: "Dublin, Germany" })).toMatchObject({
    posting: { location: null },
  });
  expect(extract({ title: "Principal Engineer" })).toEqual({
    state: "extraction_failed",
  });
  expect(extract({ company: "Invented Cloud" })).toEqual({
    state: "extraction_failed",
  });
});

it.each([
  ["Remote", null, null, false],
  ["Remote, Worldwide", "remote", "Remote, Worldwide", true],
] as const)(
  "interprets agent location %s using explicit geography",
  (location, workMode, expected, matches) => {
    const page = {
      url: new URL(`${jobs}/opening/fictional`),
      html: `${agentBody}<p>${location}</p>`,
    };
    const result = readAgentPosting(page, visiblePostingText(page.html), {
      ...agentPosting,
      location,
      work_mode: workMode,
    });
    expect(result).toMatchObject({
      state: "open",
      posting: { location: expected },
    });
    if (result.state !== "open") throw new Error("Missing posting.");
    expect(
      postingGeography(
        {
          location: result.posting.location ?? null,
          work_mode: result.posting.work_mode ?? null,
        },
        {
          geographies: [],
          remote_geographies: ["anywhere"],
          geography_aliases: {},
        },
      ),
    ).toMatchObject({ matches, unrestricted: matches, required: true });
  },
);

it.each([
  ["title", { title: "Platform Engineer" }],
  ["employer", { company: "Fictional Cloud" }],
] as const)(
  "closes a reused URL as replaced when its %s changes without a posting ID",
  async (_field, replacement) => {
    const temp = setup();
    const url = `${jobs}/engineering/reused`;
    propose([url]);
    let body = ld({ url, id: "" });
    vi.spyOn(PublicHttp, "forWorkspace").mockImplementation(
      () =>
        new PublicHttp(
          async (input) =>
            String(input).endsWith("/robots.txt")
              ? new Response(null, { status: 404 })
              : new Response(body),
          0,
        ),
    );
    try {
      await scout.run(["--postings"], temp.context);
      const old = temp.store.scoutedPostingsToCheck(1)[0];
      if (!old) throw new Error("Missing original job.");
      body = ld({ url, id: "", title: "  Solutions   Engineer  " });
      await expect(
        discover.run(["--postings"], temp.context),
      ).resolves.toMatchObject({ closed: 0 });
      body = ld({
        url,
        id: "",
        ...replacement,
        description: "Build a fictional platform.",
      });
      await expect(
        discover.run(["--postings"], temp.context),
      ).resolves.toMatchObject({
        refreshed: 1,
        updated: 0,
        closed: 1,
        failed: 0,
      });
      expect(temp.store.getJob(old.job_id)).toMatchObject({
        title: "Solutions Engineer",
        closed_at: expect.any(String),
      });
      expect(temp.store.getLatestSnapshot(old.job_id)?.description).toContain(
        "Build public API integrations.",
      );
      const [current] = temp.store.scoutedPostingsToCheck(10);
      expect(current).toMatchObject({ url, ...replacement });
      expect(current?.job_id).not.toBe(old.job_id);
      expect(
        temp.store.getLatestSnapshot(current?.job_id ?? 0)?.description,
      ).toBe("Build a fictional platform.");
      await expect(
        scout.run(["--postings"], temp.context),
      ).resolves.toMatchObject({
        imported: 0,
        duplicates: 1,
      });
    } finally {
      temp.close();
    }
  },
);

it("imports distinct openings that share an application URL", async () => {
  const temp = setup();
  const first = `${jobs}/opening/solutions`;
  const second = `${jobs}/opening/platform`;
  propose([first, second]);
  vi.spyOn(PublicHttp, "forWorkspace").mockImplementation(
    () =>
      new PublicHttp(async (input) => {
        const url = String(input);
        if (url.endsWith("/robots.txt"))
          return new Response(null, { status: 404 });
        return new Response(
          ld({
            url,
            id: "",
            title: url === first ? "Solutions Engineer" : "Platform Engineer",
          }),
        );
      }, 0),
  );
  try {
    await expect(
      scout.run(["--postings"], temp.context),
    ).resolves.toMatchObject({
      imported: 2,
      duplicates: 0,
    });
    expect(
      temp.store
        .scoutedPostingsToCheck(10)
        .map(({ job_id }) => temp.store.getJob(job_id)?.apply_url),
    ).toEqual(Array(2).fill(`${jobs}/application/1234`));
  } finally {
    temp.close();
  }
});

it("drops legacy application aliases while retaining the saved posting URL and employer ID", () => {
  const temp = temporaryWorkspace();
  const url = `${jobs}/opening/original`;
  const oldAlias = `${jobs}/recycled-page`;
  const company = "Orbit Systems";
  const employerId = "identifier:orbit systems:orb-1234";
  const originalKey = "url:jobs.orbit.example/opening/original";
  seedLegacyDatabase(temp.workspace.db, 13, (db) => {
    db.exec(`
      INSERT INTO boards (id, ats, slug, company, url, added_by)
      VALUES (1, 'posting-scout', 'orbit systems', 'Orbit Systems',
        'https://jobs.orbit.example', 'posting-scout');
    `);
    db.prepare(`
      INSERT INTO jobs (id, board_id, ats, ats_job_id, company_norm, title,
        title_norm, fingerprint, url, first_seen_at, score, score_breakdown, status)
      VALUES (1, 1, 'posting-scout', ?, 'orbit systems', 'Original Engineer',
        'original engineer', 'original-fingerprint', ?, '2026-09-01', 0, '{}', 'new')
    `).run(url, url);
    db.prepare(`
      INSERT INTO scouted_postings (job_id, identity_keys, checked_at)
      VALUES (1, ?, '2026-09-01')
    `).run(
      JSON.stringify([
        originalKey,
        "url:jobs.orbit.example/recycled-page",
        employerId,
      ]),
    );
  });
  const store = Store.open(temp.workspace);
  try {
    expect(store.scoutedPostingsToCheck(1)).toMatchObject([
      {
        identity_keys: [originalKey, employerId],
      },
    ]);
    expect(
      store.addScoutedPostings([
        {
          company,
          title: "Other Engineer",
          description: "Work on a fictional platform.",
          url: oldAlias,
          identity_keys: [],
          valid_through: null,
        },
      ]).jobs,
    ).toMatchObject([{ duplicate: false }]);
  } finally {
    store.close();
    temp.cleanup();
  }
});

it("strips tracking parameters case-insensitively and keeps real posting identifiers", () => {
  expect(
    canonicalJobUrl(
      `${jobs}/opening?utm_campaign=alpha&UTM_source=beta&REF=search&src=a&source=b&gh_src=c&lever-source=d&trk=e&gh_jid=4321&job=123#apply`,
    )?.href,
  ).toBe(`${jobs}/opening?gh_jid=4321&job=123`);
});

it("decodes single and double HTML entities in structured titles and employers", () => {
  const url = new URL(`${jobs}/engineering/solutions`);
  const html = ld({
    title: "Research &amp;amp; Development Engineer &ndash; APIs",
    company: "Orbit &amp;amp; Partners&nbsp;GmbH",
  });
  expect(readStructuredPosting({ url, html })).toMatchObject({
    state: "open",
    posting: {
      title: "Research & Development Engineer – APIs",
      company: "Orbit & Partners GmbH",
      identity_keys: expect.arrayContaining([
        "identifier:orbit partners:orb-1234",
      ]),
    },
  });
});
