import { execFile } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type AgentRun, runAgent } from "../agents/run.js";
import { listPages, restartBrowser, withBrowser } from "../browser/index.js";
import { type WorkspacePaths, workerEffortSchema } from "../config/index.js";
import { scrubText } from "../export/privacy.js";
import {
  type ClaimCaps,
  type Store,
  staleClaimMinutes,
} from "../store/index.js";
import type { WorkerSettings } from "./settings.js";

const skill = fileURLToPath(new URL("../../skill/SKILL.md", import.meta.url));
const cli = fileURLToPath(new URL("../cli/index.js", import.meta.url));

/**
 * Workers are told to run `jaf` from PATH. A source checkout has no global
 * install, so put a launcher for this exact build first on the worker's PATH.
 */
export function jafLauncherDir(workspace: WorkspacePaths): string {
  const dir = join(workspace.root, "bin");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const quote = (value: string) => JSON.stringify(value);
  if (process.platform === "win32") {
    writeFileSync(
      join(dir, "jaf.cmd"),
      `@echo off\r\n${quote(process.execPath)} ${quote(cli)} %*\r\n`,
      { mode: 0o700 },
    );
  } else {
    const path = join(dir, "jaf");
    writeFileSync(
      path,
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(cli)} "$@"\n`,
      { mode: 0o700 },
    );
    chmodSync(path, 0o700);
  }
  return dir;
}
const exec = promisify(execFile);
const defaultCaps = { per_company: 3 };

interface BrowserHealth {
  pages: number;
  endpoint: string;
  identity?: string;
}

export const workerBrowser = {
  async inspect(workspace: WorkspacePaths): Promise<BrowserHealth> {
    return withBrowser(workspace, async (cdp) => {
      const pages = await listPages(cdp);
      const url = new URL(cdp.url);
      url.protocol = "http:";
      return { pages: pages.length, endpoint: url.origin, identity: cdp.url };
    });
  },
  restart: restartBrowser,
  async closeTabs(workspace: WorkspacePaths, worker: string) {
    // Use the same ownership-aware path as the interactive CLI.
    const env: NodeJS.ProcessEnv = { ...process.env, JAF_HOME: workspace.root };
    for (const key of Object.keys(env))
      if (key.toUpperCase() === "JAF_WORKER") delete env[key];
    await exec(
      process.execPath,
      [cli, "browser", "close-tabs", "--worker", worker],
      {
        cwd: workspace.root,
        env,
        timeout: 10_000,
        windowsHide: true,
      },
    );
  },
};

export function workerLog(workspace: WorkspacePaths, worker?: string) {
  return join(workspace.logs, worker ? `worker-${worker}.log` : "workers.log");
}

function backoffFile(workspace: WorkspacePaths, agent: string) {
  return join(workspace.logs, `workers-${agent}.backoff`);
}

export function backoffUntil(workspace: WorkspacePaths, agent: string) {
  try {
    const until = Date.parse(
      readFileSync(backoffFile(workspace, agent), "utf8"),
    );
    return Number.isFinite(until) && until > Date.now() ? until : 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return 0;
  }
}

interface SupervisorOptions {
  workspace: WorkspacePaths;
  settings: WorkerSettings;
  caps?: ClaimCaps;
  session?: string;
  store: Pick<
    Store,
    | "markedWorkers"
    | "claimedSince"
    | "claimableSlots"
    | "reclaimStale"
    | "reclaimWorkers"
    | "refreshAtsHolds"
    | "requeueAwaitingCode"
    | "setWorkerDrain"
  >;
  signal: AbortSignal;
  log(message: string): void;
  report(workers: { name: string; pid: number }[]): void;
  browser?: {
    inspect(workspace: WorkspacePaths): Promise<BrowserHealth>;
    restart(workspace: WorkspacePaths): Promise<unknown>;
    closeTabs?(workspace: WorkspacePaths, worker: string): Promise<unknown>;
  };
  launch?: typeof runAgent;
}

export function workspaceStopped(workspace: WorkspacePaths) {
  return Boolean(lstatSync(workspace.stop, { throwIfNoEntry: false }));
}

export function workspaceRehearsal(workspace: WorkspacePaths) {
  return Boolean(lstatSync(workspace.rehearsal, { throwIfNoEntry: false }));
}

interface RunningWorker {
  run: AgentRun;
  done: Promise<void>;
  exited: boolean;
  terminating: boolean;
}

function describeError(error: unknown): string {
  return error instanceof Error ? scrubText(error.message) : String(error);
}

export async function supervise({
  workspace,
  settings,
  caps = defaultCaps,
  session,
  store,
  signal,
  log,
  report,
  browser = workerBrowser,
  launch = runAgent,
}: SupervisorOptions): Promise<void> {
  const workers = new Map<string, RunningWorker>();
  const active = () =>
    [...workers].map(([name, { run }]) => ({ name, pid: run.pid }));
  const names = Array.from(
    { length: settings.count },
    (_, index) => `w${index + 1}`,
  );
  const stopped = () => signal.aborted || workspaceStopped(workspace);
  const effort = workerEffortSchema.safeParse(settings.effort);
  const grace = settings.drain_grace_minutes * 60_000;
  let browserIdentity: string | undefined;
  let pausedUntil = backoffUntil(workspace, settings.agent);
  let noProgressUntil = 0;
  let noProgressDelay = 0;
  let idle = false;
  const launcherDir = jafLauncherDir(workspace);

  function lifecycle(name: string, message: string) {
    log(message);
    appendFileSync(
      workerLog(workspace, name),
      `${new Date().toISOString()} ${message}\n`,
      { mode: 0o600 },
    );
  }

  function reclaimExited() {
    const exited = [...workers]
      .filter(([, worker]) => worker.exited)
      .map(([name]) => name);
    if (!exited.length) return;
    const result = store.reclaimWorkers(exited, session);
    if (result.requeued.length || result.uncertain.length)
      log(`Reclaimed exited workers' attempts ${JSON.stringify(result)}.`);
    for (const name of exited) workers.delete(name);
    report(active());
  }

  async function drain() {
    if (!workers.size) return;
    if (session) store.setWorkerDrain(session);
    const deadline = performance.now() + grace;
    for (;;) {
      const current = [...workers];
      const marked = new Set(
        store.markedWorkers(
          current.map(([name]) => name),
          session,
        ),
      );
      const expired = performance.now() >= deadline;
      for (const [name, worker] of current) {
        if ((!marked.has(name) || expired) && !worker.terminating) {
          worker.terminating = true;
          worker.run.kill();
        }
      }
      const settled = Promise.all(current.map(([, worker]) => worker.done));
      if (!marked.size || expired) {
        await settled;
        reclaimExited();
        return;
      }
      await Promise.race([
        settled,
        setTimeout(Math.min(100, deadline - performance.now())),
      ]);
      reclaimExited();
      if (!workers.size) return;
    }
  }

  function launchWorker(name: string, endpoint: string) {
    const start = performance.now();
    const launchedAt = new Date().toISOString();
    const scratch = join(workspace.root, "workers", name, "tmp");
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    const run = launch({
      agent: settings.agent,
      ...(settings.model ? { model: settings.model } : {}),
      ...(effort.success ? { effort: effort.data } : {}),
      // Earlier preferences allowed CLI-specific effort values.
      ...(!effort.success && settings.agent === "codex" && settings.effort
        ? {
            extraArgs: [
              "-c",
              `model_reasoning_effort=${JSON.stringify(settings.effort)}`,
            ],
          }
        : {}),
      permission: settings.permission,
      readDirs: [dirname(skill)],
      prompt: [
        `Read and follow the packaged application skill at ${JSON.stringify(skill)}.`,
        `Use JAF_WORKER (${name}) for claims. JAF_HOME is ${JSON.stringify(workspace.root)}. Use the workspace browser at JAF_CDP_URL.`,
        `Save all temporary edit and answer JSON in JAF_WORKER_TMP (${JSON.stringify(scratch)}). Pass absolute paths to jaf.`,
        ...(settings.agent === "claude" && settings.permission === "scoped"
          ? [
              "Scoped Claude Code permits standalone jaf Bash calls. After reading the skill, make `jaf browser start` your first Bash call. Use the worker name and paths given above as literal arguments. Use the file tools to read workspace files and write edit and answer JSON. Skip shell preflight commands and pipelines.",
            ]
          : []),
        "Use jaf from PATH for shell commands. Keep the claim token returned by next and pass --claim-token to guarded commands.",
        "Follow the skill's authorization and submit safeguards. For MANUAL, NEEDS_USER, and BLOCKED, pass --reason naming the field or step and what blocked it. If the site rate-limits a claim, stop on that site and record BLOCKED with the observed rate-limit evidence. Exit when the queue is empty or the workspace is stopped.",
        "Each claim reports rehearsal. When it is true, follow the skill's rehearsal rules: fill and review the whole form but never submit, send, or click a final submit control, then run jaf form check and record DRAFTED with a screenshot and evidence only when its required_unanswered list is empty (otherwise answer them, or record NEEDS_USER with --reason naming them). jaf refuses mark-click and form submit with REHEARSAL; never work around it.",
      ].join("\n"),
      cwd: workspace.root,
      ...(settings.log_transcripts
        ? { logFile: workerLog(workspace, name) }
        : {}),
      captureOutput: false,
      env: {
        PATH: [launcherDir, process.env.PATH ?? ""]
          .filter(Boolean)
          .join(delimiter),
        JAF_WORKER: name,
        JAF_HOME: workspace.root,
        JAF_WORKER_TMP: scratch,
        JAF_CDP_URL: endpoint,
        JAF_CLAIM_TOKEN: "",
        ...(session ? { JAF_WORKER_SESSION: session } : {}),
      },
      onSpawn(pid) {
        report([...active(), { name, pid }]);
      },
    });
    const done = run.done
      .then(
        ({ exitCode, usageLimited }) => {
          lifecycle(name, `${name} exited (${exitCode ?? "signal"}).`);
          if (usageLimited) {
            pausedUntil = Date.now() + settings.usage_backoff_minutes * 60_000;
            const until = new Date(pausedUntil).toISOString();
            writeFileSync(backoffFile(workspace, settings.agent), until, {
              mode: 0o600,
            });
            log(
              `${settings.agent} reported a usage limit. Pausing launches until ${until}.`,
            );
          } else if (
            !workers.get(name)?.terminating &&
            exitCode !== null &&
            (performance.now() - start < 5_000 ||
              (!stopped() && !store.claimedSince(name, launchedAt)))
          ) {
            // Fast exits, or exits without a claim, can indicate an unusable
            // CLI, denied permission, missing auth, or a missing jaf command.
            noProgressDelay = Math.min(
              300_000,
              Math.max(15_000, noProgressDelay * 2),
            );
            noProgressUntil = performance.now() + noProgressDelay;
            log(
              `${name} exited without claiming a job. Pausing launches for ${noProgressDelay / 1_000} seconds. Set workers.log_transcripts: true to see why.`,
            );
          } else {
            noProgressDelay = 0;
          }
        },
        (error: unknown) =>
          lifecycle(name, `${name} failed. ${describeError(error)}`),
      )
      .finally(() => {
        try {
          rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
        } catch (error) {
          log(
            `Could not remove ${name}'s scratch directory. ${describeError(error)}`,
          );
        }
        const worker = workers.get(name);
        if (worker) worker.exited = true;
        reclaimExited();
      })
      .catch((error: unknown) => {
        log(`Could not finish worker cleanup. ${describeError(error)}`);
      });
    workers.set(name, { run, done, exited: false, terminating: false });
    lifecycle(name, `Started ${name} with PID ${run.pid}.`);
  }

  async function tick() {
    reclaimExited();
    const reclaimed = store.reclaimStale(staleClaimMinutes);
    if (reclaimed.requeued.length || reclaimed.uncertain.length)
      log(`Reclaimed attempts ${JSON.stringify(reclaimed)}.`);
    store.refreshAtsHolds(settings.rate_limit_hold_minutes);
    const verification = store.requeueAwaitingCode(
      settings.awaiting_code_retry_minutes,
      settings.awaiting_code_max_retries,
    );
    if (Object.values(verification).some((ids) => ids.length))
      log(
        `Processed pending verification attempts ${JSON.stringify(verification)}.`,
      );
    if (stopped()) return;

    const available = names.filter((name) => !workers.has(name));
    let queued = available.length
      ? store.claimableSlots(caps, available.length)
      : 0;
    if (available.length && !queued) {
      if (!idle) log("Idle. No claimable jobs.");
      idle = true;
    } else if (queued) {
      idle = false;
    }
    const backoff =
      Date.now() < pausedUntil || performance.now() < noProgressUntil;
    if (!workers.size && (!queued || backoff)) {
      report(active());
      return;
    }

    let health = await browser.inspect(workspace).catch(() => null);
    if (stopped()) return;
    if (health && health.pages > settings.max_pages && browser.closeTabs) {
      for (const name of available) {
        if (stopped()) return;
        await browser
          .closeTabs(workspace, name)
          .catch((error: unknown) =>
            log(
              `Could not close stale tabs for ${name}. ${describeError(error)}`,
            ),
          );
      }
      health = await browser.inspect(workspace).catch(() => null);
    }
    if (!health || health.pages > settings.max_pages) {
      log(
        health
          ? `Draining workers before restarting Chrome with ${health.pages} pages.`
          : "Draining workers because DevTools is unavailable.",
      );
      await drain();
      if (stopped()) return;
      await browser.restart(workspace);
      health = await browser.inspect(workspace);
      if (health.pages > settings.max_pages) {
        log(`Chrome still has ${health.pages} pages after restart.`);
        return;
      }
    }
    const identity = health.identity ?? health.endpoint;
    if (browserIdentity && browserIdentity !== identity) await drain();
    browserIdentity = identity;
    if (stopped() || backoff) return;
    if (session) store.setWorkerDrain(null);
    const free = names.filter((name) => !workers.has(name));
    queued = free.length ? store.claimableSlots(caps, free.length) : 0;
    for (const name of free.slice(0, queued)) {
      if (stopped()) break;
      try {
        launchWorker(name, health.endpoint);
      } catch (error) {
        log(`Could not launch ${name}. ${describeError(error)}`);
      }
    }
    report(active());
  }

  try {
    while (!stopped()) {
      try {
        await tick();
      } catch (error) {
        log(`Worker poll failed. ${describeError(error)}`);
      }
      if (!stopped())
        await setTimeout(settings.poll_seconds * 1_000, undefined, { signal });
    }
  } catch (error) {
    if (
      !(signal.aborted && error instanceof Error && error.name === "AbortError")
    )
      throw error;
  } finally {
    await drain();
  }
}
