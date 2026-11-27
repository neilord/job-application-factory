import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import { Cdp } from "./cdp.js";
import { findChrome } from "./executable.js";

const launchedBrowsers = new Map<string, ChildProcess>();

const processFile = "jaf-browser-process.json";

function validPid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function trackedBrowser(profile: string) {
  try {
    const saved = JSON.parse(
      await readFile(join(profile, processFile), "utf8"),
    ) as { pid?: unknown; websocket?: unknown };
    if (validPid(saved.pid) && typeof saved.websocket === "string")
      return { pid: saved.pid, websocket: saved.websocket };
  } catch {
    // A browser launched before process tracking may not have a record.
  }
}

async function trackBrowser(profile: string, cdp: Cdp): Promise<number> {
  const { processInfo } = await cdp.send<{
    processInfo: { type: string; id: number }[];
  }>("SystemInfo.getProcessInfo");
  const pid = processInfo.find(({ type }) => type === "browser")?.id;
  if (!validPid(pid))
    throw new JafError(
      "BROWSER",
      "Chrome DevTools did not report a browser PID.",
    );
  const destination = join(profile, processFile);
  const temporary = `${destination}.${randomUUID()}`;
  try {
    await writeFile(temporary, JSON.stringify({ pid, websocket: cdp.url }), {
      mode: 0o600,
    });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  return pid;
}

export async function browserStatus({ browser: profile }: WorkspacePaths) {
  let websocket: string | undefined;
  let hasPortFile = false;
  try {
    const portFile = await readFile(
      join(profile, "DevToolsActivePort"),
      "utf8",
    );
    hasPortFile = true;
    const [rawPort, path] = portFile.trim().split(/\r?\n/u);
    const port = Number(rawPort);
    if (
      rawPort &&
      /^\d+$/u.test(rawPort) &&
      port >= 1 &&
      port <= 65535 &&
      path &&
      /^\/devtools\/browser\/[a-z\d-]+$/iu.test(path)
    ) {
      const origin = `http://127.0.0.1:${port}`;
      websocket = `ws://127.0.0.1:${port}${path}`;
      const response = await fetch(`${origin}/json/version`, {
        signal: AbortSignal.timeout(1_000),
        redirect: "error",
      });
      if (
        response.ok &&
        (await response.json()).webSocketDebuggerUrl === websocket
      ) {
        return {
          running: true,
          state: "running",
          profile,
          origin,
          websocket,
        } as const;
      }
    }
  } catch (error) {
    hasPortFile ||= (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  const tracked = await trackedBrowser(profile);
  const unreachable =
    (tracked && processExists(tracked.pid)) ||
    (hasPortFile && (!tracked || tracked.websocket !== websocket));
  const state = unreachable ? "unreachable" : "stopped";
  return { running: false, state, profile } as const;
}

export async function withBrowser<T>(
  workspace: WorkspacePaths,
  run: (cdp: Cdp) => Promise<T>,
): Promise<T> {
  const status = await browserStatus(workspace);
  if (!status.running)
    throw new JafError("BROWSER", "Run jaf browser start first.");
  const cdp = await Cdp.connect(status.websocket);
  try {
    return await run(cdp);
  } finally {
    cdp.close();
  }
}

export async function startBrowser(
  workspace: WorkspacePaths,
  headless: boolean,
) {
  const existing = await browserStatus(workspace);
  if (existing.running) {
    const tracked = await trackedBrowser(workspace.browser);
    if (tracked?.websocket === existing.websocket) return existing;
    const cdp = await Cdp.connect(existing.websocket);
    try {
      await trackBrowser(workspace.browser, cdp);
      return existing;
    } finally {
      cdp.close();
    }
  }
  const chrome = findChrome();
  if (!chrome)
    throw new JafError("BROWSER", "Could not find Chrome or Chromium.");
  await mkdir(workspace.browser, { recursive: true, mode: 0o700 });
  const child = spawn(
    chrome,
    [
      `--user-data-dir=${workspace.browser}`,
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      ...(headless ? ["--headless"] : []),
      "about:blank",
    ],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", () =>
      reject(new JafError("BROWSER", "Could not launch Chrome.")),
    );
  });
  launchedBrowsers.set(workspace.browser, child);
  child.once("exit", () => {
    if (launchedBrowsers.get(workspace.browser) === child)
      launchedBrowsers.delete(workspace.browser);
  });
  child.unref();

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const status = await browserStatus(workspace);
    if (status.running) {
      const cdp = await Cdp.connect(status.websocket);
      try {
        await trackBrowser(workspace.browser, cdp);
        if (headless) return status;
        try {
          const [page] = await listPages(cdp);
          if (!page) throw new JafError("BROWSER", "Chrome has no open tab.");
          const { windowId } = await cdp.send<{ windowId: number }>(
            "Browser.getWindowForTarget",
            { targetId: page.targetId },
          );
          await cdp.send("Browser.setWindowBounds", {
            windowId,
            bounds: { windowState: "minimized" },
          });
          return { ...status, minimized: true };
        } catch {
          return { ...status, minimized: false };
        }
      } finally {
        cdp.close();
      }
    }
    await setTimeout(100);
  }
  if (child.exitCode === null && child.signalCode === null) child.kill();
  throw new JafError(
    "BROWSER",
    "Chrome did not start DevTools for the workspace profile.",
  );
}

export async function stopBrowser(workspace: WorkspacePaths) {
  const current = await browserStatus(workspace);
  if (!current.running) {
    if (current.state === "stopped") return current;
    throw new JafError(
      "BROWSER",
      "Chrome DevTools is unreachable. Chrome's exit could not be verified.",
      current,
    );
  }
  const cdp = await Cdp.connect(current.websocket);
  let pid: number;
  try {
    pid = await trackBrowser(workspace.browser, cdp);
    await cdp.send("Browser.close").catch(() => {
      // Chrome may close the socket before acknowledging Browser.close.
    });
  } finally {
    cdp.close();
  }
  const deadline = Date.now() + 5_000;
  while (processExists(pid) && Date.now() < deadline) {
    await setTimeout(100);
  }
  if (processExists(pid))
    throw new JafError(
      "BROWSER",
      "Chrome did not stop. Its process is still running.",
      { pid },
    );
  const status = await browserStatus(workspace);
  if (status.state !== "stopped")
    throw new JafError(
      "BROWSER",
      "The workspace browser changed while stopping Chrome.",
      status,
    );
  return status;
}

export async function restartBrowser(workspace: WorkspacePaths) {
  const owned = launchedBrowsers.get(workspace.browser);
  try {
    await stopBrowser(workspace);
  } catch (error) {
    if (!owned) throw error;
  }
  // The CDP endpoint may have failed while this process's Chrome is still alive.
  if (owned && owned.exitCode === null && owned.signalCode === null) {
    try {
      await once(owned, "exit", { signal: AbortSignal.timeout(750) });
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) throw error;
      const exited = once(owned, "exit", {
        signal: AbortSignal.timeout(5_000),
      });
      owned.kill("SIGKILL");
      await exited;
    }
  }
  return startBrowser(workspace, false);
}

export async function listPages(cdp: Cdp) {
  const { targetInfos } = await cdp.send<{
    targetInfos: {
      type: string;
      targetId: string;
      url: string;
      title: string;
    }[];
  }>("Target.getTargets");
  return targetInfos
    .filter(({ type }) => type === "page")
    .map(({ targetId, url, title }) => ({ targetId, url, title }));
}
