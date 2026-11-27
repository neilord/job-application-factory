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
import type { PreferencesConfig, WorkspacePaths } from "../config/index.js";
import { type exitCodes, JafError } from "../errors.js";
import { openDatabase, transaction } from "../store/database.js";
import { Store } from "../store/index.js";
import {
  backoffUntil,
  supervise,
  workerLog,
  workspaceStopped,
} from "./supervisor.js";

interface SupervisorState {
  pid: number;
  session: string;
  agent: PreferencesConfig["workers"]["agent"];
  count: number;
  workers: { name: string; pid: number }[];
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

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function runningSupervisor(
  workspace: WorkspacePaths,
): SupervisorState | undefined {
  const raw = readOptional(pidFile(workspace));
  if (!raw) return;
  const state: SupervisorState = JSON.parse(raw);
  if (Number.isSafeInteger(state.pid) && state.pid > 0 && isRunning(state.pid))
    return state;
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
  if (!state) return { running: false, stopped };
  const until = backoffUntil(workspace, state.agent);
  return {
    running: true,
    stopped,
    stopping: stopped || readOptional(stopFile(workspace)) === state.session,
    pid: state.pid,
    agent: state.agent,
    count: state.count,
    workers: state.workers,
    usage_backoff_until: until ? new Date(until).toISOString() : null,
  };
}

export async function requestSupervisorStop(workspace: WorkspacePaths) {
  if (!runningSupervisor(workspace)) return { running: false };
  const session = withSupervisorLock(workspace, () => {
    const state = runningSupervisor(workspace);
    if (!state) return;
    writeFileSync(stopFile(workspace), state.session, { mode: 0o600 });
    return state.session;
  });
  const deadline = Date.now() + 30_000;
  while (session && runningSupervisor(workspace)?.session === session) {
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
  settings: PreferencesConfig["workers"],
  ready: (pid: number) => void,
) {
  const store = Store.open(workspace);
  const state: SupervisorState = {
    pid: process.pid,
    session: randomUUID(),
    agent: settings.agent,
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
  let timer: NodeJS.Timeout | undefined;
  let controlError: unknown;
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  try {
    mkdirSync(workspace.logs, { recursive: true, mode: 0o700 });
    withSupervisorLock(workspace, () => {
      if (runningSupervisor(workspace))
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
      writeState(workspace, state);
    });
    acquired = true;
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
    ready(state.pid);
    await supervise({
      workspace,
      settings,
      store,
      signal: abort.signal,
      log,
      report(workers) {
        state.workers = workers;
        writeState(workspace, state);
      },
    });
    if (controlError) throw controlError;
  } finally {
    clearInterval(timer);
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
    store.close();
    if (acquired) {
      withSupervisorLock(workspace, () => {
        rmSync(stopFile(workspace), { force: true });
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
