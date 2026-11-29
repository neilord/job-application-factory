import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BoardSpec, boardUrl } from "../src/registry/schema.js";
import { type Board, type DiscoveredJob, Store } from "../src/store/index.js";
import { migrations, seed, temporaryWorkspace } from "./workspace.js";

const spec = {
  ats: "ashby",
  slug: "example-company",
  company: "Example Company",
} as const;
const posting: DiscoveredJob = {
  ats_job_id: "catalog",
  title: "Catalog Engineer",
  url: "https://jobs.ashbyhq.com/example-company/catalog",
  apply_url: null,
  location: "Tokyo",
  work_mode: "hybrid",
  posted_at: null,
  description: "Maintain the catalog.",
};
const src = "https://api.ashbyhq.com/posting-api/job-board/example-company";

describe("discovery storage", () => {
  let temp: ReturnType<typeof temporaryWorkspace>;
  let store: Store;
  const register = (spec: BoardSpec) =>
    store.registerBoard({
      ats: spec.ats,
      slug: spec.slug,
      company: spec.company,
      url: boardUrl(spec),
      added_by: "test",
    });
  const reload = (board: Board) =>
    store.getBoard(board.ats, board.slug) as Board;

  beforeEach(() => {
    temp = temporaryWorkspace();
    store = Store.open(temp.workspace, { create: true });
  });
  afterEach(() => {
    store.close();
    temp.cleanup();
  });

  it("reuses manually seeded boards and preserves jobs and application state across refreshes", () => {
    const manual = store.addJob(seed("unlisted", { score: 1 }));
    const existing = store.addJob(
      seed(posting.ats_job_id, { title: posting.title, score: 99 }),
    );
    const board = register(spec);
    expect(board.id).toBe(existing.job.board_id);
    expect(register(spec)).toEqual(board);
    const claim = store.claimNext({ worker: "w1", caps: { per_company: 3 } });
    expect(claim?.job.id).toBe(existing.job.id);

    const newJob = { ...posting, ats_job_id: "new", title: "Indexer" };
    expect(store.refreshBoard(board, [posting, newJob], src)).toEqual({
      added: 1,
      refreshed: 1,
      closed: 0,
      fetched: 2,
      snapshots: 2,
    });
    expect(store.getJob(existing.job.id)).toMatchObject({
      status: "claimed",
      score: 99,
    });
    expect(store.getAttempt(claim?.attempt_id ?? 0)?.snapshot_id).toBe(
      claim?.snapshot?.id,
    );
    const latest = store.getLatestSnapshot(existing.job.id);
    expect(latest).toMatchObject({
      description: posting.description,
      source: src,
    });
    expect(store.getJob(existing.job.id + 1)?.status).toBe("new");

    expect(
      store.refreshBoard(reload(board), [posting, newJob], src).snapshots,
    ).toBe(0);
    expect(store.getLatestSnapshot(existing.job.id)).toEqual(latest);
    expect(store.refreshBoard(reload(board), [], src).closed).toBe(2);
    expect(store.getJob(manual.job.id)?.closed_at).toBeNull();
    expect(store.getJob(existing.job.id)?.closed_at).not.toBeNull();

    expect(store.refreshBoard(reload(board), [posting], src).added).toBe(0);
    expect(store.getJob(existing.job.id)).toMatchObject({
      status: "claimed",
      closed_at: null,
    });
  });

  it("moves stored Greenhouse jobs to the hosted form and accepts it as the claimed URL", async () => {
    const greenhouse = { ...spec, ats: "greenhouse" } as const;
    const employer = "https://example.com/careers/job?gh_jid=4401";
    const hosted =
      "https://job-boards.greenhouse.io/embed/job_app?for=example-company&token=4401";
    const { job } = store.addJob(
      seed("4401", { ats: "greenhouse", title: "Catalog Engineer" }),
    );
    const board = register(greenhouse);
    const greenhousePosting = {
      ...posting,
      ats_job_id: "4401",
      url: employer,
      apply_url: employer,
    };
    store.refreshBoard(board, [greenhousePosting], src);
    const claim = store.claimNext({ worker: "w1", caps: { per_company: 3 } });
    expect(claim?.job.id).toBe(job.id);
    const attempt = claim?.attempt_id ?? 0;
    const attach = (url: string) =>
      store.attachCv(url, "cv.pdf", async () => ({ attachment: null }));
    // The employer page embeds the form in an iframe; the hosted form is not
    // yet the claimed URL.
    await expect(attach(hosted)).rejects.toThrow("one active attempt");
    await expect(
      store.attachCv(
        hosted,
        "cv.pdf",
        async () => ({ attachment: null }),
        attempt,
      ),
    ).rejects.toThrow("must match the claimed posting or application URL");

    // The next discovery stores the hosted form while the claim stays open.
    store.refreshBoard(
      reload(board),
      [{ ...greenhousePosting, apply_url: hosted }],
      src,
    );
    expect(store.getJob(job.id)).toMatchObject({
      url: employer,
      apply_url: hosted,
      status: "claimed",
    });
    expect((await attach(hosted)).attempt_id).toBe(attempt);
    expect((await attach(`${hosted}#application`)).attempt_id).toBe(attempt);
    expect((await attach(employer)).attempt_id).toBe(attempt);
    for (const other of [
      "https://job-boards.greenhouse.io/embed/job_app?for=example-company&token=4402",
      "https://job-boards.greenhouse.io/embed/job_app?for=other-company&token=4401",
      "https://job-boards.greenhouse.io/example-company/jobs/4401",
      "https://example.com/careers/job?gh_jid=4402",
    ])
      await expect(
        store.attachCv(
          other,
          "cv.pdf",
          async () => ({ attachment: null }),
          attempt,
        ),
      ).rejects.toThrow("must match the claimed posting or application URL");
    expect(
      store.markClick(attempt, hosted, null, { worker: "w1" }).click_marker_at,
    ).not.toBeNull();
  });

  it("blocks both the original and refreshed titles while claimed and after submission", async () => {
    const board = register(spec);
    const original = store.addJob(
      seed(posting.ats_job_id, { title: posting.title, score: 9 }),
    ).job;
    const renamed = "Library Engineer";
    store.addJob(seed("old-title", { ats: "lever", title: posting.title }));
    store.addJob(seed("new-title", { ats: "lever", title: renamed }));
    const options = { worker: "w1", caps: { per_company: 5 } };
    const claim = store.claimNext(options);
    if (!claim) throw new Error("Expected a claim");
    expect(claim.job.id).toBe(original.id);

    store.refreshBoard(board, [{ ...posting, title: renamed }], src);
    expect(store.getJob(original.id)?.fingerprint).not.toBe(
      original.fingerprint,
    );
    expect(store.previewQueue(options.caps, 5).jobs).toEqual([]);
    expect(store.claimNext({ ...options, worker: "w2" })).toBeNull();

    await store.record(
      claim.attempt_id,
      {
        status: "SUBMITTED",
        evidence: "Application received",
        answers: [],
      },
      { claim_token: claim.claim_token },
    );
    expect(store.claimNext(options)).toBeNull();
  });

  it.each([false, true])(
    "restores the appropriate state when a screened claim is reclaimed (posting changed: %s)",
    (changed) => {
      const board = register(spec);
      store.refreshBoard(board, [posting], src);
      store.screenJobs(() => ({
        findings: [{ gate: "test", result: "pass", evidence: "Eligible" }],
      }));
      store.rankJobs(() => ({ score: 9, score_breakdown: { test: 9 } }));
      const options = { worker: "w1", caps: { per_company: 3 } };
      const claim = store.claimNext(options);
      if (!claim) throw new Error("Expected a claim");
      const db = new DatabaseSync(temp.workspace.db);
      try {
        db.prepare("UPDATE attempts SET claimed_at = ? WHERE id = ?").run(
          "2000-01-01T00:00:00.000Z",
          claim.attempt_id,
        );
      } finally {
        db.close();
      }
      if (changed)
        store.refreshBoard(
          reload(board),
          [{ ...posting, location: "Osaka" }],
          src,
        );
      expect(store.reclaimStale(30).requeued).toEqual([claim.attempt_id]);
      if (changed) {
        expect(store.getJob(claim.job.id)).toMatchObject({
          status: "new",
          score: 0,
        });
        expect(store.claimNext(options)).toBeNull();
      } else {
        expect(store.claimNext(options)?.job).toMatchObject({
          id: claim.job.id,
          score: 9,
        });
      }
    },
  );

  it("rejects stale board refreshes and rolls back an ATS ID assigned to another company", () => {
    const board = register(spec);
    store.refreshBoard(board, [posting], src);
    expect(() => store.refreshBoard(board, [], src)).toThrow(
      "changed during discovery",
    );
    expect(store.getJob(1)?.closed_at).toBeNull();

    const different = register({
      ...spec,
      slug: "other-company",
      company: "Other Company",
    });
    expect(() =>
      store.refreshBoard(
        different,
        [{ ...posting, ats_job_id: "other" }, posting],
        src,
      ),
    ).toThrow("assigned to another company");
    expect(reload(different).last_fetched_at).toBeNull();
    expect(store.getJob(2)).toBeNull();
  });

  it("keeps shared postings open while another registered board still lists them", () => {
    const original = register(spec);
    const other = register({ ...spec, slug: "example-company-regional" });
    store.refreshBoard(original, [posting], src);
    expect(store.refreshBoard(other, [posting], src).added).toBe(0);
    expect(store.refreshBoard(reload(original), [], src).closed).toBe(0);
    expect(store.getJob(1)?.closed_at).toBeNull();
    expect(store.refreshBoard(reload(other), [], src).closed).toBe(1);
    expect(store.getJob(1)?.closed_at).not.toBeNull();
  });
});

