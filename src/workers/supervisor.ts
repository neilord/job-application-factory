import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type AgentRun, runAgent } from "../agents/run.js";
import { listPages, restartBrowser, withBrowser } from "../browser/index.js";
import {
  type PreferencesConfig,
  type WorkspacePaths,
  workerEffortSchema,
} from "../config/index.js";
import type { Store } from "../store/index.js";

const skill = fileURLToPath(new URL("../../skill/SKILL.md", import.meta.url));
const staleClaimMinutes = 60;

export const workerBrowser = {
  async inspect(workspace: WorkspacePaths) {
    return withBrowser(workspace, async (cdp) => {
      const pages = await listPages(cdp);
      const url = new URL(cdp.url);
      url.protocol = "http:";
      return { pages: pages.length, endpoint: url.origin };
    });
  },
  restart: restartBrowser,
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
  settings: PreferencesConfig["workers"];
  store: Pick<
    Store,
    "reclaimStale" | "refreshAtsHolds" | "requeueAwaitingCode"
  >;
  signal: AbortSignal;
  log(message: string): void;
  report(workers: { name: string; pid: number }[]): void;
  browser?: {
    inspect(
      workspace: WorkspacePaths,
    ): Promise<{ pages: number; endpoint: string }>;
    restart(workspace: WorkspacePaths): Promise<unknown>;
  };
  launch?: typeof runAgent;
}

export function workspaceStopped(workspace: WorkspacePaths) {
  return Boolean(lstatSync(workspace.stop, { throwIfNoEntry: false }));
}

export async function supervise({
  workspace,
  settings,
  store,
  signal,
  log,
  report,
  browser = workerBrowser,
  launch = runAgent,
}: SupervisorOptions): Promise<void> {
  const workers = new Map<string, { run: AgentRun; settled: Promise<void> }>();
  const active = () =>
    report([...workers].map(([name, { run }]) => ({ name, pid: run.pid })));
  const stopped = () => signal.aborted || workspaceStopped(workspace);
  const effort = workerEffortSchema.safeParse(settings.effort);
  let browserEndpoint: string | undefined;
  let pausedUntil = backoffUntil(workspace, settings.agent);
  let failure: unknown;

  async function stopWorkers() {
    const current = [...workers.values()];
    for (const { run } of current) run.kill();
    await Promise.all(current.map(({ settled }) => settled));
  }

  async function tick() {
    const reclaimed = store.reclaimStale(staleClaimMinutes);
    if (reclaimed.requeued.length || reclaimed.uncertain.length)
      log(`Reclaimed attempts ${JSON.stringify(reclaimed)}.`);
    store.refreshAtsHolds(settings.rate_limit_hold_minutes);
    const retried = store.requeueAwaitingCode(
      settings.awaiting_code_retry_minutes,
    );
    if (retried.length)
      log(`Queued verification retries for attempts ${retried.join(", ")}.`);
    if (stopped()) return;

    let health = await browser.inspect(workspace).catch(() => null);
    if (stopped()) return;
    if (!health || health.pages > settings.max_pages) {
      log(
        health
          ? `Restarting Chrome with ${health.pages} pages.`
          : "Restarting Chrome because DevTools is unavailable.",
      );
      await stopWorkers();
      if (stopped()) return;
      try {
        await browser.restart(workspace);
        health = await browser.inspect(workspace);
        if (health.pages > settings.max_pages) {
          log(`Chrome still has ${health.pages} pages after restart.`);
          return;
        }
      } catch (error) {
        log(
          `Chrome restart failed. ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
    }
    if (browserEndpoint && browserEndpoint !== health.endpoint)
      await stopWorkers();
    browserEndpoint = health.endpoint;
    if (Date.now() < pausedUntil) return;

    for (let index = 1; index <= settings.count && !stopped(); index++) {
      const name = `w${index}`;
      if (workers.has(name)) continue;
      let run: AgentRun;
      try {
        run = launch({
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
          prompt: [
            `Read and follow the packaged application skill at ${JSON.stringify(skill)}.`,
            `Use JAF_WORKER (${name}) for claims. Use JAF_HOME for workspace files and the workspace browser at JAF_CDP_URL.`,
            "Follow the skill's authorization and submit safeguards. If the site rate-limits a claim, stop on that site and record BLOCKED with the observed rate-limit evidence. Exit when the queue is empty or the workspace is stopped.",
          ].join("\n"),
          cwd: workspace.root,
          logFile: workerLog(workspace, name),
          env: {
            JAF_WORKER: name,
            JAF_HOME: workspace.root,
            JAF_CDP_URL: health.endpoint,
          },
        });
      } catch (error) {
        log(
          `Could not launch ${name}. ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      const settled = run.done
        .then(
          ({ exitCode, usageLimited }) => {
            log(`${name} exited (${exitCode ?? "signal"}).`);
            if (usageLimited) {
              pausedUntil =
                Date.now() + settings.usage_backoff_minutes * 60_000;
              const until = new Date(pausedUntil).toISOString();
              writeFileSync(backoffFile(workspace, settings.agent), until, {
                mode: 0o600,
              });
              log(
                `${settings.agent} reported a usage limit. Pausing launches until ${until}.`,
              );
            }
          },
          (error: unknown) => {
            log(
              `${name} failed. ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        )
        .finally(() => {
          workers.delete(name);
          active();
        })
        .catch((error: unknown) => {
          failure = error;
        });
      workers.set(name, { run, settled });
      log(`Started ${name} with PID ${run.pid}.`);
    }
    active();
  }

  try {
    while (!stopped()) {
      if (failure) throw failure;
      await tick();
      if (!stopped())
        await setTimeout(settings.poll_seconds * 1_000, undefined, { signal });
    }
  } catch (error) {
    if (
      !(signal.aborted && error instanceof Error && error.name === "AbortError")
    )
      throw error;
  } finally {
    await stopWorkers();
  }
}
