import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { resolveWorkspace, type WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import { Cdp } from "./cdp.js";
import { findChrome } from "./executable.js";
import { closeWorkerPages, listPages, requireBrowserActive } from "./tabs.js";

export { listPages } from "./tabs.js";

const launchedBrowsers = new Map<string, ChildProcess>();

const processFile = "jaf-browser-process.json";
const missingDevToolsPort = "DevToolsActivePort is missing";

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

async function trackBrowser(
  profile: string,
  cdp: Cdp,
  signal?: AbortSignal,
): Promise<number> {
  const { processInfo } = await cdp.send<{
    processInfo: { type: string; id: number }[];
  }>("SystemInfo.getProcessInfo", {}, undefined, signal);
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
      signal,
    });
    signal?.throwIfAborted();
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  return pid;
}

async function readDevToolsPort(profile: string, signal?: AbortSignal) {
  const file = await open(join(profile, "DevToolsActivePort"));
  try {
    const { mtimeNs } = await file.stat({ bigint: true });
    const contents = await file.readFile({ encoding: "utf8", signal });
    return { contents, mtimeNs };
  } finally {
    await file.close();
  }
}

const missingPort = {
  ready: false,
  hasPortFile: false,
  reason: missingDevToolsPort,
  websocket: undefined,
} as const;

async function probeDevTools(
  profile: string,
  signal?: AbortSignal,
  previous?: Awaited<ReturnType<typeof readDevToolsPort>>,
) {
  let contents: string;
  try {
    const portFile = await readDevToolsPort(profile, signal);
    ({ contents } = portFile);
    if (
      previous?.contents === contents &&
      previous.mtimeNs === portFile.mtimeNs
    )
      return missingPort;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return missingPort;
    return {
      ready: false,
      hasPortFile: true,
      reason: "DevToolsActivePort could not be read",
    } as const;
  }
  const [rawPort, path] = contents.trim().split(/\r?\n/u);
  const port = Number(rawPort);
  if (
    !rawPort ||
    !/^\d+$/u.test(rawPort) ||
    port < 1 ||
    port > 65535 ||
    !path ||
    !/^\/devtools\/browser\/[a-z\d-]+$/iu.test(path)
  )
    return {
      ready: false,
      hasPortFile: true,
      reason: "DevToolsActivePort is invalid",
    } as const;

  const origin = `http://127.0.0.1:${port}`;
  const websocket = `ws://127.0.0.1:${port}${path}`;
  try {
    const timeout = AbortSignal.timeout(1_000);
    const response = await fetch(`${origin}/json/version`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
    });
    if (
      response.ok &&
      (await response.json()).webSocketDebuggerUrl === websocket
    )
      return { ready: true, origin, websocket } as const;
    await response.body?.cancel().catch(() => {});
  } catch {
    // Chrome can publish the port before it is ready to answer requests.
  }
  return {
    ready: false,
    hasPortFile: true,
    reason:
      "the published DevTools endpoint did not respond with a matching browser URL",
    websocket,
  } as const;
}

