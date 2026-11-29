import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type AgentRun,
  type RunAgentOptions,
  runAgent,
} from "../src/agents/run.js";
import { prepareWorkspace, workersSchema } from "../src/config/index.js";
import { Store } from "../src/store/index.js";
import {
  backoffUntil,
  jafLauncherDir,
  supervise,
} from "../src/workers/supervisor.js";
import { fakeAgents } from "./fake-agent.js";
import { seed, temporaryWorkspace } from "./workspace.js";

let temp: ReturnType<typeof temporaryWorkspace>;
let store: Store;
let abort: AbortController;
const caps = { per_company: 3 };
const claim = (worker = "test-worker") => {
  const result = store.claimNext({ worker, caps });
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
  await store.record(
    claim(),
    {
      status: "BLOCKED",
      reason: "The application page returned HTTP 429.",
      evidence: "HTTP 429",
      answers: [],
    },
    { worker: "test-worker" },
  );
  store.addJob(seed("other-blocked"));
  await store.record(
    claim(),
    {
      status: "BLOCKED",
      reason: "The application requires an account.",
      evidence: "Application requires an account",
      answers: [],
    },
    { worker: "test-worker" },
  );

  vi.setSystemTime(new Date("2026-01-01T00:05Z"));
  const held = store.addJob(
    seed("held", { ats: "workable", title: "Catalog Engineer", score: 8 }),
  ).job;
  const eligible = store.addJob(
    seed("eligible", { title: "Library Engineer" }),
  ).job;
  expect(store.previewQueue(caps, 10).jobs.map(({ id }) => id)).toEqual([
    eligible.id,
  ]);
  expect(store.refreshAtsHolds(30)).toEqual([
    { ats: "workable", until_at: "2026-01-01T00:30:00.000Z" },
  ]);
  expect(store.previewQueue(caps, 10).jobs.map(({ id }) => id)).toEqual([
    eligible.id,
  ]);
  expect(store.getAttempt(claim())?.job_id).toBe(eligible.id);

  vi.setSystemTime(new Date("2026-01-01T00:30Z"));
  expect(store.getAttempt(claim("other-worker"))?.job_id).toBe(held.id);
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
  await store.record(attempt, input, { worker: "test-worker" });
  const markedJob = store.addJob(
    seed("marked", { title: "Catalog Engineer" }),
  ).job;
  const marked = claim();
  store.markClick(marked, undefined, undefined, { worker: "test-worker" });
  await store.record(marked, input, { worker: "test-worker" });
  store.addJob(
    seed("marked-copy", { ats: "lever", title: "Catalog Engineer" }),
  );
  expect(store.previewQueue(caps, 5).jobs).toEqual([]);

  vi.setSystemTime(new Date("2026-01-01T00:29Z"));
  expect(store.requeueAwaitingCode(30).requeued).toEqual([]);
  vi.setSystemTime(new Date("2026-01-01T00:30Z"));
  expect(store.requeueAwaitingCode(30)).toEqual({
    requeued: [attempt],
    uncertain: [marked],
    needs_user: [],
  });
  expect(store.getAttempt(attempt)?.status).toBe("AWAITING_CODE");
  expect(store.getJob(job.id)?.status).toBe("ready");
  expect(store.getJob(markedJob.id)?.status).toBe("done");
  expect(store.getAttempt(marked)?.status).toBe("SUBMIT_UNCERTAIN");
  expect(store.statsReport().summary.uncertain).toBe(1);
  expect(store.previewQueue(caps, 5).jobs.map(({ id }) => id)).toEqual([
    job.id,
  ]);
  expect(store.requeueAwaitingCode(30).requeued).toEqual([]);

  const retry = claim();
  expect(retry).not.toBe(attempt);
  await store.record(
    retry,
    {
      status: "MANUAL",
      reason: "The application requires a candidate attestation.",
      evidence: "Manual review needed",
      answers: [],
    },
    { worker: "test-worker" },
  );
  expect(store.requeueAwaitingCode(30).requeued).toEqual([]);
});

