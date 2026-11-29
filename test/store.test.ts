import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardUrl } from "../src/registry/schema.js";
import { Store } from "../src/store/index.js";
import type { ClaimCaps } from "../src/store/types.js";
import {
  migrations,
  seed,
  seedLegacyDatabase,
  temporaryWorkspace,
} from "./workspace.js";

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

  function claim(name = worker) {
    const result = store.claimNext({ worker: name, caps });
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

  it.each(["SUBMIT_UNCERTAIN", "AWAITING_CODE"] as const)(
    "counts marked %s against both caps",
    async (status) => {
      store.addJob(seed("first", { score: 3 }));
      store.addJob(seed("second", { title: "Another Role", score: 2 }));
      store.addJob(seed("third", { company: "Other Example" }));
      const { attempt_id } = claim();
      store.markClick(attempt_id, undefined, undefined, { worker });
      await store.record(attempt_id, { ...submitted, status }, { worker });
      expect(store.previewQueue({ ...caps, daily: 1 }, 10).jobs).toEqual([]);
      expect(
        store.previewQueue(caps, 10).jobs.map((job) => job.ats_job_id),
      ).toEqual(["third"]);
    },
  );

  it("guards cross-ATS duplicates after an unmarked ALREADY", async () => {
    store.addJob(seed("original", { score: 2 }));
    store.addJob(seed("duplicate", { ats: "lever" }));
    const { attempt_id } = claim();
    await store.record(
      attempt_id,
      { ...submitted, status: "ALREADY" },
      { worker },
    );
    expect(store.previewQueue({ per_company: 5 }, 10).jobs).toEqual([]);
  });

  it("enforces ownership for all attempt mutations", async () => {
    store.addJob(seed("owned"));
    const { attempt_id, claim_token } = claim();
    expect(() => store.markClick(attempt_id)).toThrow(/claim token/i);
    expect(() =>
      store.skip(
        attempt_id,
        { reason: "FIT", note: "test" },
        { worker: "other" },
      ),
    ).toThrow(/claim token/i);
    await expect(
      store.record(attempt_id, submitted, { claim_token: "wrong", worker }),
    ).rejects.toThrow(/claim token/i);
    store.markClick(attempt_id, undefined, undefined, { claim_token });
    await expect(
      store.record(attempt_id, submitted, { worker }),
    ).resolves.toMatchObject({ status: "SUBMITTED" });
  });

  it("reclaims stale claims during an interactive claim", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00Z"));
    store.addJob(seed("stale"));
    const first = claim();
    vi.setSystemTime(new Date("2026-01-01T01:01Z"));
    expect(store.claimNext({ worker, caps })?.attempt_id).not.toBeUndefined();
    expect(store.getAttempt(first.attempt_id)?.released_at).not.toBeNull();
  });

  it("scrubs verification secrets before writing a record", async () => {
    store.addJob(seed("private"));
    const { attempt_id } = claim();
    const result = await store.record(
      attempt_id,
      {
        ...submitted,
        evidence: "123456 is your verification code",
        confirmation_url: "https://example.com/verify?token=private-example",
        answers: [
          {
            question: "Verification code",
            field_type: "text",
            answer: "123456",
          },
        ],
      },
      { worker },
    );
    expect(result.confirmation_text).not.toContain("123456");
    expect(result.confirmation_url).toBeNull();
    expect(store.getAnswers(attempt_id)[0]?.answer).not.toBe("123456");
  });

  it("previews distinct claim slots across duplicate candidates and caps", () => {
    store.addJob(seed("first", { score: 5 }));
    store.addJob(seed("duplicate", { ats: "lever", score: 4 }));
    store.addJob(seed("second", { title: "Another Role", score: 3 }));
    store.addJob(seed("third", { company: "Another Example" }));
    expect(store.claimableSlots({ per_company: 3 }, 10)).toBe(3);
    expect(store.claimableSlots({ per_company: 1 }, 10)).toBe(2);
    expect(store.claimableSlots({ per_company: 3, daily: 1 }, 10)).toBe(1);
    expect(store.stats()).toEqual([]);
  });

  it("adds a new manual job when the only fingerprint match is closed", () => {
    const input = seed("closed-feed");
    const closed = store.addJob({
      ...input,
      job: { ...input.job, closed_at: "2026-01-01T00:00:00Z" },
    }).job;
    const posting = {
      company: input.board.company,
      title: input.job.title,
      url: "https://example.test/new-posting",
      description: "Maintain the fictional catalog.",
    };
    const {
      jobs: [added],
    } = store.addManualJobs([posting]);
    if (!added) throw new Error("Expected a manual job.");
    expect(added).toEqual({ job_id: expect.any(Number), duplicate: false });
    expect(added.job_id).not.toBe(closed.id);
    expect(store.getJob(closed.id)?.closed_at).toBe(closed.closed_at);
    expect(store.getJob(added.job_id)).toMatchObject({
      status: "new",
      closed_at: null,
    });
    expect(store.getLatestSnapshot(added.job_id)).toMatchObject({
      description: posting.description,
      source: "manual",
    });
    expect(
      store.addManualJobs([{ ...posting, url: "https://example.test/mirror" }]),
    ).toEqual({
      jobs: [{ job_id: added.job_id, duplicate: true }],
    });
  });

  it("reopens the same manual URL with fresh text when it is closed", () => {
    const posting = {
      company: "Example Company",
      title: "Software Engineer",
      url: "https://example.test/catalog",
      description: "Maintain the fictional catalog.",
    };
    const original = store.addManualJobs([posting]).jobs[0];
    if (!original) throw new Error("Expected a manual job.");
    inspect((db) =>
      db
        .prepare(
          "UPDATE jobs SET closed_at = ?, status = 'parked' WHERE id = ?",
        )
        .run("2026-01-01T00:00:00Z", original.job_id),
    );
    const revision = {
      ...posting,
      title: "Catalog Engineer",
      description: "Maintain the fictional archive.",
    };
    expect(store.addManualJobs([revision])).toEqual({
      jobs: [{ job_id: original.job_id, duplicate: false }],
    });
    expect(store.getJob(original.job_id)).toMatchObject({
      title: revision.title,
      status: "new",
      closed_at: null,
    });
    expect(store.getLatestSnapshot(original.job_id)?.description).toBe(
      revision.description,
    );
    expect(store.addManualJobs([revision]).jobs).toEqual([
      { job_id: original.job_id, duplicate: true },
    ]);
  });

  it.each([false, true])(
    "dismisses and restores a fingerprint through either sibling (reverse: %s)",
    (reverse) => {
      const first = store.addJob(seed("first")).job;
      const second = store.addJob(seed("second", { ats: "lever" })).job;
      const [dismiss, restore] = reverse ? [second, first] : [first, second];
      expect(store.dismissJob(dismiss.id, "Fictional dismissal")).toEqual({
        job_id: dismiss.id,
        status: "dismissed",
        reason: "Fictional dismissal",
        also_dismissed: [restore.id],
      });
      expect(store.previewQueue(caps, 10, true)).toMatchObject({
        jobs: [],
        dismissed: [{ id: dismiss.id, reason: "Fictional dismissal" }],
      });
      expect(() => store.dismissJob(restore.id, null)).toThrow(
        /already dismissed/u,
      );
      expect(store.restoreJob(restore.id)).toEqual({
        job_id: restore.id,
        status: "ready",
        also_restored: [dismiss.id],
        next_step: null,
      });
      expect(store.previewQueue(caps, 10, true)).toMatchObject({
        jobs: [{ id: first.id }, { id: second.id }],
        dismissed: [],
      });
      expect([first, second].map(({ id }) => store.getJob(id)?.status)).toEqual(
        ["ready", "ready"],
      );
    },
  );

  it("lists only queued siblings, not claimed or done ones, as also dismissed", () => {
    const claimed = store.addJob(seed("claimed", { score: 9 })).job;
    const queued = store.addJob(seed("queued", { ats: "lever" })).job;
    const dismissed = store.addJob(
      seed("dismissed", { ats: "greenhouse" }),
    ).job;
    expect(claim().job.id).toBe(claimed.id);
    expect(store.dismissJob(dismissed.id, null).also_dismissed).toEqual([
      queued.id,
    ]);
    expect(store.restoreJob(dismissed.id).also_restored).toEqual([queued.id]);
  });

  it("keeps a screened job screened on restore and points at jaf rank", () => {
    const input = seed("screened");
    const job = store.addJob({
      ...input,
      job: { ...input.job, status: "screened" },
    }).job;
    store.dismissJob(job.id, null);
    expect(store.restoreJob(job.id)).toEqual({
      job_id: job.id,
      status: "screened",
      also_restored: [],
      next_step: "jaf rank",
    });
  });

  it.each([false, true])(
    "clears legacy duplicate dismissals when restoring either sibling (newer: %s)",
    (newer) => {
      const first = store.addJob(seed("first")).job;
      const second = store.addJob(seed("second", { ats: "lever" })).job;
      inspect((db) => {
        const event = db.prepare(
          "INSERT INTO events (at, actor, kind, ref, payload) VALUES (?, 'fixture', 'job.dismissed', ?, '{}')",
        );
        event.run("2026-01-01T00:00:00Z", String(first.id));
        event.run("2026-01-01T00:00:01Z", String(second.id));
      });
      store.restoreJob(newer ? second.id : first.id);
      expect(store.previewQueue(caps, 10, true)).toMatchObject({
        jobs: [{ id: first.id }, { id: second.id }],
        dismissed: [],
      });
    },
  );

  it("keeps a dismissal with its fingerprint when the original posting changes title", () => {
    const original = seed("first");
    const first = store.addJob({
      ...original,
      job: { ...original.job, status: "new" },
    }).job;
    const second = store.addJob(seed("second", { ats: "lever" })).job;
    const screen = () =>
      store.screenJobs(() => ({
        findings: [{ gate: "fixture", result: "pass", evidence: "Fictional" }],
      }));
    screen();
    store.dismissJob(first.id, "Fictional dismissal");
    const board = store.getBoard("ashby", "example-company");
    if (!board) throw new Error("Expected a fixture board.");
    store.refreshBoard(
      board,
      [
        {
          ats_job_id: first.ats_job_id,
          url: first.url,
          title: "Catalog Engineer",
          description: "Maintain the fictional archive.",
          apply_url: null,
          location: null,
          work_mode: null,
          posted_at: null,
        },
      ],
      "fixture",
    );
    expect(store.previewQueue(caps, 10, true).dismissed).toMatchObject([
      { id: second.id, reason: "Fictional dismissal" },
    ]);
    expect(screen().map(({ job_id }) => job_id)).toEqual([first.id]);
    store.restoreJob(second.id);
    expect(store.previewQueue(caps, 10, true).dismissed).toEqual([]);
  });

  it("opens a WAL database with the complete migration", () => {
    expect(Store.check(temp.workspace)).toEqual({
      schema_version: migrations.length,
    });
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
      "agent_screenings",
      "answers",
      "ats_holds",
      "attempts",
      "board_postings",
      "boards",
      "company_caps",
      "events",
      "job_snapshots",
      "jobs",
      "scouted_postings",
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
    expect(claim("worker-b").job.ats_job_id).toBe("three");
    expect(store.claimNext({ worker: "worker-c", caps })).toBeNull();

    await store.record(first.attempt_id, submitted, { worker });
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
    expect(store.claimNext({ worker: "worker-b", caps: openCap })).toBeNull();
    await store.record(first.attempt_id, submitted, { worker });
    expect(store.claimNext({ worker, caps: openCap })).toBeNull();
  });

  it.each(["BLOCKED", "MANUAL", "DRAFTED", "NEEDS_USER"] as const)(
    "refuses %s after a click marker and retains the duplicate guard",
    async (status) => {
      store.addJob(seed("marked", { score: 2 }));
      store.addJob(seed("copy", { ats: "lever" }));
      const { attempt_id } = claim();
      store.markClick(attempt_id, undefined, undefined, { worker });

      await expect(
        store.record(
          attempt_id,
          {
            ...submitted,
            status,
            ...(status === "DRAFTED"
              ? {}
              : { reason: "Application form was blocked." }),
          },
          { worker },
        ),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("SUBMIT_UNCERTAIN"),
      });
      expect(store.getAttempt(attempt_id)?.released_at).toBeNull();
      expect(store.claimNext({ worker, caps: { per_company: 3 } })).toBeNull();
      await store.record(
        attempt_id,
        {
          ...submitted,
          status: "SUBMIT_UNCERTAIN",
        },
        { worker },
      );
      expect(store.claimNext({ worker, caps: { per_company: 3 } })).toBeNull();
    },
  );

  it("refuses to skip a marked attempt and treats post-click ALREADY as deduplicating", async () => {
    store.addJob(seed("marked", { score: 2 }));
    store.addJob(seed("copy", { ats: "lever" }));
    const { attempt_id } = claim();
    store.markClick(attempt_id, undefined, undefined, { worker });

    expect(() =>
      store.skip(attempt_id, { reason: "FIT", note: "Test note" }, { worker }),
    ).toThrow(
      expect.objectContaining({
        code: "CONFLICT",
        message: expect.stringContaining("SUBMIT_UNCERTAIN"),
      }),
    );
    await store.record(
      attempt_id,
      { ...submitted, status: "ALREADY" },
      { worker },
    );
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
    expect(
      store.claimNext({ worker: "worker-b", caps: { per_company: 3 } }),
    ).toBeNull();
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
    expect(() =>
      store.markClick(first.attempt_id, undefined, undefined, { worker }),
    ).toThrow(expect.objectContaining({ code: "STOPPED" }));
    expect(store.getAttempt(first.attempt_id)?.click_marker_at).toBeNull();
    store.setStopped(false);
    expect(
      store.markClick(first.attempt_id, undefined, undefined, { worker })
        .click_marker_at,
    ).toBeTruthy();
    expect(() =>
      store.markClick(first.attempt_id, undefined, undefined, { worker }),
    ).toThrow(expect.objectContaining({ code: "CONFLICT" }));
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
      expect(() =>
        store.markClick(attempt_id, url, undefined, { worker }),
      ).toThrow(expect.objectContaining({ code: "CONFLICT" }));
      expect(store.getAttempt(attempt_id)?.click_marker_at).toBeNull();
    }
    expect(
      store.markClick(attempt_id, `${updated}#apply`, undefined, { worker })
        .click_marker_at,
    ).toBeTruthy();
  });

  it("records ordered typed answers, the CV hash, and evidence exactly once", async () => {
    store.addJob(seed("one"));
    const { attempt_id } = claim();
    const cvPath = join(temp.workspace.root, "Alex Example CV.pdf");
    const contents = "Fictional test CV from Alex Example";
    writeFileSync(cvPath, contents);
    const marker = store.markClick(attempt_id, undefined, undefined, {
      worker,
    });
    const recorded = await store.record(
      attempt_id,
      {
        ...submitted,
        cv_path: cvPath,
        cv_variant: "engineering",
        confirmation_url: "https://example.com/receipt?token=private-example",
        screenshot_path: join(temp.workspace.screenshots, "confirmation.png"),
      },
      { worker },
    );
    expect(recorded).toMatchObject({
      status: "SUBMITTED",
      cv_sha256: createHash("sha256").update(contents).digest("hex"),
      cv_variant: "engineering",
      cv_path: cvPath,
      confirmation_text: submitted.evidence,
      confirmation_url: "https://example.com/receipt",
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
    await expect(
      store.record(attempt_id, submitted, { worker }),
    ).rejects.toMatchObject({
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
      mode: "uploaded" as const,
      sha256: createHash("sha256").update("Original CV contents").digest("hex"),
    };
    const upload = Promise.withResolvers<{ attachment: typeof attachment }>();
    const attaching = store.attachCv(
      job.url,
      original,
      () => upload.promise,
      attempt_id,
    );

    expect(() =>
      store.markClick(attempt_id, undefined, undefined, { worker }),
    ).toThrow("attachment is in progress");
    await expect(
      store.record(attempt_id, submitted, { worker }),
    ).rejects.toThrow("attachment is in progress");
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
    expect(() =>
      store.markClick(attempt_id, job.url, null, { worker }),
    ).toThrow("CV attachment changed during submit review");
    writeFileSync(original, "Replacement CV contents");
    store.markClick(attempt_id, job.url, attachment.path, { worker });
    expect(await store.record(attempt_id, submitted, { worker })).toMatchObject(
      {
        cv_path: original,
        cv_sha256: attachment.sha256,
        cv_attachment_path: attachment.path,
        cv_attachment_mode: "uploaded",
        warnings: [expect.stringContaining("source CV changed")],
      },
    );
  });

  it("leaves the claim active after a CV read error and releases its cap on skip", async () => {
    store.addJob(seed("one", { score: 10 }));
    store.addJob(seed("two", { title: "Other title" }));
    const { attempt_id } = claim();
    await expect(
      store.record(
        attempt_id,
        {
          ...submitted,
          cv_path: join(temp.workspace.root, "missing.pdf"),
        },
        { worker },
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(store.getAnswers(attempt_id)).toEqual([]);
    expect(store.claimNext({ worker: "worker-b", caps })).toBeNull();
    expect(
      store.skip(
        attempt_id,
        {
          reason: "FIT",
          note: "Example job requires a different specialty.",
        },
        { worker },
      ),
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
    const unmarked = claim("worker-b");
    store.markClick(marked.attempt_id, undefined, undefined, { worker });
    vi.setSystemTime(new Date("2025-01-01T00:30:00Z"));
    store.addJob(
      seed("fresh", { company: "Third Example Company", title: "Fresh title" }),
    );
    const fresh = claim("worker-c");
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
    expect(claim("worker-b")).toMatchObject({
      job: { id: unmarked.job.id },
      attempt_id: expect.any(Number),
      resumed: false,
    });
    expect(store.claimNext({ worker: "worker-d", caps })).toBeNull();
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
    expect(store.claimNext({ ...capped, worker: "worker-b" })).toBeNull();
    await store.record(first.attempt_id, submitted, { worker });
    expect(store.claimNext(capped)).toBeNull();
    vi.setSystemTime(new Date("2025-01-03T00:01:00Z"));
    expect(store.claimNext(capped)?.job.ats_job_id).toBe("today");
    expect(store.stats("day")).toEqual([
      { key: "2025-01-02", status: "SUBMITTED", count: 1 },
      { key: "2025-01-03", status: "claimed", count: 1 },
    ]);
  });

  describe("disabling a board", () => {
    const open = { per_company: 3, daily: null };

    it("excludes its open jobs from the queue and claims without deleting them", () => {
      const kept = store.addJob(seed("kept", { score: 1 })).job;
      const off = store.addJob(
        seed("off", { company: "Off Target Example", score: 9 }),
      ).job;
      const slug = "off-target-example";
      expect(store.setBoardEnabled("ashby", slug, false)).toMatchObject({
        board: { slug, status: "disabled" },
        changed: true,
        open_jobs: 1,
        claimed_jobs: 0,
      });
      expect(store.setBoardEnabled("ashby", slug, false).changed).toBe(false);
      expect(store.getBoard("ashby", slug)?.status).toBe("disabled");
      expect(store.previewQueue(open, 10).jobs.map(({ id }) => id)).toEqual([
        kept.id,
      ]);
      expect(store.claimableSlots(open, 10)).toBe(1);
      expect(() =>
        store.claimNext({ worker, caps: open, job_id: off.id }),
      ).toThrow(
        expect.objectContaining({
          code: "CONFLICT",
          details: { job_id: off.id, reason: "board_disabled" },
        }),
      );
      expect(store.getJob(off.id)).toMatchObject({ status: "ready" });
      expect(
        store.screenJobs(() => ({ findings: [] })).map(({ job_id }) => job_id),
      ).not.toContain(off.id);
      expect(store.setBoardEnabled("ashby", slug, true)).toMatchObject({
        board: { status: "active" },
        changed: true,
        unranked_jobs: 0,
        next_step: null,
      });
      expect(store.previewQueue(open, 10).jobs.map(({ id }) => id)).toEqual([
        off.id,
        kept.id,
      ]);
      expect(
        inspect((db) =>
          db
            .prepare(
              "SELECT kind FROM events WHERE kind LIKE 'board.%abled' ORDER BY id",
            )
            .all()
            .map(({ kind }) => kind),
        ),
      ).toEqual(["board.disabled", "board.enabled"]);
    });

    it("leaves jobs unscreened and unranked while disabled and says so on enable", () => {
      const unranked = (status: "new" | "screened", key: string) => {
        const input = seed(key, { company: "Off Target Example" });
        return store.addJob({ ...input, job: { ...input.job, status } }).job;
      };
      const fresh = unranked("new", "fresh");
      const screened = unranked("screened", "screened");
      const slug = "off-target-example";
      expect(store.setBoardEnabled("ashby", slug, false)).toMatchObject({
        unranked_jobs: 2,
        next_step: null,
      });
      store.screenJobs(() => ({ findings: [] }));
      store.rankJobs(() => ({ score: 1, score_breakdown: {} }));
      expect(store.getJob(fresh.id)?.status).toBe("new");
      expect(store.getJob(screened.id)?.status).toBe("screened");
      expect(store.setBoardEnabled("ashby", slug, true)).toMatchObject({
        open_jobs: 2,
        unranked_jobs: 2,
        next_step: "jaf screen && jaf rank",
      });
      store.screenJobs(() => ({ findings: [] }));
      store.setBoardEnabled("ashby", slug, false);
      expect(store.setBoardEnabled("ashby", slug, true)).toMatchObject({
        unranked_jobs: 2,
        next_step: "jaf rank",
      });
    });

    it("leaves a live claim alone and reports it", () => {
      store.addJob(seed("live"));
      const held = claim();
      expect(
        store.setBoardEnabled("ashby", "example-company", false),
      ).toMatchObject({ open_jobs: 1, claimed_jobs: 1 });
      expect(store.getAttempt(held.attempt_id)?.released_at).toBeNull();
      expect(() => store.setBoardEnabled("ashby", "missing", false)).toThrow(
        expect.objectContaining({ code: "NOT_FOUND" }),
      );
    });

    it("keeps a disabled board disabled when it is registered again", () => {
      const spec = {
        ats: "greenhouse",
        slug: "example",
        company: "Example Company",
      } as const;
      const board = { ...spec, url: boardUrl(spec), added_by: "test" };
      store.registerBoard(board);
      store.setBoardEnabled(spec.ats, spec.slug, false);
      store.registerBoard(board);
      expect(store.importBoards([board])).toMatchObject({ existing: 1 });
      expect(store.getBoard(spec.ats, spec.slug)?.status).toBe("disabled");
    });
  });

  describe("recovering a lost claim token", () => {
    const open = { per_company: 3, daily: null };

    it("returns the same worker's open, unmarked attempt without reserving again", () => {
      const first = store.addJob(seed("first", { score: 9 })).job;
      store.addJob(seed("second", { company: "Other Example" }));
      const original = claim();
      const usage = () =>
        inspect((db) =>
          db
            .prepare("SELECT sum(reserved) AS reserved FROM company_caps")
            .get(),
        );
      const before = usage();
      for (const job_id of [undefined, first.id])
        expect(store.claimNext({ worker, caps: open, job_id })).toEqual({
          ...original,
          resumed: true,
        });
      expect(usage()).toEqual(before);
      expect(
        inspect((db) =>
          db
            .prepare(
              "SELECT count(*) AS count FROM events WHERE kind = 'attempt.claim_resumed'",
            )
            .get(),
        ),
      ).toEqual({ count: 2 });
      expect(() =>
        store.claimNext({ worker: "worker-b", caps: open, job_id: first.id }),
      ).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    });

    it("reports rehearsal on a resumed claim when rehearsal began after the claim", () => {
      store.addJob(seed("first"));
      expect(claim()).toMatchObject({ rehearsal: false });
      store.setRehearsal(true);
      expect(claim()).toMatchObject({ resumed: true, rehearsal: true });
    });

    it("claims a different chosen job normally while holding another", () => {
      store.addJob(seed("first", { score: 9 }));
      const second = store.addJob(
        seed("second", { company: "Other Example" }),
      ).job;
      const held = claim();
      const chosen = store.claimNext({
        worker,
        caps: open,
        job_id: second.id,
      });
      expect(chosen).toMatchObject({ resumed: false, job: { id: second.id } });
      expect(chosen?.attempt_id).not.toBe(held.attempt_id);
    });

    it("never resumes a click-marked attempt or another session's attempt", () => {
      store.addJob(seed("first", { score: 9 }));
      store.addJob(seed("second", { company: "Other Example", score: 5 }));
      store.addJob(seed("third", { company: "Third Example" }));
      const marked = claim();
      store.markClick(marked.attempt_id, undefined, undefined, { worker });
      const next = store.claimNext({ worker, caps: open });
      expect(next).toMatchObject({
        resumed: false,
        job: { ats_job_id: "second" },
      });
      inspect((db) =>
        db
          .prepare("UPDATE attempts SET worker_session = 'old' WHERE id = ?")
          .run(next?.attempt_id ?? 0),
      );
      expect(store.claimNext({ worker, caps: open })).toMatchObject({
        resumed: false,
        job: { ats_job_id: "third" },
      });
    });

    it("reclaims a stale attempt instead of resuming it", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      store.addJob(seed("first"));
      const original = claim();
      vi.setSystemTime(new Date("2026-01-01T01:01:00Z"));
      const again = claim();
      expect(again).toMatchObject({ resumed: false, job: original.job });
      expect(again.claim_token).not.toBe(original.claim_token);
    });
  });

  describe("claiming a chosen job", () => {
    const open = { per_company: 3, daily: null };

    function refusal(job_id: number, claimCaps: ClaimCaps = open) {
      try {
        store.claimNext({ worker, caps: claimCaps, job_id });
      } catch (error) {
        return error as { code: string; message: string; details: unknown };
      }
      throw new Error("Expected a refusal");
    }

    it("claims the chosen job instead of the top of the queue", () => {
      const top = store.addJob(seed("top", { score: 9 })).job;
      const chosen = store.addJob(
        seed("chosen", { company: "Other Example", score: 1 }),
      ).job;
      const result = store.claimNext({ worker, caps: open, job_id: chosen.id });
      expect(result?.job).toMatchObject({ id: chosen.id, status: "claimed" });
      expect(store.getJob(top.id)?.status).toBe("ready");
      expect(store.getAttempt(result?.attempt_id ?? 0)).toMatchObject({
        job_id: chosen.id,
        worker,
      });
      expect(
        inspect((db) =>
          db
            .prepare(
              "SELECT payload FROM events WHERE kind = 'attempt.claimed'",
            )
            .get(),
        ),
      ).toEqual({
        payload: JSON.stringify({ job_id: chosen.id, chosen: true }),
      });
      expect(store.claimNext({ worker: "worker-b", caps: open })?.job.id).toBe(
        top.id,
      );
    });

    it("returns NOT_FOUND for an unknown job", () => {
      expect(refusal(404)).toMatchObject({
        code: "NOT_FOUND",
        message: "Job 404 not found.",
      });
    });

    it("refuses while the workspace is stopped", () => {
      store.addJob(seed("top", { score: 9 }));
      const { job } = store.addJob(
        seed("stopped", { company: "Other Example" }),
      );
      store.setStopped(true);
      expect(refusal(job.id)).toMatchObject({ code: "STOPPED" });
      expect(store.getJob(job.id)?.status).toBe("ready");
      store.setStopped(false);
      expect(
        store.claimNext({ worker, caps: open, job_id: job.id })?.job.id,
      ).toBe(job.id);
    });

    it("refuses a job that is already claimed", () => {
      const { job } = store.addJob(seed("taken"));
      store.claimNext({ worker: "worker-b", caps: open, job_id: job.id });
      expect(refusal(job.id)).toMatchObject({
        code: "CONFLICT",
        details: { job_id: job.id, reason: "not_ready", status: "claimed" },
      });
    });

    it("refuses a job that is not ranked", () => {
      const input = seed("unranked");
      input.job.status = "new";
      const { job } = store.addJob(input);
      expect(refusal(job.id)).toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("jaf rank"),
        details: { reason: "not_ready", status: "new" },
      });
    });

    it("refuses a parked job and points to the screening evidence", () => {
      const input = seed("parked");
      input.job.status = "parked";
      const { job } = store.addJob(input);
      expect(refusal(job.id)).toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("jaf screen --json"),
        details: { reason: "not_ready", status: "parked" },
      });
    });

    it("reports a closed posting before its status", () => {
      const { job } = store.addJob(seed("closed"));
      inspect((db) =>
        db
          .prepare(
            "UPDATE jobs SET closed_at = ?, status = 'parked' WHERE id = ?",
          )
          .run("2026-01-01T00:00:00Z", job.id),
      );
      expect(refusal(job.id)).toMatchObject({
        code: "CONFLICT",
        details: { reason: "closed" },
      });
    });

    it("refuses a dismissed job", () => {
      const { job } = store.addJob(seed("dismissed"));
      store.dismissJob(job.id, "Fictional dismissal");
      expect(refusal(job.id)).toMatchObject({
        code: "CONFLICT",
        details: { reason: "dismissed" },
      });
    });

    it("refuses a cross-ATS duplicate of an active claim", () => {
      const first = store.addJob(seed("first")).job;
      const copy = store.addJob(seed("copy", { ats: "lever" })).job;
      store.claimNext({ worker, caps: open, job_id: first.id });
      expect(refusal(copy.id)).toMatchObject({
        code: "CONFLICT",
        details: { reason: "duplicate" },
      });
    });

    it("refuses a job whose ATS is on hold", () => {
      const { job } = store.addJob(seed("held"));
      inspect((db) =>
        db
          .prepare("INSERT INTO ats_holds (ats, until_at) VALUES (?, ?)")
          .run("ashby", "2999-01-01T00:00:00.000Z"),
      );
      expect(refusal(job.id)).toMatchObject({
        code: "CONFLICT",
        details: { reason: "ats_hold", until: "2999-01-01T00:00:00.000Z" },
      });
    });

    it("refuses a job over the company cap", () => {
      store.addJob(seed("one", { score: 2 }));
      const other = store.addJob(seed("two", { title: "Data Engineer" })).job;
      claim();
      expect(refusal(other.id, caps)).toMatchObject({
        code: "CONFLICT",
        details: { reason: "company_cap", used: 1, cap: 1 },
      });
    });

    it("refuses a job over the daily cap", () => {
      store.addJob(seed("one", { score: 2 }));
      const other = store.addJob(seed("two", { company: "Other Example" })).job;
      claim();
      expect(refusal(other.id, { per_company: 3, daily: 1 })).toMatchObject({
        code: "CONFLICT",
        details: { reason: "daily_cap", used: 1, cap: 1 },
      });
      expect(store.getJob(other.id)?.status).toBe("ready");
    });
  });
});

