import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type RunAgentOptions, runAgent } from "../src/agents/run.js";
import { prepareWorkspace, workersSchema } from "../src/config/index.js";
import { Store } from "../src/store/index.js";
import { backoffUntil, supervise } from "../src/workers/supervisor.js";
import { fakeAgents } from "./fake-agent.js";
import { seed, temporaryWorkspace } from "./workspace.js";

let temp: ReturnType<typeof temporaryWorkspace>;
let store: Store;
let abort: AbortController;
const caps = { per_company: 3 };
const claim = () => {
  const result = store.claimNext({ worker: "test-worker", caps });
  if (!result) throw new Error("Expected an eligible claim");
  return result.attempt_id;
};

beforeEach(() => {
  temp = temporaryWorkspace();
  prepareWorkspace(temp.workspace);
  store = Store.open(temp.workspace, { create: true });
  abort = new AbortController();
});

afterEach(() => {
  vi.useRealTimers();
  store.close();
  temp.cleanup();
});

it("applies a rate-limit hold only to the affected ATS and expires it from the outcome time", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00Z"));
  store.addJob(seed("blocked", { ats: "workable" }));
  await store.record(claim(), {
    status: "BLOCKED",
    evidence: "HTTP 429",
    answers: [],
  });
  store.addJob(seed("other-blocked"));
  await store.record(claim(), {
    status: "BLOCKED",
    evidence: "Application requires an account",
    answers: [],
  });

  vi.setSystemTime(new Date("2026-01-01T00:05Z"));
  const held = store.addJob(
    seed("held", { ats: "workable", title: "Catalog Engineer", score: 8 }),
  ).job;
  const eligible = store.addJob(
    seed("eligible", { title: "Library Engineer" }),
  ).job;
  expect(store.refreshAtsHolds(30)).toEqual([
    { ats: "workable", until_at: "2026-01-01T00:30:00.000Z" },
  ]);
  expect(store.previewQueue(caps, 10).jobs.map(({ id }) => id)).toEqual([
    eligible.id,
  ]);
  expect(store.getAttempt(claim())?.job_id).toBe(eligible.id);

  vi.setSystemTime(new Date("2026-01-01T00:30Z"));
  expect(store.getAttempt(claim())?.job_id).toBe(held.id);
  expect(store.refreshAtsHolds(30)).toEqual([]);
});

it("re-queues only eligible pre-click code attempts and preserves the old outcome", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00Z"));
  const job = store.addJob(seed("first")).job;
  const attempt = claim();
  const input = {
    status: "AWAITING_CODE" as const,
    evidence: "Email code requested",
    answers: [],
  };
  await store.record(attempt, input);
  const markedJob = store.addJob(
    seed("marked", { title: "Catalog Engineer" }),
  ).job;
  const marked = claim();
  store.markClick(marked);
  await store.record(marked, input);
  store.addJob(
    seed("marked-copy", { ats: "lever", title: "Catalog Engineer" }),
  );
  expect(store.previewQueue(caps, 5).jobs).toEqual([]);

  vi.setSystemTime(new Date("2026-01-01T00:29Z"));
  expect(store.requeueAwaitingCode(30)).toEqual([]);
  vi.setSystemTime(new Date("2026-01-01T00:30Z"));
  expect(store.requeueAwaitingCode(30)).toEqual([attempt]);
  expect(store.getAttempt(attempt)?.status).toBe("AWAITING_CODE");
  expect(store.getJob(job.id)?.status).toBe("ready");
  expect(store.getJob(markedJob.id)?.status).toBe("done");
  expect(store.previewQueue(caps, 5).jobs.map(({ id }) => id)).toEqual([
    job.id,
  ]);
  expect(store.requeueAwaitingCode(30)).toEqual([]);

  const retry = claim();
  expect(retry).not.toBe(attempt);
  await store.record(retry, {
    status: "MANUAL",
    evidence: "Manual review needed",
    answers: [],
  });
  expect(store.requeueAwaitingCode(30)).toEqual([]);
});

