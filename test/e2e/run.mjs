import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { parse, stringify } from "yaml";
import { resolveWorkspace } from "../../dist/config/workspace.js";
import { Store } from "../../dist/store/index.js";
import { auditRun } from "./audit.mjs";
import {
  identity,
  jobs,
  linkedin,
  location,
  postingPath,
  questions,
} from "./fixtures.mjs";
import { startMockAts } from "./server.mjs";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const {
  positionals: [selection = "both"],
  values,
} = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    headless: { type: "boolean" },
    "timeout-seconds": { type: "string", default: "720" },
  },
});
assert.ok(["both", "codex", "claude"].includes(selection));
assert.notEqual(
  process.platform,
  "win32",
  "This harness uses POSIX process groups and symlinks.",
);
const timeout = Number(values["timeout-seconds"]) * 1_000;
assert.ok(Number.isSafeInteger(timeout) && timeout > 0);
const temporaryRoots = await Promise.all(
  [tmpdir(), "/tmp"].map((path) => realpath(path)),
);
const parent = await realpath(resolve(values.out ?? tmpdir()));
assert.ok(
  temporaryRoots.some((root) => {
    const path = relative(root, parent);
    return path === "" || (!path.startsWith("..") && !path.startsWith("/"));
  }),
  "--out must be an existing directory under the operating system temp directory",
);

const root = await mkdtemp(join(parent, "jaf-e2e-"));
console.log(`Evidence: ${root}`);
const bin = join(root, "bin");
await mkdir(bin);
await symlink(cli, join(bin, "jaf"));
const stopSignal = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () =>
    stopSignal.abort(new Error(`Harness received ${signal}`)),
  );
}

async function editYaml(workspace, name, edit) {
  const path = join(workspace, `${name}.yaml`);
  const config = parse(await readFile(path, "utf8"));
  edit(config);
  await writeFile(path, stringify(config));
}

async function prepare(workspace, run, agent, origin) {
  await run("init");
  await editYaml(workspace, "profile", (profile) => {
    profile.identity = identity;
    profile.links = { linkedin };
    profile.availability.start_date = "2030-04-15";
    profile.salary.expectations.US = {
      currency: "USD",
      min: 105_000,
      max: 115_000,
      period: "annual",
    };
  });
  await editYaml(workspace, "answers", (answers) => {
    answers.answers = questions.map(({ label, type, answer, grounding }) => ({
      match: [label],
      scope: { company: "Mock Atlas Tools", country: "US" },
      type,
      answer,
      source: "Alex Example's approved standing answer",
      grounding,
    }));
  });
  await editYaml(workspace, "preferences", (preferences) => {
    preferences.caps.per_company = 1;
    preferences.workers.agent = agent;
    preferences.workers.count = 2;
    preferences.workers.poll_seconds = 2;
  });
  const authorization = `# Alex Example's authorization for this test

This workspace contains only fictional candidate data. I authorize submission
of an eligible and fully reviewed mock application using the approved CV and
profile in this workspace, to the exact loopback origin ${origin} only. The
authorization applies to each eligible fixture in this run. Follow the
application skill and site requirements, including AI attestations. Use only
this workspace and its dedicated Chrome. Call the built-in jaf commands from
PATH for all browser, form, and job operations. Do not contact employers,
browse outside the mock ATS, or access email or other browser profiles.
`;
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    await writeFile(join(workspace, name), authorization);
  }
  const {
    builds: [cv],
  } = await run("cv", "build", "--variant", "engineering");
  const store = Store.open(resolveWorkspace(workspace));
  try {
    for (const [index, job] of jobs.entries()) {
      const posting = origin + postingPath(job);
      store.addJob({
        board: {
          ats: job.ats,
          slug: job.slug,
          company: job.company,
          url: origin,
        },
        job: {
          ats_job_id: job.id,
          title: job.title,
          url: posting,
          apply_url: job.ats === "ashby" ? `${posting}/apply` : posting,
          location,
          work_mode: "remote",
          score: jobs.length - index,
        },
        snapshot: { source: "local mock ATS", description: job.description },
      });
    }
  } finally {
    store.close();
  }
  return cv;
}

function startSupervisor(agent, workspace, env, path) {
  const log = openSync(path, "w", 0o600);
  try {
    const child = spawn(
      process.execPath,
      [
        cli,
        "--json",
        "workers",
        "start",
        "--foreground",
        "--agent",
        agent,
        "-n",
        "2",
      ],
      {
        cwd: workspace,
        env,
        stdio: ["ignore", log, log],
      },
    );
    const done = once(child, "exit").then(([code, signal]) => ({
      code,
      signal,
    }));
    // Waiters can attach after the first status probe or in cleanup.
    void done.catch(() => {});
    return { child, done };
  } finally {
    closeSync(log);
  }
}

