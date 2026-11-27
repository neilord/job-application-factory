import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import type { Attempt } from "../store/types.js";
import { type FieldEdit, formAction } from "./document.js";
import { withBrowser } from "./index.js";
import { workerPage } from "./page.js";
import { browserWorker, requireBrowserActive } from "./tabs.js";

type Request = Parameters<typeof formAction>[1];
interface Evaluated {
  result: { objectId?: string; className?: string; value?: unknown };
  exceptionDetails?: unknown;
}

async function withForm<T>(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  worker: string,
  run: (
    evaluate: (request: Request) => Promise<Evaluated["result"]>,
    setFile: (objectId: string, path: string) => Promise<void>,
    filePath: (objectId: string) => Promise<string>,
  ) => Promise<T>,
): Promise<T> {
  requireBrowserActive(workspace);
  return withBrowser(workspace, async (cdp) => {
    const page = await workerPage(cdp, workspace, worker, tab);
    if (page.url !== url)
      throw new JafError(
        "BROWSER",
        "The tab URL changed or the tab is unavailable.",
      );
    const { sessionId } = await cdp.send<{ sessionId: string }>(
      "Target.attachToTarget",
      { targetId: tab, flatten: true },
    );
    const send = <T>(method: string, params?: object) =>
      cdp.send<T>(method, params, sessionId);
    const mainFrame = async () =>
      (
        await send<{
          frameTree: { frame: { id: string; loaderId: string } };
        }>("Page.getFrameTree")
      ).frameTree.frame;
    const frame = await mainFrame();
    const { executionContextId } = await send<{ executionContextId: number }>(
      "Page.createIsolatedWorld",
      { frameId: frame.id, worldName: "jaf-forms" },
    );
    const { result: action } = await send<Evaluated>("Runtime.evaluate", {
      expression: `(${formAction.toString()}).bind({ document, root: document.documentElement }, ${JSON.stringify(url)})`,
      contextId: executionContextId,
    });
    const current = await mainFrame();
    if (
      !action.objectId ||
      current.id !== frame.id ||
      current.loaderId !== frame.loaderId
    )
      throw new JafError("BROWSER", "The tab document changed.");

    const evaluate = async (request: Request) => {
      if (request.kind !== "submit") requireBrowserActive(workspace);
      const evaluated = await send<Evaluated>("Runtime.callFunctionOn", {
        objectId: action.objectId,
        functionDeclaration: "function (request) { return this(request); }",
        arguments: [{ value: request }],
        returnByValue: !["file", "submission-file"].includes(request.kind),
      });
      if (evaluated.exceptionDetails)
        throw new JafError(
          "BROWSER",
          "The form could not be read. Check the tab and CSS selectors.",
        );
      let { result } = evaluated;
      if (result.objectId && result.className === "Object") {
        ({ result } = await send<Evaluated>("Runtime.callFunctionOn", {
          objectId: result.objectId,
          functionDeclaration: "function () { return this; }",
          returnByValue: true,
        }));
      }
      if (
        typeof result.value === "object" &&
        result.value &&
        "error" in result.value
      ) {
        const { error, ...details } = result.value;
        throw new JafError("BROWSER", String(error), details);
      }
      return result;
    };
    return run(
      evaluate,
      async (objectId, path) => {
        requireBrowserActive(workspace);
        await send("DOM.setFileInputFiles", { objectId, files: [path] });
        await evaluate({ kind: "assign-file" });
      },
      async (objectId) =>
        (await send<{ path: string }>("DOM.getFileInfo", { objectId })).path,
    );
  });
}

export async function inspectForm(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  worker = browserWorker(),
) {
  return withForm(
    workspace,
    tab,
    url,
    worker,
    async (evaluate) =>
      (await evaluate({ kind: "inspect" })).value as {
        fields: unknown[];
        submit_controls: {
          selector: string;
          label: string;
          disabled: boolean;
        }[];
      },
  );
}

export async function fillForm(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  edits: FieldEdit[],
  write: boolean,
  worker = browserWorker(),
) {
  return withForm(workspace, tab, url, worker, async (evaluate) => {
    if (write) await evaluate({ kind: "fill", edits });
    const { fields } = (await evaluate({ kind: "verify", edits })).value as {
      fields: { selector: string; matches: boolean; valid: boolean }[];
    };
    return {
      fields,
      verified: fields.every(({ matches, valid }) => matches && valid),
    };
  });
}

export async function attachFile(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  selector: string,
  path: string,
  worker = browserWorker(),
) {
  requireBrowserActive(workspace);
  const file = resolve(path);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile())
    throw new JafError("INVALID_INPUT", "Expected an existing file to attach.");

  // Chrome can read the file when the form submits, after this command exits.
  // Keep a private copy with the original filename and give Chrome that path.
  const directory = join(workspace.cv, ".attachments");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const snapshot = await mkdtemp(join(directory, "cv-"));
  const staged = join(snapshot, basename(file));
  let verified = false;
  try {
    await copyFile(file, staged);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(staged)) hash.update(chunk);
    const sha256 = hash.digest("hex");
    return await withForm(
      workspace,
      tab,
      url,
      worker,
      async (evaluate, setFile) => {
        const { objectId } = await evaluate({ kind: "file", selector });
        if (!objectId)
          throw new JafError(
            "BROWSER",
            "Chrome did not return the file input.",
          );
        await setFile(objectId, staged);
        const { files, matchesStaged } = (
          await evaluate({ kind: "filename", selector })
        ).value as { files: string[]; matchesStaged: boolean };
        verified = matchesStaged && files[0] === basename(staged);
        return {
          files,
          verified,
          attachment: verified ? { path: staged, sha256 } : null,
        };
      },
    );
  } finally {
    if (!verified) await rm(snapshot, { recursive: true, force: true });
  }
}

export async function submitForm(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  selector: string,
  edits: FieldEdit[],
  markClick: () => Attempt,
  expectedAttachment: string | null = null,
  worker = browserWorker(),
) {
  return withForm(
    workspace,
    tab,
    url,
    worker,
    async (evaluate, _setFile, filePath) => {
      await evaluate({ kind: "check-submit", selector, edits });
      if (expectedAttachment !== null) {
        // Read paths from the pinned File objects, which are rechecked at click.
        for (let index = 0; ; index++) {
          const { objectId } = await evaluate({
            kind: "submission-file",
            index,
          });
          if (!objectId)
            throw new JafError(
              "BROWSER",
              "The form does not contain the CV attached to this attempt.",
            );
          if ((await filePath(objectId)) === expectedAttachment) break;
        }
      }
      const attempt = markClick();
      try {
        const { value } = await evaluate({ kind: "submit", selector, edits });
        if ((value as { clicked?: boolean } | undefined)?.clicked !== true)
          throw new JafError("BROWSER", "Chrome did not confirm the click.");
        return { attempt, clicked: true };
      } catch {
        throw new JafError(
          "BROWSER",
          "Submit was marked. Inspect the tab for confirmation and record the outcome. Never retry this click.",
          { attempt_id: attempt.id, click_marker_at: attempt.click_marker_at },
        );
      }
    },
  );
}
