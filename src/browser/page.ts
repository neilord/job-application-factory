import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import type { Cdp } from "./cdp.js";
import { withBrowser } from "./index.js";
import {
  requireBrowserActive,
  requireWebUrl,
  webUrl,
  workerPages,
} from "./tabs.js";

export async function workerPage(
  cdp: Cdp,
  workspace: WorkspacePaths,
  worker: string,
  tab?: string,
) {
  const pages = await workerPages(cdp, workspace, worker);
  if (tab === undefined && pages.length > 1)
    throw new JafError("USAGE", "Select a worker tab with --tab.");
  const page =
    tab === undefined ? pages[0] : pages.find((page) => page.targetId === tab);
  if (!page)
    throw new JafError(
      "BROWSER",
      "No matching tab owned by this worker. Run jaf browser tabs.",
    );
  if (page.url.startsWith("chrome-error:"))
    throw new JafError("BROWSER", "The page failed to load.");
  if (!webUrl(page.url))
    throw new JafError("BROWSER", "The tab does not currently have a web URL.");
  return page;
}

type PageSend = <R>(method: string, params?: object) => Promise<R>;

function isHeadless(send: PageSend): Promise<boolean> {
  return send<{ product: string }>("Browser.getVersion").then(
    ({ product }) => product.startsWith("HeadlessChrome/"),
    () => false,
  );
}

async function withWorkerPage<T>(
  workspace: WorkspacePaths,
  worker: string,
  tab: string | undefined,
  run: (send: PageSend, pageUrl: string) => Promise<T>,
) {
  requireBrowserActive(workspace);
  return withBrowser(workspace, async (cdp) => {
    const page = await workerPage(cdp, workspace, worker, tab);
    const { sessionId } = await cdp.send<{ sessionId: string }>(
      "Target.attachToTarget",
      { targetId: page.targetId, flatten: true },
    );
    requireBrowserActive(workspace);
    return run(
      (method, params) => cdp.send(method, params, sessionId),
      page.url,
    );
  });
}

const textLimit = 20_000;
type PageAction =
  | { kind: "text" }
  | { kind: "selector" | "text-click"; value: string; rehearsal?: boolean };

// Runs in an isolated Chrome world with no module-scope dependencies.
function pageAction(url: string, action: PageAction, limit: number) {
  if (location.protocol === "chrome-error:")
    return { error: "The page failed to load." };
  if (location.href !== url)
    return { error: "The tab URL changed. Read it again before continuing." };
  if (action.kind === "text") {
    // biome-ignore lint/performance/useDomNodeTextContent: Read rendered text and omit hidden DOM content.
    const text = document.body?.innerText ?? "";
    return {
      url,
      title: document.title,
      text: text.slice(0, limit),
      truncated: text.length > limit,
    };
  }

  const interactive =
    "a[href], button, input:is([type=button], [type=submit], [type=image]), [role=button], [role=link]";
  const visible = (element: Element) =>
    element.checkVisibility({
      visibilityProperty: true,
      opacityProperty: true,
    });
  const normalized = (value: string) => value.trim().replace(/\s+/gu, " ");
  const matches =
    action.kind === "selector"
      ? Array.from(document.querySelectorAll(action.value))
      : Array.from(document.querySelectorAll<HTMLElement>(interactive)).filter(
          (element) => {
            const label =
              element instanceof HTMLInputElement
                ? element.value
                : // biome-ignore lint/performance/useDomNodeTextContent: Match the rendered label.
                  element.innerText;
            return (
              visible(element) && normalized(label) === normalized(action.value)
            );
          },
        );
  const [element] = matches;
  if (
    !(element instanceof HTMLElement) ||
    matches.length !== 1 ||
    !visible(element)
  )
    return {
      error:
        "Expected one visible element matching the selector or exact text.",
    };
  if (element.closest(":disabled, [inert], [aria-disabled=true]"))
    return { error: "The matching element is disabled." };
  const label = element.closest("label");
  const nativeControl =
    element.closest("button, input") ??
    (label instanceof HTMLLabelElement ? label.control : null);
  if (
    (nativeControl instanceof HTMLButtonElement ||
      nativeControl instanceof HTMLInputElement) &&
    nativeControl.form &&
    ["submit", "image"].includes(nativeControl.type)
  )
    return { error: "Use jaf form submit for native submit controls." };
  // Rehearsal fills forms but never sends them, including custom buttons.
  const clickedLabel = normalized(
    [
      element.textContent ?? "",
      element.getAttribute("aria-label") ?? "",
      element instanceof HTMLInputElement ? element.value : "",
    ].join(" "),
  );
  if (action.rehearsal && /\b(?:submit|send)\b/iu.test(clickedLabel))
    return {
      error: "Rehearsal mode is on: jaf will not click a submit control.",
    };
  const link = element.closest("a[href]");
  if (link instanceof HTMLAnchorElement) {
    const destination = URL.parse(link.href);
    if (
      !destination ||
      !["http:", "https:"].includes(destination.protocol) ||
      destination.username ||
      destination.password
    )
      return { error: "The link must use HTTP or HTTPS without credentials." };
  }
  element.click();
  return { clicked: true };
}

