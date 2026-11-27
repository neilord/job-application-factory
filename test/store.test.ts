import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store/index.js";
import { seed, temporaryWorkspace } from "./workspace.js";

const worker = "worker-a";
const caps = { per_company: 1, daily: null };
const answers = [
  { question: "Preferred name?", answer: "Alex Example", field_type: "text" },
  {
    question: "Choose applicable work modes",
    answer: ["remote", "hybrid"],
    field_type: "multiselect",
  },
  { question: "Available?", answer: true, field_type: "checkbox" },
];
const submitted = {
  status: "SUBMITTED",
  evidence: "Example confirmation page",
  answers,
} as const;

describe("Store", () => {
  let temp: ReturnType<typeof temporaryWorkspace>;
  let store: Store;

  beforeEach(() => {
    temp = temporaryWorkspace();
    store = Store.open(temp.workspace, { create: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    store.close();
    temp.cleanup();
  });

  function claim() {
    const result = store.claimNext({ worker, caps });
    if (!result) throw new Error("Expected a claim");
    return result;
  }

  function inspect<T>(run: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(temp.workspace.db);
    try {
      return run(db);
    } finally {
      db.close();
    }
  }

  it("opens a WAL database with the complete migration", () => {
    expect(Store.check(temp.workspace)).toEqual({ schema_version: 4 });
    expect(
      inspect((db) => db.prepare("PRAGMA journal_mode").get()),
    ).toMatchObject({ journal_mode: "wal" });
    expect(
      inspect((db) =>
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
          )
          .all(),
      ).map((row) => row.name),
    ).toEqual([
      "answers",
      "ats_holds",
      "attempts",
      "board_postings",
      "boards",
      "company_caps",
      "events",
      "job_snapshots",
      "jobs",
      "screens",
    ]);
  });

  it("claims the highest-score eligible job and binds its newest snapshot", () => {
    const { job } = store.addJob(seed("one", { score: 2 }));
    store.addJob(seed("two", { score: 1 }));
    const closed = seed("closed", { score: 100 });
    closed.job.closed_at = "2025-01-01T00:00:00Z";
    store.addJob(closed);
    inspect((db) =>
      db
        .prepare(`
      INSERT INTO job_snapshots (job_id, description, source, hash, fetched_at)
      VALUES (?, 'Revised description', 'test', 'test-hash', '2099-01-01T00:00:00.000Z')
    `)
        .run(job.id),
    );

    const result = claim();
    expect(result.job).toMatchObject({
      id: job.id,
      status: "claimed",
      score_breakdown: { relevance: 2 },
    });
    expect(result.snapshot?.description).toBe("Revised description");
    expect(store.getAttempt(result.attempt_id)).toMatchObject({
      worker,
      claim_token: result.claim_token,
      snapshot_id: result.snapshot?.id,
    });
    expect(store.getSnapshot(result.snapshot?.id ?? 0)).toEqual(
      result.snapshot,
    );
  });

  it("counts reservations and submissions against the same normalized company cap", async () => {
    store.addJob(seed("one", { score: 10 }));
    store.addJob(
      seed("two", {
        ats: "lever",
        company: " EXAMPLE  COMPANY ",
        title: "Library Engineer",
        score: 9,
      }),
    );
    store.addJob(seed("three", { company: "Other Example Company", score: 3 }));
    const first = claim();
    expect(first.job.ats_job_id).toBe("one");
    expect(claim().job.ats_job_id).toBe("three");
    expect(store.claimNext({ worker, caps })).toBeNull();

    await store.record(first.attempt_id, submitted);
    expect(store.claimNext({ worker, caps })).toBeNull();
    expect(
      inspect((db) =>
        db
          .prepare(
            "SELECT * FROM company_caps WHERE company_norm = 'example company'",
          )
          .get(),
      ),
    ).toMatchObject({ reserved: 0, submitted: 1 });
  });

  it("deduplicates fingerprints across ATSs while claimed and after submission", async () => {
    store.addJob(seed("a", { score: 2 }));
    const duplicate = store.addJob(
      seed("b", { ats: "lever", title: " SOFTWARE   Engineer ", score: 1 }),
    );
    const first = claim();
    expect(first.job.fingerprint).toBe(duplicate.job.fingerprint);
    const openCap = { per_company: 3 };
    expect(store.claimNext({ worker, caps: openCap })).toBeNull();
    await store.record(first.attempt_id, submitted);
    expect(store.claimNext({ worker, caps: openCap })).toBeNull();
  });

  it.each(["BLOCKED", "MANUAL", "DRAFTED", "NEEDS_USER"] as const)(
    "refuses %s after a click marker and retains the duplicate guard",
    async (status) => {
      store.addJob(seed("marked", { score: 2 }));
      store.addJob(seed("copy", { ats: "lever" }));
      const { attempt_id } = claim();
      store.markClick(attempt_id);

      await expect(
        store.record(attempt_id, { ...submitted, status }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("SUBMIT_UNCERTAIN"),
      });
      expect(store.getAttempt(attempt_id)?.released_at).toBeNull();
      expect(store.claimNext({ worker, caps: { per_company: 3 } })).toBeNull();
      await store.record(attempt_id, {
        ...submitted,
        status: "SUBMIT_UNCERTAIN",
      });
      expect(store.claimNext({ worker, caps: { per_company: 3 } })).toBeNull();
    },
  );

  it("refuses to skip a marked attempt and treats post-click ALREADY as deduplicating", async () => {
    store.addJob(seed("marked", { score: 2 }));
    store.addJob(seed("copy", { ats: "lever" }));
    const { attempt_id } = claim();
    store.markClick(attempt_id);

    expect(() =>
      store.skip(attempt_id, { reason: "FIT", note: "Test note" }),
    ).toThrow(
      expect.objectContaining({
        code: "CONFLICT",
        message: expect.stringContaining("SUBMIT_UNCERTAIN"),
      }),
    );
    await store.record(attempt_id, { ...submitted, status: "ALREADY" });
    expect(store.claimNext({ worker, caps: { per_company: 3 } })).toBeNull();
  });

  it.each([
    "Inc.",
    "Ltd",
    "GmbH",
    "B.V.",
    "SAS",
    "L.L.C.",
    "Corp.",
    "plc",
    "AB",
    "AG",
    "Oy",
    "SA",
    "SRL",
  ])("deduplicates a company alias ending in %s", (suffix) => {
    const first = store.addJob(
      seed("original", { company: "Example-Labs", score: 2 }),
    ).job;
    const alias = store.addJob(
      seed("copy", { ats: "lever", company: `Example Labs, ${suffix}` }),
    ).job;
    expect(alias.company_norm).toBe(first.company_norm);
    claim();
    expect(store.claimNext({ worker, caps: { per_company: 3 } })).toBeNull();
  });

  it("rolls back the job state, reservation, and attempt if appending the claim event fails", () => {
    const { job } = store.addJob(seed("rollback"));
    inspect((db) =>
      db.exec(`
      CREATE TRIGGER fail_claim BEFORE INSERT ON events WHEN NEW.kind = 'attempt.claimed'
      BEGIN SELECT RAISE(ABORT, 'test event failure'); END;
    `),
    );
    expect(() => claim()).toThrow("test event failure");
    expect(store.getJob(job.id)?.status).toBe("ready");
    expect(store.stats()).toEqual([]);
    expect(
      inspect((db) => db.prepare("SELECT * FROM company_caps").all()),
    ).toEqual([]);
    inspect((db) => db.exec("DROP TRIGGER fail_claim"));
    expect(claim().job.id).toBe(job.id);
  });

  it("refuses claims and new click markers while stopped and preserves existing claims", () => {
    store.addJob(seed("one"));
    const first = claim();
    writeFileSync(temp.workspace.stop, "");
    expect(() => store.claimNext({ worker, caps })).toThrow(
      expect.objectContaining({ code: "STOPPED" }),
    );
    expect(() => store.markClick(first.attempt_id)).toThrow(
      expect.objectContaining({ code: "STOPPED" }),
    );
    expect(store.getAttempt(first.attempt_id)?.click_marker_at).toBeNull();
    store.setStopped(false);
    expect(store.markClick(first.attempt_id).click_marker_at).toBeTruthy();
    expect(() => store.markClick(first.attempt_id)).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    );
  });

  it("checks the current posting URL in the click-marker transaction", () => {
    const input = seed("submission");
    input.job.apply_url = "https://example.com/apply/old";
    const { job } = store.addJob(input);
    const { attempt_id } = claim();
    const updated = "https://example.com/apply/new?source=board";
    inspect((db) =>
      db
        .prepare("UPDATE jobs SET apply_url = ? WHERE id = ?")
        .run(updated, job.id),
    );

    for (const url of [
      input.job.apply_url,
      updated.replace("?source=board", ""),
    ]) {
      expect(() => store.markClick(attempt_id, url)).toThrow(
        expect.objectContaining({ code: "CONFLICT" }),
      );
      expect(store.getAttempt(attempt_id)?.click_marker_at).toBeNull();
    }
    expect(
      store.markClick(attempt_id, `${updated}#apply`).click_marker_at,
    ).toBeTruthy();
  });

  it("records ordered typed answers, the CV hash, and evidence exactly once", async () => {
    store.addJob(seed("one"));
    const { attempt_id } = claim();
    const cvPath = join(temp.workspace.root, "Alex Example CV.pdf");
    const contents = "Fictional test CV from Alex Example";
    writeFileSync(cvPath, contents);
    const marker = store.markClick(attempt_id);
    const recorded = await store.record(attempt_id, {
      ...submitted,
      cv_path: cvPath,
      cv_variant: "engineering",
      confirmation_url: "https://example.com/confirmation",
      screenshot_path: join(temp.workspace.screenshots, "confirmation.png"),
    });
    expect(recorded).toMatchObject({
      status: "SUBMITTED",
      cv_sha256: createHash("sha256").update(contents).digest("hex"),
      cv_variant: "engineering",
      cv_path: cvPath,
      confirmation_text: submitted.evidence,
      confirmation_url: "https://example.com/confirmation",
      click_marker_at: marker.click_marker_at,
    });
    expect(recorded.submitted_at).toBe(recorded.released_at);
    expect(store.getAnswers(attempt_id)).toEqual(
      answers.map((answer, ord) => ({
        ...answer,
        ord,
        attempt_id,
      })),
    );
    await expect(store.record(attempt_id, submitted)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(store.getAnswers(attempt_id)).toHaveLength(3);
    expect(
      inspect((db) =>
        db.prepare("SELECT kind FROM events ORDER BY id").all(),
      ).map((event) => event.kind),
    ).toEqual([
      "job.added",
      "attempt.claimed",
      "attempt.click_marked",
      "attempt.recorded",
    ]);
  });

  it("serializes CV attachment with marking and uses its hash without --cv-path", async () => {
    const { job } = store.addJob(seed("one"));
    const { attempt_id } = claim();
    const original = join(temp.workspace.root, "cv.pdf");
    writeFileSync(original, "Original CV contents");
    const attachment = {
      path: join(temp.workspace.root, "attachment.pdf"),
      sha256: createHash("sha256").update("Original CV contents").digest("hex"),
    };
    const upload = Promise.withResolvers<{ attachment: typeof attachment }>();
    const attaching = store.attachCv(
      job.url,
      original,
      () => upload.promise,
      attempt_id,
    );

    expect(() => store.markClick(attempt_id)).toThrow(
      "attachment is in progress",
    );
    await expect(store.record(attempt_id, submitted)).rejects.toThrow(
      "attachment is in progress",
    );
    upload.resolve({ attachment });
    await attaching;
    await expect(
      store.attachCv(
        job.url,
        original,
        async () => {
          throw new Error("File input changed");
        },
        attempt_id,
      ),
    ).rejects.toThrow("File input changed");
    expect(() => store.markClick(attempt_id, job.url, null)).toThrow(
      "CV attachment changed during submit review",
    );
    writeFileSync(original, "Replacement CV contents");
    store.markClick(attempt_id, job.url, attachment.path);
    expect(await store.record(attempt_id, submitted)).toMatchObject({
      cv_path: original,
      cv_sha256: attachment.sha256,
      cv_attachment_path: attachment.path,
      warnings: [expect.stringContaining("source CV changed")],
    });
  });

  it("leaves the claim active after a CV read error and releases its cap on skip", async () => {
    store.addJob(seed("one", { score: 10 }));
    store.addJob(seed("two", { title: "Other title" }));
    const { attempt_id } = claim();
    await expect(
      store.record(attempt_id, {
        ...submitted,
        cv_path: join(temp.workspace.root, "missing.pdf"),
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(store.getAnswers(attempt_id)).toEqual([]);
    expect(store.claimNext({ worker, caps })).toBeNull();
    expect(
      store.skip(attempt_id, {
        reason: "FIT",
        note: "Example job requires a different specialty.",
      }),
    ).toMatchObject({ status: "SKIPPED", reason: "FIT", submitted_at: null });
    expect(claim().job.ats_job_id).toBe("two");
    expect(store.stats("reason")).toContainEqual({
      key: "FIT",
      status: "SKIPPED",
      count: 1,
    });
  });

  it("reclaims only stale unmarked attempts and suppresses uncertain fingerprints across ATSs", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2025-01-01T00:00:00Z"));
    store.addJob(seed("marked", { score: 10 }));
    store.addJob(seed("unmarked", { company: "Other Example Company" }));
    const marked = claim();
    const unmarked = claim();
    store.markClick(marked.attempt_id);
    vi.setSystemTime(new Date("2025-01-01T00:30:00Z"));
    store.addJob(
      seed("fresh", { company: "Third Example Company", title: "Fresh title" }),
    );
    const fresh = claim();
    store.addJob(seed("duplicate", { ats: "lever", score: 8 }));
    expect(store.reclaimStale(30)).toEqual({ uncertain: [], requeued: [] });
    vi.setSystemTime(new Date("2025-01-01T00:31:00Z"));
    expect(store.reclaimStale(30)).toEqual({
      uncertain: [marked.attempt_id],
      requeued: [unmarked.attempt_id],
    });
    expect(store.getAttempt(marked.attempt_id)).toMatchObject({
      status: "SUBMIT_UNCERTAIN",
    });
    expect(store.getJob(marked.job.id)?.status).toBe("done");
    expect(store.getAttempt(unmarked.attempt_id)).toMatchObject({
      status: null,
      released_at: expect.any(String),
    });
    expect(store.getAttempt(fresh.attempt_id)?.released_at).toBeNull();
    expect(claim()).toMatchObject({
      job: { id: unmarked.job.id },
      attempt_id: expect.any(Number),
    });
    expect(store.claimNext({ worker, caps })).toBeNull();
    expect(store.stats()).toEqual([
      { key: null, status: "SUBMIT_UNCERTAIN", count: 1 },
      { key: null, status: "claimed", count: 2 },
    ]);
  });

  it("enforces an optional daily cap across an active reservation and UTC submission dates", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2025-01-01T23:59:00Z"));
    store.addJob(seed("yesterday", { score: 2 }));
    store.addJob(seed("today", { company: "Other Example Company" }));
    const capped = { worker, caps: { per_company: 3, daily: 1 } };
    const first = store.claimNext(capped);
    if (!first) throw new Error("Expected a claim");
    vi.setSystemTime(new Date("2025-01-02T00:01:00Z"));
    expect(store.claimNext(capped)).toBeNull();
    await store.record(first.attempt_id, submitted);
    expect(store.claimNext(capped)).toBeNull();
    vi.setSystemTime(new Date("2025-01-03T00:01:00Z"));
    expect(store.claimNext(capped)?.job.ats_job_id).toBe("today");
    expect(store.stats("day")).toEqual([
      { key: "2025-01-02", status: "SUBMITTED", count: 1 },
      { key: "2025-01-03", status: "claimed", count: 1 },
    ]);
  });
});
