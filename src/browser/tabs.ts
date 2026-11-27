import { lstatSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import type { Cdp } from "./cdp.js";

export function requireBrowserActive(workspace: WorkspacePaths): void {
  if (lstatSync(workspace.stop, { throwIfNoEntry: false }))
    throw new JafError(
      "STOPPED",
      "Workspace is stopped. Run jaf resume to continue.",
    );
}

export function browserWorker(worker = process.env.JAF_WORKER): string {
  if (!worker?.trim())
    throw new JafError("USAGE", "Set --worker or JAF_WORKER first.");
  if (process.env.JAF_WORKER && worker !== process.env.JAF_WORKER)
    throw new JafError("CONFLICT", "--worker must match JAF_WORKER.");
  return worker;
}

export function webUrl(input: string): URL | null {
  const url = URL.parse(input);
  return url &&
    ["http:", "https:"].includes(url.protocol) &&
    !url.username &&
    !url.password
    ? url
    : null;
}

export function requireWebUrl(input: string): URL {
  const url = webUrl(input);
  if (!url)
    throw new JafError(
      "INVALID_INPUT",
      "Expected an HTTP or HTTPS URL without credentials.",
    );
  return url;
}

export interface Page {
  targetId: string;
  url: string;
  title: string;
  openerId?: string | undefined;
}

export async function listPages(
  cdp: Cdp,
  signal?: AbortSignal,
): Promise<Page[]> {
  const { targetInfos } = await cdp.send<{
    targetInfos: (Page & { type: string })[];
  }>("Target.getTargets", {}, undefined, signal);
  return targetInfos
    .filter(({ type }) => type === "page")
    .map(({ targetId, url, title, openerId }) => ({
      targetId,
      url,
      title,
      openerId,
    }));
}

function tagPath({ browser }: WorkspacePaths, targetId: string): string {
  if (!/^[a-f\d]+$/iu.test(targetId))
    throw new JafError("BROWSER", "Chrome returned an invalid tab ID.");
  return join(browser, "jaf-tabs", targetId);
}

async function owner(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function workerPages(
  cdp: Cdp,
  workspace: WorkspacePaths,
  worker: string,
): Promise<Page[]> {
  const pages = await listPages(cdp);
  const owners = new Map(
    await Promise.all(
      pages.map(
        async ({ targetId }) =>
          [targetId, await owner(tagPath(workspace, targetId))] as const,
      ),
    ),
  );
  const byId = new Map(pages.map((page) => [page.targetId, page]));
  return pages.filter((page) => {
    let current: Page | undefined = page;
    // A popup inherits the ownership of its nearest tagged opener.
    const seen = new Set<string>();
    while (current && !seen.has(current.targetId)) {
      const workerTag = owners.get(current.targetId);
      if (workerTag !== undefined) return workerTag === worker;
      seen.add(current.targetId);
      current = current.openerId ? byId.get(current.openerId) : undefined;
    }
    return false;
  });
}

export async function openWorkerPage(
  cdp: Cdp,
  workspace: WorkspacePaths,
  worker: string,
  url: string,
) {
  const href = requireWebUrl(url).href;
  await mkdir(join(workspace.browser, "jaf-tabs"), {
    recursive: true,
    mode: 0o700,
  });
  requireBrowserActive(workspace);
  const { targetId } = await cdp.send<{ targetId: string }>(
    "Target.createTarget",
    // Background tabs keep the minimized dedicated window from taking focus.
    { url: href, background: true },
  );
  try {
    await writeFile(tagPath(workspace, targetId), worker, {
      mode: 0o600,
      flag: "wx",
    });
  } catch (error) {
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    throw error;
  }
  return { targetId };
}

export async function closeWorkerPages(
  cdp: Cdp,
  workspace: WorkspacePaths,
  worker: string,
  checkStop?: () => void,
) {
  const pages = await workerPages(cdp, workspace, worker);
  const closed: string[] = [];
  for (const { targetId } of pages) {
    checkStop?.();
    try {
      const { success } = await cdp.send<{ success: boolean }>(
        "Target.closeTarget",
        { targetId },
      );
      if (!success)
        throw new JafError("BROWSER", "Chrome could not close the tab.");
      closed.push(targetId);
    } catch (error) {
      // A popup can already be gone after closing its opener.
      if ((await listPages(cdp)).some((page) => page.targetId === targetId))
        throw error;
    }
    await rm(tagPath(workspace, targetId), { force: true });
  }
  return { closed };
}
