import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { WorkspacePaths } from "../config/index.js";
import { type exitCodes, JafError } from "../errors.js";
import { openDatabase, transaction } from "../store/database.js";
import { type ClaimCaps, Store } from "../store/index.js";
import {
  killOrphan,
  processIdentity,
  processIdentityError,
  unknownIdentity,
} from "./identity.js";
import type { WorkerSettings } from "./settings.js";
import {
  backoffUntil,
  supervise,
  workerLog,
  workspaceRehearsal,
  workspaceStopped,
} from "./supervisor.js";

interface WorkerProcess {
  name: string;
  pid: number;
  identity?: string;
  session?: string;
}

interface SupervisorState {
  pid: number;
  identity?: string;
  session: string;
  agent: WorkerSettings["agent"];
  permission: WorkerSettings["permission"];
  count: number;
  workers: WorkerProcess[];
}

const pidFile = (workspace: WorkspacePaths) =>
  join(workspace.logs, "workers.pid");
const stopFile = (workspace: WorkspacePaths) =>
  join(workspace.logs, "workers.stop");

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function readState(workspace: WorkspacePaths): SupervisorState | undefined {
  const raw = readOptional(pidFile(workspace));
  if (!raw) return;
  return JSON.parse(raw) as SupervisorState;
}

function isCurrent(
  state: SupervisorState,
  live: ReturnType<typeof processIdentity>,
): boolean {
  return typeof live === "string" && live === state.identity;
}

function runningSupervisor(
  workspace: WorkspacePaths,
): SupervisorState | undefined {
  const state = readState(workspace);
  if (state && isCurrent(state, processIdentity(state.pid))) return state;
}

// Stopping only writes a marker the supervisor reads, so signal it whenever
// the registered process could still be ours, including an unverified PID.
function possiblyRunningSupervisor(
  workspace: WorkspacePaths,
): SupervisorState | undefined {
  const state = readState(workspace);
  if (!state) return;
  const live = processIdentity(state.pid);
  if (live === unknownIdentity || isCurrent(state, live)) return state;
}

