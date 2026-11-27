import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import type { Attempt } from "../store/types.js";
import { type FieldEdit, formAction } from "./document.js";
import { withBrowser } from "./index.js";

type Request = Parameters<typeof formAction>[1];
interface Evaluated {
  result: { objectId?: string; subtype?: string; value?: unknown };
  exceptionDetails?: unknown;
}

async function withForm<T>(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  run: (
    evaluate: (request: Request) => Promise<Evaluated["result"]>,
    setFiles: (objectId: string, files: string[]) => Promise<unknown>,
  ) => Promise<T>,
): Promise<T> {
  if (!/^[a-f0-9]+$/i.test(tab))
    throw new JafError(
      "INVALID_INPUT",
      "Expected a tab ID from jaf browser tabs.",
    );
  return withBrowser(workspace, async (cdp) => {
    const { targetInfo } = await cdp.send<{
      targetInfo: { type: string; url: string };
    }>("Target.getTargetInfo", { targetId: tab });
    if (targetInfo.type !== "page" || targetInfo.url !== url)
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
      const evaluated = await send<Evaluated>("Runtime.callFunctionOn", {
        objectId: action.objectId,
        functionDeclaration: "function (request) { return this(request); }",
        arguments: [{ value: request }],
        returnByValue: request.kind !== "file",
      });
      if (evaluated.exceptionDetails)
        throw new JafError(
          "BROWSER",
          "The form could not be read. Check the tab and CSS selectors.",
        );
      let { result } = evaluated;
      if (
        request.kind === "file" &&
        result.objectId &&
        result.subtype !== "node"
      ) {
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
    return run(evaluate, async (objectId, files) => {
      await send("DOM.setFileInputFiles", { objectId, files });
      await evaluate({ kind: "assign-file" });
    });
  });
}

export async function inspectForm(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
) {
  return withForm(
    workspace,
    tab,
    url,
    async (evaluate) =>
      (await evaluate({ kind: "inspect" })).value as { fields: unknown[] },
  );
}

export async function fillForm(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  edits: FieldEdit[],
  write: boolean,
) {
  return withForm(workspace, tab, url, async (evaluate) => {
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
) {
  const file = resolve(path);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile())
    throw new JafError("INVALID_INPUT", "Expected an existing file to attach.");
  return withForm(workspace, tab, url, async (evaluate, setFiles) => {
    const { objectId } = await evaluate({ kind: "file", selector });
    if (!objectId)
      throw new JafError("BROWSER", "Chrome did not return the file input.");
    await setFiles(objectId, [file]);
    const { files } = (await evaluate({ kind: "filename", selector }))
      .value as { files: string[] };
    return {
      files,
      verified: files.length === 1 && files[0] === basename(file),
    };
  });
}

export async function submitForm(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  selector: string,
  edits: FieldEdit[],
  markClick: () => Attempt,
) {
  return withForm(workspace, tab, url, async (evaluate) => {
    await evaluate({ kind: "check-submit", selector, edits });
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
  });
}
