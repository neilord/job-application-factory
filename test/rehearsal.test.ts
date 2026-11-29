import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  percentile,
  Store,
  summarizeDurations,
  timingReport,
} from "../src/store/index.js";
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
];
const drafted = {
  status: "DRAFTED",
  evidence: "Completed form before the final submit; no required fields left.",
  answers,
} as const;

describe("rehearsal mode", () => {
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

  it("toggles the marker without touching STOP", () => {
    expect(store.rehearsalStatus()).toEqual({
      rehearsal: false,
      active_rehearsal_attempts: 0,
    });
    expect(store.setRehearsal(true)).toEqual({
      rehearsal: true,
      requeued_jobs: [],
    });
    expect(existsSync(temp.workspace.rehearsal)).toBe(true);
    expect(existsSync(temp.workspace.stop)).toBe(false);
    store.setStopped(true);
    expect(store.setRehearsal(false)).toEqual({
      rehearsal: false,
      requeued_jobs: [],
    });
    expect(existsSync(temp.workspace.rehearsal)).toBe(false);
    expect(existsSync(temp.workspace.stop)).toBe(true);
    expect(store.setupProgress(caps)).toMatchObject({
      stopped: true,
      rehearsal: false,
    });
  });

  it("flags claims and refuses submit markers and submission outcomes", async () => {
    store.addJob(seed("draft"));
    store.setRehearsal(true);
    const { attempt_id, rehearsal } = claim();
    expect(rehearsal).toBe(true);
    expect(store.rehearsalStatus().active_rehearsal_attempts).toBe(1);
    expect(() =>
      store.markClick(attempt_id, undefined, undefined, { worker }),
    ).toThrow(expect.objectContaining({ code: "REHEARSAL" }));
    expect(() => store.assertSubmitAllowed(attempt_id)).toThrow(
      expect.objectContaining({ code: "REHEARSAL" }),
    );
    for (const status of ["SUBMITTED", "SUBMIT_UNCERTAIN"] as const)
      await expect(
        store.record(attempt_id, { ...drafted, status }, { worker }),
      ).rejects.toMatchObject({ code: "REHEARSAL" });
    expect(store.getAttempt(attempt_id)).toMatchObject({
      released_at: null,
      click_marker_at: null,
      rehearsal: true,
    });
    const recorded = await store.record(attempt_id, drafted, { worker });
    expect(recorded).toMatchObject({ status: "DRAFTED", rehearsal: true });
  });

  it("refuses a rehearsal draft while the latest form check lists unanswered required questions", async () => {
    const input = seed("incomplete");
    store.addJob({
      ...input,
      job: {
        ...input.job,
        apply_url: "https://example.com/jobs/incomplete/application",
      },
    });
    store.setRehearsal(true);
    const { attempt_id, job } = claim();
    const sponsor = {
      kind: "buttons",
      label: "Will you require sponsorship?",
      selector: 'input[name="790b5934"]',
    };
    // Another worker's form command never lands on this attempt.
    expect(store.recordFormCompleteness("worker-b", job.url, [sponsor])).toBe(
      null,
    );
    expect(store.recordFormCompleteness(worker, job.url, [sponsor])).toBe(
      attempt_id,
    );
    await expect(
      store.record(attempt_id, drafted, { worker }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/jaf form fill.*re-select/),
      details: { required_unanswered: [sponsor] },
    });
    // NEEDS_USER stays available for questions only the candidate can answer.
    expect(store.getAttempt(attempt_id)?.released_at).toBeNull();
    // An unrelated page never lands on the attempt, so it cannot clear it.
    expect(
      store.recordFormCompleteness(
        worker,
        "https://elsewhere.example/apply",
        [],
      ),
    ).toBe(null);
    // Another page of the job (here the application URL) keeps its own
    // list and does not clear the list of the page with the questions.
    expect(
      store.recordFormCompleteness(
        worker,
        "https://example.com/jobs/incomplete/application",
        [],
      ),
    ).toBe(attempt_id);
    await expect(
      store.record(attempt_id, drafted, { worker }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    // A later check of the same page that finds everything answered allows
    // the draft.
    expect(store.recordFormCompleteness(worker, `${job.url}#top`, [])).toBe(
      attempt_id,
    );
    const recorded = await store.record(attempt_id, drafted, { worker });
    expect(recorded).toMatchObject({ status: "DRAFTED" });
    expect(recorded.warnings).toBeUndefined();
  });

  it("refuses a rehearsal draft when the saved form check cannot be read", async () => {
    store.addJob(seed("garbled"));
    store.setRehearsal(true);
    const { attempt_id, job } = claim();
    store.recordFormCompleteness(worker, job.url, []);
    for (const garbled of ["not json", "[]", '{"x": 1}']) {
      const db = new DatabaseSync(temp.workspace.db);
      db.prepare(
        "UPDATE attempts SET required_unanswered = ? WHERE id = ?",
      ).run(garbled, attempt_id);
      db.close();
      await expect(
        store.record(attempt_id, drafted, { worker }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        details: {
          required_unanswered: [expect.objectContaining({ kind: "unknown" })],
        },
      });
    }
    // A new check replaces the unreadable value.
    store.recordFormCompleteness(worker, job.url, []);
    expect(await store.record(attempt_id, drafted, { worker })).toMatchObject({
      status: "DRAFTED",
    });
  });

  it("warns when a rehearsal draft had no form check and allows other outcomes", async () => {
    store.addJob(seed("unchecked"));
    store.addJob(seed("needs-user"));
    store.setRehearsal(true);
    const first = claim();
    const recorded = await store.record(first.attempt_id, drafted, { worker });
    expect(recorded.warnings).toEqual([
      expect.stringContaining("could not confirm"),
    ]);
    const second = claim();
    store.recordFormCompleteness(worker, second.job.url, [
      { kind: "date", label: "When can you start?", selector: null },
    ]);
    const needsUser = await store.record(
      second.attempt_id,
      {
        status: "NEEDS_USER",
        reason: "The candidate needs to confirm their earliest start date.",
        evidence: "Required question needs the candidate: When can you start?",
        answers,
      },
      { worker },
    );
    expect(needsUser).toMatchObject({ status: "NEEDS_USER" });
  });

  it("does not apply the completeness rule to live attempts", async () => {
    store.addJob(seed("live"));
    const { attempt_id, job } = claim();
    store.recordFormCompleteness(worker, job.url, [
      { kind: "text", label: "Full Name", selector: "#name" },
    ]);
    const recorded = await store.record(attempt_id, drafted, { worker });
    expect(recorded).toMatchObject({ status: "DRAFTED", rehearsal: false });
    expect(recorded.warnings).toBeUndefined();
  });

  it("keeps a rehearsal claim unsubmittable after rehearsal ends and re-queues its draft", async () => {
    store.addJob(seed("late"));
    store.setRehearsal(true);
    const { attempt_id, job } = claim();
    expect(store.setRehearsal(false).requeued_jobs).toEqual([]);
    expect(() =>
      store.markClick(attempt_id, undefined, undefined, { worker }),
    ).toThrow(expect.objectContaining({ code: "REHEARSAL" }));
    await store.record(attempt_id, drafted, { worker });
    expect(store.getJob(job.id)?.status).toBe("ready");
    const again = claim();
    expect(again).toMatchObject({ rehearsal: false, job: { id: job.id } });
  });

  it("leaves closed rehearsal drafts done and counts no caps for drafts", async () => {
    const closed = store.addJob(seed("closed", { score: 2 })).job;
    store.addJob(seed("sibling", { title: "Platform Engineer" }));
    store.setRehearsal(true);
    const first = claim();
    expect(first.job.id).toBe(closed.id);
    await store.record(first.attempt_id, drafted, { worker });
    // per_company is 1: a DRAFTED rehearsal leaves the company slot free.
    const sibling = claim();
    expect(sibling.rehearsal).toBe(true);
    await store.record(sibling.attempt_id, drafted, { worker });
    const db = new DatabaseSync(temp.workspace.db);
    try {
      db.prepare("UPDATE jobs SET closed_at = ? WHERE id = ?").run(
        "2026-03-01T00:00:00.000Z",
        closed.id,
      );
    } finally {
      db.close();
    }
    expect(store.setRehearsal(false).requeued_jobs).toEqual([sibling.job.id]);
    expect(store.getJob(closed.id)?.status).toBe("done");
  });

  it("requeues only open DRAFTED rehearsal jobs and then allows a real submit", async () => {
    const target = store.addJob(seed("target", { score: 3 })).job;
    const skipped = store.addJob(
      seed("skipped", { company: "Skipped Example", score: 2 }),
    ).job;
    store.setRehearsal(true);
    const first = claim();
    expect(first.job.id).toBe(target.id);
    await store.record(first.attempt_id, drafted, { worker });
    const second = claim();
    expect(second.job.id).toBe(skipped.id);
    store.skip(
      second.attempt_id,
      { reason: "FIT", note: "Role needs a different specialty." },
      { worker },
    );
    expect(store.claimNext({ worker, caps })).toBeNull();

    expect(store.setRehearsal(false)).toEqual({
      rehearsal: false,
      requeued_jobs: [target.id],
    });
    expect(store.getJob(skipped.id)?.status).toBe("done");
    // Idempotent: a second off finds nothing new.
    expect(store.setRehearsal(false).requeued_jobs).toEqual([]);

    const real = claim();
    expect(real).toMatchObject({ rehearsal: false, job: { id: target.id } });
    store.markClick(real.attempt_id, undefined, undefined, { worker });
    await store.record(
      real.attempt_id,
      { ...drafted, status: "SUBMITTED", evidence: "Example confirmation" },
      { worker },
    );
    expect(store.getJob(target.id)?.status).toBe("done");
    expect(store.setupProgress(caps).first_application).toBe(true);
    expect(store.setRehearsal(false).requeued_jobs).toEqual([]);
  });

  it("does not count rehearsal outcomes toward the first application", async () => {
    store.addJob(seed("already"));
    store.addJob(seed("live", { company: "Live Example" }));
    store.setRehearsal(true);
    const rehearsal = claim();
    await store.record(
      rehearsal.attempt_id,
      { ...drafted, status: "ALREADY", evidence: "Site says applied before." },
      { worker },
    );
    expect(store.setupProgress(caps).first_application).toBe(false);
    store.setRehearsal(false);
    const live = claim();
    await store.record(
      live.attempt_id,
      { ...drafted, status: "ALREADY", evidence: "Site says applied before." },
      { worker },
    );
    expect(store.setupProgress(caps).first_application).toBe(true);
  });

  it("treats a live claim as rehearsal once the marker is on, unless a click was marked", async () => {
    store.addJob(seed("unmarked"));
    store.addJob(seed("marked", { company: "Marked Example" }));
    const unmarked = claim();
    const marked = claim("worker-b");
    store.markClick(marked.attempt_id, undefined, undefined, {
      worker: "worker-b",
    });
    store.setRehearsal(true);
    expect(() =>
      store.markClick(unmarked.attempt_id, undefined, undefined, { worker }),
    ).toThrow(expect.objectContaining({ code: "REHEARSAL" }));
    await expect(
      store.record(
        unmarked.attempt_id,
        { ...drafted, status: "SUBMITTED" },
        { worker },
      ),
    ).rejects.toMatchObject({ code: "REHEARSAL" });
    expect(
      await store.record(unmarked.attempt_id, drafted, { worker }),
    ).toMatchObject({ rehearsal: true });
    expect(
      await store.record(
        marked.attempt_id,
        { ...drafted, status: "SUBMITTED", evidence: "Example confirmation" },
        { worker: "worker-b" },
      ),
    ).toMatchObject({ status: "SUBMITTED", rehearsal: false });
  });

  it("reports timing for recorded attempts filtered by mode", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    store.addJob(seed("one", { company: "One Example", score: 3 }));
    store.addJob(seed("two", { company: "Two Example", score: 2 }));
    store.addJob(seed("three", { company: "Three Example", score: 1 }));
    vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    store.setRehearsal(true);
    const one = claim();
    vi.setSystemTime(new Date("2026-03-01T10:02:00.000Z"));
    await store.record(one.attempt_id, drafted, { worker });
    const two = claim();
    vi.setSystemTime(new Date("2026-03-01T10:06:00.000Z"));
    store.skip(
      two.attempt_id,
      { reason: "FIT", note: "Role needs a different specialty." },
      { worker },
    );
    store.setRehearsal(false);
    vi.setSystemTime(new Date("2026-03-01T10:30:00.000Z"));
    const three = claim();
    vi.setSystemTime(new Date("2026-03-01T10:31:00.000Z"));
    await store.record(
      three.attempt_id,
      {
        ...drafted,
        status: "NEEDS_USER",
        reason: "The application requires the candidate to sign in.",
        evidence: "Account required.",
      },
      { worker },
    );

    const rehearsal = store.timing("rehearsal");
    expect(rehearsal).toMatchObject({
      mode: "rehearsal",
      attempts: 2,
      in_flight: 0,
      window: {
        start: "2026-03-01T10:00:00.000Z",
        end: "2026-03-01T10:06:00.000Z",
        hours: 0.1,
      },
      attempts_per_hour: 20,
      duration: { median_seconds: 180, min_seconds: 120, max_seconds: 240 },
      by_status: {
        DRAFTED: { count: 1, median_seconds: 120 },
        SKIPPED: { count: 1, median_seconds: 240 },
      },
    });
    expect(store.timing("live")).toMatchObject({
      attempts: 1,
      by_status: { NEEDS_USER: { count: 1, median_seconds: 60 } },
    });
    expect(store.timing("all").attempts).toBe(3);
    expect(store.timing("all", "2026-03-01T10:05:00Z")).toMatchObject({
      since: "2026-03-01T10:05:00.000Z",
      attempts: 1,
      window: { hours: 0.433 },
    });
    expect(() => store.timing("all", "yesterday")).toThrow(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
  });
});

describe("timing math", () => {
  it("interpolates percentiles between closest ranks", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([10], 0.9)).toBe(10);
    expect(percentile([10, 20], 0.5)).toBe(15);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBeCloseTo(9.1);
    expect(summarizeDurations([30, 10, 20])).toEqual({
      median_seconds: 20,
      p90_seconds: 28,
      mean_seconds: 20,
      min_seconds: 10,
      max_seconds: 30,
    });
  });

  it("excludes reclaimed and in-flight attempts from durations and throughput", () => {
    const report = timingReport(
      [
        {
          status: "DRAFTED",
          claimed_at: "2026-03-01T10:00:00.000Z",
          released_at: "2026-03-01T10:10:00.000Z",
        },
        {
          status: null,
          claimed_at: "2026-03-01T10:05:00.000Z",
          released_at: "2026-03-01T11:05:00.000Z",
        },
        {
          status: null,
          claimed_at: "2026-03-01T10:20:00.000Z",
          released_at: null,
        },
        {
          status: "BLOCKED",
          claimed_at: "2026-03-01T10:10:00.000Z",
          released_at: "2026-03-01T10:30:00.000Z",
        },
      ],
      "all",
      null,
    );
    expect(report).toMatchObject({
      attempts: 2,
      reclaimed: 1,
      in_flight: 1,
      window: {
        start: "2026-03-01T10:00:00.000Z",
        end: "2026-03-01T10:30:00.000Z",
        hours: 0.5,
      },
      attempts_per_hour: 4,
      duration: { median_seconds: 900, p90_seconds: 1140 },
    });
    expect(timingReport([], "rehearsal", null)).toMatchObject({
      attempts: 0,
      attempts_per_hour: null,
      window: { start: null, end: null, hours: null },
      duration: { median_seconds: null },
      by_status: {},
    });
  });
});