function writeState(workspace: WorkspacePaths, state: SupervisorState) {
  const path = pidFile(workspace);
  const temp = `${path}.${state.session}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

// Serialize supervisor registration, stop requests and cleanup across CLI processes.
function withSupervisorLock<T>(workspace: WorkspacePaths, work: () => T): T {
  const db = openDatabase(workspace.db, false);
  try {
    return transaction(db, work);
  } finally {
    db.close();
  }
}

export function supervisorStatus(workspace: WorkspacePaths) {
  const state = runningSupervisor(workspace);
  const stopped = workspaceStopped(workspace);
  const rehearsal = workspaceRehearsal(workspace);
  if (!state) {
    const unverified = possiblyRunningSupervisor(workspace);
    return unverified
      ? { running: false, stopped, rehearsal, unverified_pid: unverified.pid }
      : { running: false, stopped, rehearsal };
  }
  const until = backoffUntil(workspace, state.agent);
  return {
    running: true,
    stopped,
    rehearsal,
    stopping: stopped || readOptional(stopFile(workspace)) === state.session,
    pid: state.pid,
    agent: state.agent,
    permission: state.permission,
    count: state.count,
    workers: state.workers.map(({ name, pid }) => ({ name, pid })),
    usage_backoff_until: until ? new Date(until).toISOString() : null,
  };
}

export async function requestSupervisorStop(workspace: WorkspacePaths) {
  if (!possiblyRunningSupervisor(workspace)) return { running: false };
  const session = withSupervisorLock(workspace, () => {
    const state = possiblyRunningSupervisor(workspace);
    if (!state) return;
    writeFileSync(stopFile(workspace), state.session, { mode: 0o600 });
    return state.session;
  });
  const deadline = Date.now() + 30_000;
  while (session && possiblyRunningSupervisor(workspace)?.session === session) {
    if (Date.now() >= deadline) return { running: true, stopping: true };
    await setTimeout(100);
  }
  return { running: false };
}

export function readWorkerLog(workspace: WorkspacePaths, worker?: string) {
  if (worker !== undefined && !/^w[1-9][0-9]*$/.test(worker))
    throw new JafError("USAGE", "Expected a worker name such as w1.");
  const path = workerLog(workspace, worker);
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { path, output: "" };
    throw error;
  }
  try {
    const { size } = fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, 64 * 1024));
    const read = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    return {
      path,
      output: buffer
        .subarray(0, read)
        .toString("utf8")
        .trimEnd()
        .split(/\r?\n/)
        .slice(-100)
        .join("\n"),
    };
  } finally {
    closeSync(fd);
  }
}

export async function runSupervisor(
  workspace: WorkspacePaths,
  settings: WorkerSettings,
  caps: ClaimCaps,
  ready: (pid: number) => void,
) {
  const identity = processIdentity(process.pid);
  if (typeof identity !== "string")
    throw processIdentityError(
      "Could not verify the worker supervisor process identity.",
    );
  const store = Store.open(workspace);
  const state: SupervisorState = {
    pid: process.pid,
    identity,
    session: randomUUID(),
    agent: settings.agent,
    permission: settings.permission,
    count: settings.count,
    workers: [],
  };
  const abort = new AbortController();
  const shutdown = () => abort.abort();
  const log = (message: string) =>
    appendFileSync(
      workerLog(workspace),
      `${new Date().toISOString()} ${message}\n`,
      { mode: 0o600 },
    );
  let acquired = false;
  let completed = false;
  let timer: NodeJS.Timeout | undefined;
  let controlError: unknown;
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGHUP", shutdown);
  try {
    mkdirSync(workspace.logs, { recursive: true, mode: 0o700 });
    withSupervisorLock(workspace, () => {
      const previous = readState(workspace);
      const live = previous && processIdentity(previous.pid);
      if (live === unknownIdentity)
        throw processIdentityError(
          `Could not verify the registered worker supervisor PID ${previous?.pid}.`,
        );
      if (previous && isCurrent(previous, live))
        throw new JafError(
          "CONFLICT",
          "A worker supervisor is already running.",
        );
      if (workspaceStopped(workspace))
        throw new JafError(
          "STOPPED",
          "Workspace is stopped. Run jaf resume to continue.",
        );
      rmSync(stopFile(workspace), { force: true });
      state.workers = previous?.workers ?? [];
      writeState(workspace, state);
    });
    acquired = true;
    // Keep the old registry entries until their processes and claims are gone.
    for (const worker of state.workers) {
      if (worker.identity) {
        killOrphan(worker.pid, worker.identity);
        const deadline = performance.now() + 5_000;
        for (;;) {
          const live = processIdentity(worker.pid);
          if (live !== worker.identity && live !== unknownIdentity) break;
          if (performance.now() >= deadline)
            throw processIdentityError(
              `Could not stop orphaned worker ${worker.name}.`,
            );
          await setTimeout(50);
        }
      }
      store.reclaimWorkers([worker.name], worker.session);
      log(`Recovered registered worker ${worker.name} (PID ${worker.pid}).`);
    }
    state.workers = [];
    store.setWorkerDrain(null);
    writeState(workspace, state);
    timer = setInterval(() => {
      try {
        if (
          workspaceStopped(workspace) ||
          readOptional(stopFile(workspace)) === state.session
        )
          shutdown();
      } catch (error) {
        controlError = error;
        shutdown();
      }
    }, 250);
    log(
      `Supervisor ${state.pid} started for ${settings.count} ${settings.agent} workers.`,
    );
    if (settings.permission === "unattended")
      log(
        "Warning: unattended workers bypass agent approval and sandbox or permission checks.",
      );
    ready(state.pid);
    await supervise({
      workspace,
      settings,
      caps,
      session: state.session,
      store,
      signal: abort.signal,
      log,
      report(workers) {
        const next = workers
          .filter(({ pid }) => pid > 0)
          .map(({ name, pid }) => {
            const registered = state.workers.find(
              (worker) => worker.name === name && worker.pid === pid,
            );
            if (registered) return registered;
            const identity = processIdentity(pid);
            if (typeof identity !== "string")
              throw processIdentityError(
                `Could not identify worker ${name} (PID ${pid}).`,
              );
            return { name, pid, identity, session: state.session };
          });
        if (
          next.length === state.workers.length &&
          next.every((worker, index) => worker === state.workers[index])
        )
          return;
        const updated = { ...state, workers: next };
        writeState(workspace, updated);
        state.workers = next;
      },
    });
    completed = true;
    if (controlError) throw controlError;
  } finally {
    clearInterval(timer);
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
    process.removeListener("SIGHUP", shutdown);
    store.close();
    if (acquired) {
      withSupervisorLock(workspace, () => {
        rmSync(stopFile(workspace), { force: true });
        if (completed || !state.workers.length)
          rmSync(pidFile(workspace), { force: true });
      });
      log("Supervisor stopped.");
    }
  }
}

export async function startDetached(
  workspace: WorkspacePaths,
  entry: string,
  args: string[],
) {
  mkdirSync(workspace.logs, { recursive: true, mode: 0o700 });
  const log = openSync(workerLog(workspace), "a", 0o600);
  try {
    const child = spawn(
      process.execPath,
      [entry, "workers", "start", ...args, "--foreground"],
      {
        cwd: workspace.root,
        env: { ...process.env, JAF_HOME: workspace.root },
        detached: true,
        stdio: ["ignore", log, log, "ipc"],
        windowsHide: true,
      },
    );
    return await new Promise<{ pid: number }>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () =>
        reject(
          new JafError(
            "INTERNAL",
            "Worker supervisor exited before startup. See jaf workers logs.",
          ),
        ),
      );
      child.once("message", (raw: unknown) => {
        const result = raw as {
          pid?: number;
          code?: keyof typeof exitCodes;
          message?: string;
        };
        if (child.connected) child.disconnect();
        child.unref();
        if (result.pid) resolve({ pid: result.pid });
        else
          reject(
            new JafError(
              result.code ?? "INTERNAL",
              result.message ?? "Worker supervisor failed to start.",
            ),
          );
      });
    });
  } finally {
    closeSync(log);
  }
}
