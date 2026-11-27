import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import { Cdp } from "./cdp.js";
import { findChrome } from "./executable.js";

const launchedBrowsers = new Map<string, ChildProcess>();

export async function browserStatus({ browser: profile }: WorkspacePaths) {
  try {
    const [rawPort, path] = (
      await readFile(join(profile, "DevToolsActivePort"), "utf8")
    )
      .trim()
      .split(/\r?\n/u);
    const port = Number(rawPort);
    if (
      !rawPort ||
      !/^\d+$/u.test(rawPort) ||
      port < 1 ||
      port > 65535 ||
      !path ||
      !/^\/devtools\/browser\/[a-z\d-]+$/iu.test(path)
    ) {
      return { running: false, profile } as const;
    }
    const origin = `http://127.0.0.1:${port}`;
    const websocket = `ws://127.0.0.1:${port}${path}`;
    const response = await fetch(`${origin}/json/version`, {
      signal: AbortSignal.timeout(1_000),
      redirect: "error",
    });
    if (
      response.ok &&
      (await response.json()).webSocketDebuggerUrl === websocket
    ) {
      return { running: true, profile, origin, websocket } as const;
    }
  } catch {
    // A stopped Chrome may leave DevToolsActivePort behind.
  }
  return { running: false, profile } as const;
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
  if (existing.running) return existing;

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
      if (headless) return status;
      try {
        await withBrowser(workspace, async (cdp) => {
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
        });
        return { ...status, minimized: true };
      } catch {
        return { ...status, minimized: false };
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
  if (!current.running) return current;
  const cdp = await Cdp.connect(current.websocket);
  try {
    await cdp.send("Browser.close");
  } catch (error) {
    if ((await browserStatus(workspace)).running) throw error;
  } finally {
    cdp.close();
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const status = await browserStatus(workspace);
    if (!status.running) return status;
    if (status.websocket !== current.websocket) {
      throw new JafError(
        "BROWSER",
        "Chrome restarted while stopping the workspace browser.",
      );
    }
    await setTimeout(100);
  }
  throw new JafError("BROWSER", "Chrome did not stop.");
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