it("restores the worker count and drains workers before restarting an overloaded browser", async () => {
  store.addJob(seed("one", { company: "Example One" }));
  store.addJob(seed("two", { company: "Example Two" }));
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
      ...workersSchema.parse({ agent: "claude", count: 2, max_pages: 1 }),
      poll_seconds: 0.05,
    },
  });
  try {
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    const prompt = launch.mock.calls[0]?.[0].prompt ?? "";
    const skill = JSON.parse(prompt.match(/at ("[^\n]+")\./)?.[1] ?? '""');
    expect(isAbsolute(skill)).toBe(true);
    expect(readFileSync(skill, "utf8")).toContain("jaf-apply");
    expect(prompt).toContain(
      `JAF_HOME is ${JSON.stringify(temp.workspace.root)}`,
    );
    expect(prompt).toContain("`jaf browser start` your first Bash call");
    expect(prompt).toContain("Use the file tools");
    const firstScratch = join(temp.workspace.root, "workers", "w1", "tmp");
    const secondScratch = join(temp.workspace.root, "workers", "w2", "tmp");
    expect(prompt).toContain(JSON.stringify(firstScratch));
    expect(launch.mock.calls[0]?.[0]).toMatchObject({
      cwd: temp.workspace.root,
      permission: workersSchema.parse({}).permission,
      env: {
        JAF_WORKER: "w1",
        JAF_HOME: temp.workspace.root,
        JAF_WORKER_TMP: firstScratch,
        JAF_CDP_URL: firstEndpoint,
      },
    });
    expect(launch.mock.calls[1]?.[0].env?.JAF_WORKER).toBe("w2");
    expect(launch.mock.calls[1]?.[0].env?.JAF_WORKER_TMP).toBe(secondScratch);
    const answers = join(firstScratch, "answers-1.json");
    writeFileSync(answers, "[]");
    writeFileSync(join(secondScratch, "edits-2.json"), "[]");
    // The packaged skill sits outside the workspace cwd.
    expect(launch.mock.calls[0]?.[0].readDirs).toEqual([dirname(skill)]);
    // Workers run `jaf` from PATH even when only a source build exists.
    expect(launch.mock.calls[0]?.[0].env?.PATH?.split(delimiter)[0]).toBe(
      join(temp.workspace.root, "bin"),
    );

    health = { ...health, pages: 2 };
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(4));
    expect(browser.restart).toHaveBeenCalledOnce();
    expect(launch.mock.calls[2]?.[0].env?.JAF_CDP_URL).toBe(secondEndpoint);
    expect(existsSync(answers)).toBe(false);
    store.setStopped(true);
    await done;
    expect(children).toBe(0);
    expect(existsSync(firstScratch)).toBe(false);
    expect(existsSync(secondScratch)).toBe(false);
    expect(report).toHaveBeenLastCalledWith([]);
  } finally {
    abort.abort();
    await done;
  }
});

it("recovers a down browser and persists the usage pause across supervisors", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00Z"));
  store.addJob(seed("work"));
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
  const inspect = vi.fn(async () => health);
  await supervise({
    ...options,
    signal: next.signal,
    browser: { ...browser, inspect },
    report() {
      next.abort();
    },
  });
  expect(inspect).not.toHaveBeenCalled();
  expect(launch).toHaveBeenCalledOnce();
  expect(backoffUntil(temp.workspace, "claude")).toBe(0);
});

it("keeps an empty supervisor idle across ticks", async () => {
  const launch = vi.fn(() => ({
    pid: 1,
    done: Promise.resolve({ exitCode: 0, usageLimited: false, output: "" }),
    kill() {},
  }));
  const log = vi.fn();
  let ticks = 0;
  const original = store.reclaimStale.bind(store);
  vi.spyOn(store, "reclaimStale").mockImplementation((minutes) => {
    if (++ticks === 3) abort.abort();
    return original(minutes);
  });
  await supervise({
    workspace: temp.workspace,
    store,
    signal: abort.signal,
    settings: { ...workersSchema.parse({}), poll_seconds: 0 },
    browser: {
      inspect: async () => ({ pages: 1, endpoint: "http://127.0.0.1:58005" }),
      restart: vi.fn(),
    },
    launch,
    log,
    report() {},
  });
  expect(launch).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/idle/i));
});