export function runPageAction(
  workspace: WorkspacePaths,
  worker: string,
  tab: string | undefined,
  action: PageAction,
  reviewedUrl?: string,
) {
  const expected =
    reviewedUrl === undefined ? undefined : requireWebUrl(reviewedUrl).href;
  return withWorkerPage(workspace, worker, tab, async (send, url) => {
    if (expected !== undefined && expected !== url)
      throw new JafError(
        "BROWSER",
        "The tab URL changed. Read it again before continuing.",
      );
    // Headless Chrome can stall opening a popup from a background tab.
    if (action.kind !== "text" && (await isHeadless(send)))
      await send("Page.bringToFront");
    const {
      frameTree: { frame },
    } = await send<{ frameTree: { frame: { id: string } } }>(
      "Page.getFrameTree",
    );
    const { executionContextId } = await send<{ executionContextId: number }>(
      "Page.createIsolatedWorld",
      { frameId: frame.id, worldName: "jaf-page" },
    );
    requireBrowserActive(workspace);
    const { result, exceptionDetails } = await send<{
      result: { value?: ReturnType<typeof pageAction> };
      exceptionDetails?: unknown;
    }>("Runtime.evaluate", {
      contextId: executionContextId,
      expression: `(${pageAction.toString()})(${JSON.stringify(url)}, ${JSON.stringify(action)}, ${textLimit})`,
      returnByValue: true,
      userGesture: action.kind !== "text",
    });
    if (exceptionDetails || !result.value)
      throw new JafError(
        "BROWSER",
        "The page operation failed. Check the tab and CSS selector.",
      );
    if (result.value.error) throw new JafError("BROWSER", result.value.error);
    return result.value;
  });
}

export function screenshotPage(
  workspace: WorkspacePaths,
  worker: string,
  tab: string | undefined,
  out: string,
) {
  return withWorkerPage(workspace, worker, tab, async (send, url) => {
    const mainFrame = async () =>
      (
        await send<{
          frameTree: {
            frame: { url: string; urlFragment?: string; loaderId: string };
          };
        }>("Page.getFrameTree")
      ).frameTree.frame;
    const frameUrl = (frame: Awaited<ReturnType<typeof mainFrame>>) =>
      frame.url + (frame.urlFragment ?? "");
    const before = await mainFrame();
    const changed = () =>
      new JafError("BROWSER", "The tab changed during screenshot capture.");
    if (frameUrl(before) !== url) throw changed();
    requireBrowserActive(workspace);
    const activate = async () => {
      // Activating the tab restores and focuses a minimized headed window,
      // so only do it when capture of a background tab cannot work without it.
      await send("Page.bringToFront");
      requireBrowserActive(workspace);
    };
    const screenshot = () =>
      send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    const headless = await isHeadless(send);
    if (headless) await activate();
    let data: string;
    try {
      ({ data } = await screenshot());
    } catch (error) {
      if (headless) throw error;
      requireBrowserActive(workspace);
      await activate();
      ({ data } = await screenshot());
    }
    const after = await mainFrame();
    if (after.loaderId !== before.loaderId || frameUrl(after) !== url)
      throw changed();
    requireBrowserActive(workspace);
    const path = resolve(out);
    try {
      await writeFile(path, Buffer.from(data, "base64"), {
        mode: 0o600,
        flag: "wx",
      });
    } catch (error) {
      throw new JafError(
        "BROWSER",
        "Could not write the screenshot to a new file.",
        { path, code: (error as NodeJS.ErrnoException).code },
      );
    }
    return { path, url };
  });
}