it("migrates existing attempts as live attempts", () => {
  const temp = temporaryWorkspace();
  try {
    seedLegacyDatabase(temp.workspace.db, 7, (db) =>
      db.exec(`
        INSERT INTO boards (id, ats, slug, company, url, added_by)
          VALUES (1, 'ashby', 'example', 'Example Company', 'https://example.com/board', 'test');
        INSERT INTO jobs (id, board_id, ats, ats_job_id, company_norm, title, title_norm, fingerprint,
            url, first_seen_at, score, score_breakdown, status)
          VALUES (1, 1, 'ashby', 'legacy', 'example company', 'Software Engineer', 'software engineer',
            '["example company","software engineer"]', 'https://example.com/legacy',
            '2026-01-01T00:00:00.000Z', 1, '{}', 'done');
        INSERT INTO attempts (id, job_id, worker, claim_token, claimed_at, released_at, status, claim_fingerprint)
          VALUES (1, 1, 'worker-a', 'legacy-token', '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:05:00.000Z', 'DRAFTED', '["example company","software engineer"]');
      `),
    );
    const store = Store.open(temp.workspace);
    try {
      expect(Store.check(temp.workspace)).toEqual({
        schema_version: migrations.length,
      });
      expect(store.getAttempt(1)).toMatchObject({
        status: "DRAFTED",
        rehearsal: false,
      });
      expect(store.setRehearsal(false).requeued_jobs).toEqual([]);
      expect(store.getJob(1)?.status).toBe("done");
    } finally {
      store.close();
    }
  } finally {
    temp.cleanup();
  }
});