it("keeps existing CV attachments in input mode when opening a legacy database", () => {
  const temp = temporaryWorkspace();
  try {
    seedLegacyDatabase(temp.workspace.db, 8, (db) =>
      db.exec(`
        INSERT INTO boards (id, ats, slug, company, url, added_by)
          VALUES (1, 'ashby', 'example', 'Example Company', 'https://example.com/board', 'test');
        INSERT INTO jobs (id, board_id, ats, ats_job_id, company_norm, title, title_norm, fingerprint,
            url, first_seen_at, score, score_breakdown, status)
          VALUES (1, 1, 'ashby', 'legacy', 'example company', 'Software Engineer', 'software engineer',
            '["example company","software engineer"]', 'https://example.com/legacy',
            '2026-01-01T00:00:00.000Z', 1, '{}', 'claimed');
        INSERT INTO attempts (id, job_id, worker, claim_token, claimed_at,
            released_at, cv_attachment_path)
          VALUES
            (1, 1, 'worker-a', 'active-test-token', '2026-01-01T00:00:00.000Z', NULL, 'staged.pdf'),
            (2, 1, 'worker-a', 'released-test-token', '2026-01-01T00:00:00.000Z',
              '2026-01-01T00:05:00.000Z', NULL);
      `),
    );
    const store = Store.open(temp.workspace);
    try {
      expect(store.getAttempt(1)).toMatchObject({
        cv_attachment_path: "staged.pdf",
        cv_attachment_mode: "input",
      });
      expect(store.getAttempt(2)).toMatchObject({
        cv_attachment_path: null,
        cv_attachment_mode: null,
      });
    } finally {
      store.close();
    }
  } finally {
    temp.cleanup();
  }
});