it("limits pre-click verification retries and records NEEDS_USER", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00Z"));
  const { job } = store.addJob(seed("verification"));
  for (let index = 0; index <= 2; index++) {
    const attempt = claim();
    await store.record(
      attempt,
      {
        status: "AWAITING_CODE",
        evidence: "Waiting for verification",
        answers: [],
      },
      { worker: "test-worker" },
    );
    vi.setSystemTime(Date.now() + 30 * 60_000);
    const result = store.requeueAwaitingCode(30);
    if (index < 2) {
      expect(result.requeued).toEqual([attempt]);
      expect(store.getAttempt(attempt)?.status).toBe("AWAITING_CODE");
    } else {
      expect(result.needs_user).toEqual([attempt]);
      expect(store.getAttempt(attempt)).toMatchObject({
        status: "NEEDS_USER",
        reason: expect.stringContaining(
          "Verification still needs the candidate",
        ),
      });
      expect(store.getJob(job.id)?.status).toBe("done");
      expect(store.previewQueue(caps, 1).jobs).toEqual([]);
    }
  }
});

it.each(["held", "daily", "company", "stopped"] as const)(
  "leaves the supervisor idle for %s queues",
  async (condition) => {
    const cap = { daily: condition === "daily" ? 0 : null, per_company: 1 };
    if (condition === "held" || condition === "company") {
      store.addJob(seed("original"));
      await store.record(
        claim(),
        {
          status: condition === "held" ? "BLOCKED" : "SUBMITTED",
          reason:
            condition === "held"
              ? "Application page returned HTTP 429."
              : undefined,
          evidence: condition === "held" ? "HTTP 429" : "Received",
          answers: [],
        },
        { worker: "test-worker" },
      );
    }
    if (condition === "stopped") store.setStopped(true);
    store.addJob(seed("candidate", { title: "Another Role" }));
    const launch = vi.fn();
    const inspect = vi.fn();
    const log = vi.fn();
    const result = supervise({
      workspace: temp.workspace,
      store,
      signal: abort.signal,
      settings: workersSchema.parse({}),
      caps: cap,
      browser: { inspect, restart: vi.fn() },
      launch,
      log,
      report() {
        abort.abort();
      },
    });
    await result;
    expect(launch).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
    if (condition !== "stopped")
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/idle/i));
  },
);

it.each([
  "STOP",
  "stop request",
  "browser overload",
  "endpoint change",
] as const)(
  "lets marked work finish when draining after %s",
  async (trigger) => {
    store.addJob(seed("marked"));
    store.addJob(seed("unmarked", { company: "Another Example" }));
    const session = "drain-test";
    let health = { pages: 1, endpoint: "http://127.0.0.1:58006" };
    const restart = vi.fn(async () => {
      expect(store.getAttempt(1)?.status).toBe("SUBMITTED");
      health = { pages: 1, endpoint: "http://127.0.0.1:58007" };
      abort.abort();
    });
    const markedKilled = vi.fn();
    const unmarkedKilled = vi.fn();
    const started = Promise.withResolvers<void>();
    const recorded = Promise.withResolvers<void>();
    const launch = vi.fn(({ env }: RunAgentOptions) => {
      const worker = env?.JAF_WORKER ?? "";
      const isMarked = worker === "w1";
      const attempt = store.claimNext({
        worker,
        caps,
        worker_session: session,
      });
      if (!attempt) throw new Error("Expected a claim");
      const completed = Promise.withResolvers<Awaited<AgentRun["done"]>>();
      const exit = () =>
        completed.resolve({ exitCode: null, usageLimited: false, output: "" });
      if (isMarked)
        store.markClick(attempt.attempt_id, undefined, undefined, { worker });
      else started.resolve();
      if (isMarked) void recorded.promise.then(exit);
      return {
        pid: isMarked ? 1 : 2,
        done: completed.promise,
        kill() {
          (isMarked ? markedKilled : unmarkedKilled)();
          exit();
        },
      };
    });
    const done = supervise({
      workspace: temp.workspace,
      store,
      session,
      signal: abort.signal,
      settings: {
        ...workersSchema.parse({ count: 2, max_pages: 1 }),
        poll_seconds: 0.01,
      },
      browser: { inspect: async () => health, restart },
      launch,
      log() {},
      report() {},
    });
    try {
      await started.promise;
      if (trigger === "STOP") store.setStopped(true);
      if (trigger === "stop request") abort.abort();
      if (trigger === "browser overload") health = { ...health, pages: 2 };
      if (trigger === "endpoint change")
        health = { ...health, endpoint: "http://127.0.0.1:58007" };
      await vi.waitFor(() => expect(unmarkedKilled).toHaveBeenCalledOnce(), {
        timeout: 2_000,
      });
      expect(markedKilled).not.toHaveBeenCalled();
      expect(restart).not.toHaveBeenCalled();
      await vi.waitFor(
        () => expect(store.getAttempt(2)?.released_at).not.toBeNull(),
        { timeout: 2_000 },
      );
      expect(store.getJob(2)?.status).toBe("ready");
      expect(() =>
        store.claimNext({ worker: "w1", caps, worker_session: session }),
      ).toThrow(/stopped|draining/i);
      if (trigger === "endpoint change") abort.abort();
      await store.record(
        1,
        {
          status: "SUBMITTED",
          evidence: "Received",
          answers: [],
        },
        { worker: "w1" },
      );
      recorded.resolve();
      await done;
      expect(store.getAttempt(1)?.status).toBe("SUBMITTED");
      expect(markedKilled).not.toHaveBeenCalled();
      expect(restart).toHaveBeenCalledTimes(
        trigger === "browser overload" ? 1 : 0,
      );
    } finally {
      abort.abort();
      recorded.resolve();
      await done;
    }
  },
);