it("migrates a version-one database with a manually seeded job", () => {
  const temp = temporaryWorkspace();
  try {
    const db = new DatabaseSync(temp.workspace.db);
    try {
      db.exec(
        readFileSync(
          new URL("../migrations/001_initial.sql", import.meta.url),
          "utf8",
        ),
      );
      db.exec(`
        PRAGMA user_version = 1;
        INSERT INTO boards (id, ats, slug, company, url, added_by)
          VALUES (1, 'ashby', 'example-company', 'Example Company', 'https://example.com/board', 'test');
        INSERT INTO jobs (board_id, ats, ats_job_id, company_norm, title, title_norm, fingerprint,
            url, first_seen_at, score, score_breakdown, status)
          VALUES (1, 'ashby', 'catalog', 'example company', 'Catalog Engineer', 'catalog engineer',
            '["example company","catalog engineer"]', 'https://example.com/catalog', '2026-01-01T00:00:00.000Z', 3, '{}', 'ready');
      `);
    } finally {
      db.close();
    }
    const store = Store.open(temp.workspace);
    try {
      const board = store.registerBoard({
        ats: spec.ats,
        slug: spec.slug,
        company: spec.company,
        url: boardUrl(spec),
        added_by: "test",
      });
      expect(store.refreshBoard(board, [], src).closed).toBe(0);
      expect(Store.check(temp.workspace)).toEqual({
        schema_version: migrations.length,
      });
      expect(store.getJob(1)).toMatchObject({
        status: "ready",
        score: 3,
        closed_at: null,
      });
    } finally {
      store.close();
    }
  } finally {
    temp.cleanup();
  }
});