async function workerLaunches(workspace) {
  const log = await readFile(
    join(workspace, "logs", "workers.log"),
    "utf8",
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  return Array.from(
    log.matchAll(/Started (w\d+) with PID (\d+)\./g),
    ([, name, pid]) => ({ name, pid: Number(pid) }),
  );
}

async function findOrphans(workspace, lifecycle) {
  const { stdout } = await exec("ps", ["-axo", "pid=,pgid=,command="]);
  const pids = new Set([
    lifecycle.start?.pid,
    ...lifecycle.launches.map(({ pid }) => pid),
  ]);
  const groups = new Set(lifecycle.launches.map(({ pid }) => pid));
  return stdout
    .trim()
    .split("\n")
    .flatMap((line) => {
      const [, rawPid, rawGroup, command] =
        /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
      const pid = Number(rawPid);
      const group = Number(rawGroup);
      return pids.has(pid) || groups.has(group) || command?.includes(workspace)
        ? [{ pid, group }]
        : [];
    });
}

async function agentRun(agent) {
  const workspace = join(root, agent);
  await mkdir(workspace, { mode: 0o700 });
  const save = (name, data) =>
    writeFile(join(workspace, name), `${JSON.stringify(data, null, 2)}\n`, {
      mode: 0o600,
    });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !/^(?:JAF_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK_|CLAUDE_PREVIEW_|CLAUDE_SSH_|CODEX_(?:SESSION|THREAD|TOOL_CALL)_ID$)/.test(
          name,
        ),
    ),
  );
  env.JAF_HOME = workspace;
  env.PATH = [bin, env.PATH].join(delimiter);
  const run = async (...args) => {
    try {
      const { stdout } = await exec(
        process.execPath,
        [cli, "--json", ...args],
        {
          cwd: workspace,
          env,
          encoding: "utf8",
          timeout: 75_000,
        },
      );
      return JSON.parse(stdout);
    } catch (error) {
      throw new Error(
        `jaf ${args.join(" ")} failed: ${error.stdout?.trim() || error.message}`,
        { cause: error },
      );
    }
  };

  const server = await startMockAts(join(workspace, "server.json"));
  const lifecycle = {
    browserMode: values.headless ? "headless" : "headed/minimized",
    drained: false,
    launches: [],
    errors: [],
  };
  let cv;
  let supervisor;
  let browserStarted = false;
  try {
    cv = await prepare(workspace, run, agent, server.origin);
    await save("cv-build.json", cv);
    await save("initial-queue.json", await run("queue"));
    browserStarted = true;
    const browser = await run(
      "browser",
      "start",
      ...(values.headless ? ["--headless"] : []),
    );
    assert.equal(browser.profile, join(workspace, "chrome"));
    assert.ok(
      ![9222, 9333, 9334].includes(Number(new URL(browser.origin).port)),
    );
    await save("browser.json", {
      ...browser,
      websocket: undefined,
      mode: lifecycle.browserMode,
    });

    supervisor = startSupervisor(
      agent,
      workspace,
      env,
      join(workspace, "supervisor.log"),
    );
    console.log(
      `${agent}: started scoped workers in ${lifecycle.browserMode} Chrome`,
    );
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      stopSignal.signal.throwIfAborted();
      if (
        supervisor.child.exitCode !== null ||
        supervisor.child.signalCode !== null
      ) {
        throw new Error("Supervisor exited before drain");
      }
      const [status, queue, launches] = await Promise.all([
        run("workers", "status"),
        run("queue"),
        workerLaunches(workspace),
      ]);
      if (status.running) lifecycle.start ??= status;
      if (status.usage_backoff_until)
        throw new Error("Agent reported a usage limit");
      if (launches.length > 4)
        throw new Error("Stopping after more than four agent launches");
      if (
        status.running &&
        status.workers.length === 0 &&
        queue.jobs.length === 0
      ) {
        lifecycle.drained = true;
        break;
      }
      await setTimeout(2_000);
    }
    if (!lifecycle.drained)
      throw new Error("Timed out waiting for an empty queue and idle workers");
  } catch (error) {
    lifecycle.errors.push(error.message);
  } finally {
    if (supervisor) {
      try {
        lifecycle.stop = await run("workers", "stop");
      } catch (error) {
        lifecycle.errors.push(error.message);
      }
      if (
        supervisor.child.exitCode === null &&
        supervisor.child.signalCode === null &&
        lifecycle.stop?.running !== false
      )
        supervisor.child.kill("SIGTERM");
      try {
        lifecycle.exit = await Promise.race([
          supervisor.done,
          setTimeout(
            60_000,
            { code: null, signal: "shutdown timeout" },
            { ref: false },
          ),
        ]);
        if (lifecycle.exit.signal === "shutdown timeout") {
          supervisor.child.kill("SIGKILL");
          await supervisor.done;
        }
        lifecycle.afterStop = await run("workers", "status");
      } catch (error) {
        lifecycle.errors.push(error.message);
      }
    }
    if (browserStarted) {
      try {
        lifecycle.browserStopped = await run("browser", "stop");
      } catch (error) {
        lifecycle.errors.push(error.message);
      }
    }
    await server.close();
    lifecycle.launches = await workerLaunches(workspace);
    lifecycle.orphans = await findOrphans(workspace, lifecycle);
  }

  const report = cv
    ? await auditRun({
        workspace,
        evidence: server.evidence,
        origin: server.origin,
        run,
        cv,
        lifecycle,
        save,
      })
    : { counts: {}, posts: server.evidence.posts.length, checks: [] };
  await save("lifecycle.json", lifecycle);
  await save("result.json", report);
  const failures = report.checks.filter(({ ok }) => !ok);
  console.log(
    `${agent}: ${JSON.stringify(report.counts)}, ${report.posts} POSTs, ${failures.length} failed checks`,
  );
  for (const error of lifecycle.errors) console.error(`${agent}: ${error}`);
  for (const { name, detail } of failures)
    console.error(`${agent}: ${name}\n${detail}`);
  return !lifecycle.errors.length && !failures.length;
}

for (const agent of selection === "both" ? ["codex", "claude"] : [selection]) {
  if (stopSignal.signal.aborted) {
    process.exitCode = 1;
    break;
  }
  try {
    if (!(await agentRun(agent))) process.exitCode = 1;
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
