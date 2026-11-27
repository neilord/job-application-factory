import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BoardSpec, boardUrl } from "../src/registry/schema.js";
import { type Board, type DiscoveredJob, Store } from "../src/store/index.js";
import { seed, temporaryWorkspace } from "./workspace.js";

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
      expect(Store.check(temp.workspace)).toEqual({ schema_version: 2 });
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