it("migrates alias fingerprints, cap reservations and submissions from schema three", async () => {
  const temp = temporaryWorkspace();
  try {
    const db = new DatabaseSync(temp.workspace.db);
    try {
      for (const filename of [
        "001_initial.sql",
        "002_discovery.sql",
        "003_workers.sql",
      ]) {
        db.exec(
          readFileSync(
            new URL(`../migrations/${filename}`, import.meta.url),
            "utf8",
          ),
        );
      }
      db.exec(`
        PRAGMA user_version = 3;
        INSERT INTO boards (id, ats, slug, company, url, added_by) VALUES
          (1, 'ashby', 'example', 'Example, Inc.', 'https://example.com/ashby', 'test'),
          (2, 'lever', 'example', 'Example B.V.', 'https://example.com/lever', 'test'),
          (3, 'workable', 'example', 'Example', 'https://example.com/workable', 'test');
        INSERT INTO jobs (id, board_id, ats, ats_job_id, company_norm, title, title_norm,
            fingerprint, url, first_seen_at, score, score_breakdown, status) VALUES
          (1, 1, 'ashby', 'catalog', 'example, inc.', 'Catalog', 'catalog',
            '["example, inc.","catalog"]', 'https://example.com/a', '2026-01-01T00:00:00.000Z', 4, '{}', 'done'),
          (2, 2, 'lever', 'curator', 'example b.v.', 'Curator', 'curator',
            '["example b.v.","curator"]', 'https://example.com/b', '2026-01-01T00:00:00.000Z', 3, '{}', 'claimed'),
          (3, 3, 'workable', 'catalog', 'example', 'Catalog', 'catalog',
            '["example","catalog"]', 'https://example.com/c', '2026-01-01T00:00:00.000Z', 2, '{}', 'ready'),
          (4, 3, 'workable', 'researcher', 'example', 'Researcher', 'researcher',
            '["example","researcher"]', 'https://example.com/d', '2026-01-01T00:00:00.000Z', 1, '{}', 'ready');
        INSERT INTO attempts (id, job_id, worker, claim_token, claimed_at, released_at, status, submitted_at) VALUES
          (1, 1, 'test', 'token-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z', 'SUBMITTED', '2026-01-01T00:01:00.000Z'),
          (2, 2, 'test', 'token-2', '2026-01-01T00:00:00.000Z', NULL, NULL, NULL);
        INSERT INTO company_caps VALUES ('example, inc.', 0, 1), ('example b.v.', 1, 0);
      `);
    } finally {
      db.close();
    }
    const store = Store.open(temp.workspace);
    try {
      expect(store.getJob(1)?.company_norm).toBe("example");
      expect(store.getAttempt(1)?.claim_fingerprint).toBe(
        '["example","catalog"]',
      );
      expect(store.getAttempt(2)?.claim_fingerprint).toBe(
        '["example","curator"]',
      );
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-01-01T00:02Z"));
      const options = { worker: "w1", caps: { per_company: 2 } };
      expect(store.claimNext(options)).toBeNull();
      await store.record(
        2,
        {
          status: "BLOCKED",
          reason: "Application closed.",
          evidence: "Application closed",
          answers: [],
        },
        { claim_token: "token-2" },
      );
      expect(store.claimNext(options)?.job.id).toBe(4);
    } finally {
      vi.useRealTimers();
      store.close();
    }
  } finally {
    temp.cleanup();
  }
});