it("finalizes an interrupted marked attempt when its drain deadline expires", async () => {
  store.addJob(seed("marked"));
  const done = Promise.withResolvers<Awaited<AgentRun["done"]>>();
  const kill = vi.fn(() =>
    done.resolve({ exitCode: null, usageLimited: false, output: "" }),
  );
  await supervise({
    workspace: temp.workspace,
    store,
    signal: abort.signal,
    settings: { ...workersSchema.parse({}), drain_grace_minutes: 0 },
    browser: {
      inspect: async () => ({ pages: 1, endpoint: "http://127.0.0.1:58008" }),
      restart: vi.fn(),
    },
    launch() {
      const attempt = store.claimNext({ worker: "w1", caps });
      if (!attempt) throw new Error("Expected a claim");
      store.markClick(attempt.attempt_id, undefined, undefined, {
        worker: "w1",
      });
      abort.abort();
      return { pid: 1, done: done.promise, kill };
    },
    log() {},
    report() {},
  });
  expect(kill).toHaveBeenCalledOnce();
  expect(store.getAttempt(1)?.status).toBe("SUBMIT_UNCERTAIN");
});

it("logs a failed poll, then prunes idle worker tabs before considering a restart", async () => {
  store.addJob(seed("candidate"));
  const preview = store.claimableSlots.bind(store);
  vi.spyOn(store, "claimableSlots")
    .mockImplementationOnce(() => {
      throw new Error("temporary store error");
    })
    .mockImplementation(preview);
  const endpoint = "http://127.0.0.1:58009";
  const browser = {
    inspect: vi
      .fn(async () => ({ pages: 1, endpoint }))
      .mockResolvedValueOnce({ pages: 2, endpoint }),
    closeTabs: vi.fn(async () => {}),
    restart: vi.fn(),
  };
  const log = vi.fn();
  const launch = vi.fn(() => {
    abort.abort();
    return {
      pid: 1,
      done: Promise.resolve({ exitCode: 0, usageLimited: false, output: "" }),
      kill() {},
    };
  });
  await supervise({
    workspace: temp.workspace,
    store,
    signal: abort.signal,
    settings: { ...workersSchema.parse({ max_pages: 1 }), poll_seconds: 0 },
    browser,
    launch,
    log,
    report() {},
  });
  expect(log).toHaveBeenCalledWith(
    expect.stringContaining("temporary store error"),
  );
  expect(browser.closeTabs).toHaveBeenCalledWith(temp.workspace, "w1");
  expect(browser.restart).not.toHaveBeenCalled();
  expect(launch).toHaveBeenCalledOnce();
});

it.skipIf(process.platform === "win32")(
  "writes a jaf launcher for this build into the workspace",
  () => {
    const dir = jafLauncherDir(temp.workspace);
    const launcher = join(dir, "jaf");
    const script = readFileSync(launcher, "utf8");
    expect(script.startsWith("#!/bin/sh\nexec ")).toBe(true);
    expect(script).toContain(JSON.stringify(process.execPath));
    expect(script).toMatch(/cli[\\/]index\.js" "\$@"\n$/);
    expect(statSync(launcher).mode & 0o777).toBe(0o700);
  },
);