it("restores the worker count and drains workers before restarting an overloaded browser", async () => {
  const fake = fakeAgents(temp.workspace.root);
  const firstEndpoint = "http://127.0.0.1:58001";
  const secondEndpoint = "http://127.0.0.1:58002";
  let health = { pages: 1, endpoint: firstEndpoint };
  let children = 0;
  const browser = {
    inspect: vi.fn(async () => health),
    restart: vi.fn(async () => {
      expect(children).toBe(0);
      health = { pages: 1, endpoint: secondEndpoint };
    }),
  };
  const launch = vi.fn((options: RunAgentOptions) => {
    const run = runAgent({
      ...options,
      env: {
        ...options.env,
        ...fake.env,
        JAF_TEST_AGENT_MODE: "hold",
      },
    });
    children++;
    return {
      ...run,
      done: run.done.finally(() => {
        children--;
      }),
    };
  });
  const report = vi.fn();
  const done = supervise({
    workspace: temp.workspace,
    store,
    signal: abort.signal,
    log() {},
    report,
    browser,
    launch,
    settings: {
      ...workersSchema.parse({ count: 2, max_pages: 1 }),
      poll_seconds: 0.05,
    },
  });
  try {
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    const prompt = launch.mock.calls[0]?.[0].prompt ?? "";
    const skill = JSON.parse(prompt.match(/at ("[^\n]+")\./)?.[1] ?? '""');
    expect(isAbsolute(skill)).toBe(true);
    expect(readFileSync(skill, "utf8")).toContain("jaf-apply");
    expect(launch.mock.calls[0]?.[0]).toMatchObject({
      permission: "safe",
      env: {
        JAF_WORKER: "w1",
        JAF_HOME: temp.workspace.root,
        JAF_CDP_URL: firstEndpoint,
      },
    });
    expect(launch.mock.calls[1]?.[0].env?.JAF_WORKER).toBe("w2");

    health = { ...health, pages: 2 };
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(4));
    expect(browser.restart).toHaveBeenCalledOnce();
    expect(launch.mock.calls[2]?.[0].env?.JAF_CDP_URL).toBe(secondEndpoint);
    store.setStopped(true);
    await done;
    expect(children).toBe(0);
    expect(report).toHaveBeenLastCalledWith([]);
  } finally {
    abort.abort();
    await done;
  }
});

it("recovers a down browser and persists the usage pause across supervisors", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00Z"));
  const health = { pages: 1, endpoint: "http://127.0.0.1:58003" };
  const browser = {
    inspect: vi
      .fn(async () => health)
      .mockRejectedValueOnce(new Error("CDP down")),
    restart: vi.fn(async () => {}),
  };
  // The agent runner tests cover recognizing a usage limit in subprocess output.
  const launch = vi.fn(() => ({
    pid: 1,
    done: Promise.resolve({ exitCode: 1, usageLimited: true, output: "" }),
    kill() {},
  }));
  const options = {
    workspace: temp.workspace,
    store,
    browser,
    launch,
    settings: {
      ...workersSchema.parse({ usage_backoff_minutes: 5 }),
      poll_seconds: 0,
    },
    log() {},
    report() {},
  };
  await supervise({
    ...options,
    signal: abort.signal,
    report(workers) {
      if (!workers.length) abort.abort();
    },
  });
  expect(browser.restart).toHaveBeenCalledOnce();
  expect(backoffUntil(temp.workspace, "codex")).toBe(
    Date.parse("2026-01-01T00:05Z"),
  );

  const next = new AbortController();
  const inspect = vi
    .fn(async () => health)
    .mockResolvedValueOnce(health)
    .mockImplementationOnce(async () => {
      // Reaching the second tick proves the first tick had a chance to launch.
      next.abort();
      return health;
    });
  await supervise({
    ...options,
    signal: next.signal,
    browser: { ...browser, inspect },
  });
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(launch).toHaveBeenCalledOnce();
  expect(backoffUntil(temp.workspace, "claude")).toBe(0);
});