export async function browserStatus({ browser: profile }: WorkspacePaths) {
  const probe = await probeDevTools(profile);
  if (probe.ready) {
    const { origin, websocket } = probe;
    return {
      running: true,
      state: "running",
      profile,
      origin,
      websocket,
    } as const;
  }
  const { hasPortFile, websocket } = probe;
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

function chromeStartupError(cause: string, stderr: string) {
  const hints =
    process.platform === "linux"
      ? " Check for missing Chromium libraries and an available DISPLAY, or try --headless. If a container cannot provide a Chrome sandbox, --no-sandbox is an explicit opt-in."
      : " Try --headless when a desktop session is unavailable.";
  return new JafError(
    "BROWSER",
    `Chrome ${cause}.${stderr.trim() ? ` ${stderr.trim()}` : ""}${hints}`,
  );
}

class ChromeStartupStalled extends JafError {}

async function finishStartup(
  workspace: WorkspacePaths,
  status: Extract<Awaited<ReturnType<typeof browserStatus>>, { running: true }>,
  headless: boolean,
  signal: AbortSignal,
) {
  const cdp = await Cdp.connect(status.websocket, signal);
  try {
    await trackBrowser(workspace.browser, cdp, signal);
    if (headless) return status;
    try {
      const [page] = await listPages(cdp, signal);
      if (!page) throw new JafError("BROWSER", "Chrome has no open tab.");
      const { windowId } = await cdp.send<{ windowId: number }>(
        "Browser.getWindowForTarget",
        { targetId: page.targetId },
        undefined,
        signal,
      );
      await cdp.send(
        "Browser.setWindowBounds",
        { windowId, bounds: { windowState: "minimized" } },
        undefined,
        signal,
      );
      return { ...status, minimized: true };
    } catch {
      return { ...status, minimized: false };
    }
  } finally {
    cdp.close();
  }
}

export async function startBrowser(
  workspace: WorkspacePaths,
  headless: boolean,
  noSandbox = false,
) {
  requireBrowserActive(workspace);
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
  const deadline = performance.now() + 25_000;
  const launch = (retry: boolean) =>
    launchChrome(workspace, chrome, {
      headless,
      noSandbox,
      deadline,
      retry,
    });
  try {
    return await launch(false);
  } catch (error) {
    if (!(error instanceof ChromeStartupStalled)) throw error;
    return launch(true);
  }
}

async function launchChrome(
  workspace: WorkspacePaths,
  chrome: string,
  {
    headless,
    noSandbox,
    deadline,
    retry,
  }: {
    headless: boolean;
    noSandbox: boolean;
    deadline: number;
    retry: boolean;
  },
) {
  // Chrome can leave the previous endpoint in the profile after exiting.
  const previous = await readDevToolsPort(workspace.browser).catch(
    () => undefined,
  );
  requireBrowserActive(workspace);
  const child = spawn(
    chrome,
    [
      `--user-data-dir=${workspace.browser}`,
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--enable-logging=stderr",
      // Workers fill background tabs. Without this, Chrome drops a hidden
      // tab's renderer to background priority (macOS QoS), so DevTools input
      // there can take seconds on slower Macs.
      "--disable-renderer-backgrounding",
      ...(headless ? ["--headless", "--disable-background-networking"] : []),
      // A pre-listener headless stall can occur during graphics initialization.
      ...(retry ? ["--disable-gpu"] : []),
      ...(noSandbox ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { detached: true, stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4_096);
  });
  const startup = new AbortController();
  let failure: string | undefined;
  const fail = (cause: string) => {
    failure ??= cause;
    startup.abort();
  };
  child.once("error", (error) => fail(`could not launch (${error.message})`));
  child.once("exit", (code, signal) =>
    fail(signal ? `exited on ${signal}` : `exited with code ${code}`),
  );
  launchedBrowsers.set(workspace.browser, child);
  child.once("close", () => {
    if (launchedBrowsers.get(workspace.browser) === child)
      launchedBrowsers.delete(workspace.browser);
  });
  child.unref();

  let stage = missingDevToolsPort;
  const timedOut = () => {
    const attempt = retry ? " after retrying with software rendering" : "";
    fail(
      `did not start DevTools for the workspace profile${attempt} (${stage})`,
    );
  };
  const timer = globalThis.setTimeout(
    timedOut,
    Math.max(0, deadline - performance.now()),
  );
  let stalled = false;
  const stallTimer =
    headless && !retry
      ? globalThis.setTimeout(() => {
          if (stage === missingDevToolsPort && !startup.signal.aborted) {
            stalled = true;
            timedOut();
          }
        }, 7_000)
      : undefined;
  let ready = false;
  try {
    for (;;) {
      const probe = await probeDevTools(
        workspace.browser,
        startup.signal,
        previous,
      );
      startup.signal.throwIfAborted();
      requireBrowserActive(workspace);
      if (probe.ready) {
        stage = "connecting to and registering the published DevTools endpoint";
        const status = await finishStartup(
          workspace,
          {
            running: true,
            state: "running",
            profile: workspace.browser,
            origin: probe.origin,
            websocket: probe.websocket,
          },
          headless,
          startup.signal,
        );
        // The process record is written before best-effort window minimization.
        if (headless) startup.signal.throwIfAborted();
        ready = true;
        return status;
      }
      stage = probe.reason;
      await setTimeout(100, undefined, { signal: startup.signal });
    }
  } catch (error) {
    if (!failure && !(error instanceof JafError && error.code === "BROWSER"))
      throw error;
    // An exit can precede the final stderr chunk. A wrapper's descendants
    // can keep the stream open even after the wrapper exits.
    if (!child.stderr.readableEnded) {
      await once(child.stderr, "end", {
        signal: AbortSignal.timeout(75),
      }).catch(() => {});
    }
    const diagnostic = chromeStartupError(
      failure ??
        `did not finish DevTools startup (${(error as Error).message})`,
      stderr,
    );
    if (stalled && child.pid !== undefined) {
      // Release Chrome's profile lock before retrying. The child handle
      // identifies only the process we just launched.
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit", {
          signal: AbortSignal.timeout(750),
        });
        child.kill("SIGKILL");
        await exited.catch(() => {});
      }
      if (child.exitCode !== null || child.signalCode !== null)
        throw new ChromeStartupStalled("BROWSER", diagnostic.message);
    }
    throw diagnostic;
  } finally {
    clearTimeout(timer);
    clearTimeout(stallTimer);
    if (!ready && child.exitCode === null && child.signalCode === null)
      child.kill();
    child.stderr.destroy();
  }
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

// The optional workspace lets supervisors with explicit paths use the same tag store.
export async function closeWorkerTabs(
  port: number,
  worker: string,
  workspace = resolveWorkspace(),
) {
  const status = await browserStatus(workspace);
  if (!status.running || Number(new URL(status.origin).port) !== port)
    throw new JafError(
      "BROWSER",
      "The port does not match the workspace browser.",
    );
  const cdp = await Cdp.connect(status.websocket);
  try {
    return await closeWorkerPages(cdp, workspace, worker);
  } finally {
    cdp.close();
  }
}
