import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import type { Attempt } from "../store/types.js";
import { type FieldEdit, formAction } from "./document.js";
import { withBrowser } from "./index.js";

type Request = Parameters<typeof formAction>[1];
interface Evaluated {
  result: { objectId?: string; value?: unknown };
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
    const {
      frameTree: { frame },
    } = await send<{
      frameTree: { frame: { id: string } };
    }>("Page.getFrameTree");
    const { executionContextId } = await send<{ executionContextId: number }>(
      "Page.createIsolatedWorld",
      { frameId: frame.id, worldName: "jaf-forms" },
    );
    return run(
      async (request) => {
        const { result, exceptionDetails } = await send<Evaluated>(
          "Runtime.evaluate",
          {
            expression: `(${formAction.toString()})(${JSON.stringify(url)}, ${JSON.stringify(request)})`,
            contextId: executionContextId,
            returnByValue: request.kind !== "file",
          },
        );
        if (exceptionDetails)
          throw new JafError(
            "BROWSER",
            "The form could not be read. Check the tab and CSS selectors.",
          );
        if (
          typeof result.value === "object" &&
          result.value &&
          "error" in result.value
        ) {
          const { error, ...details } = result.value;
          throw new JafError("BROWSER", String(error), details);
        }
        if (request.kind === "file" && result.objectId && !result.value) {
          // Inspect failures serialized as objects on the file-input path.
          const check = await send<Evaluated>("Runtime.callFunctionOn", {
            objectId: result.objectId,
            functionDeclaration:
              "function () { return this instanceof HTMLInputElement ? null : this.error; }",
            returnByValue: true,
          });
          if (check.result.value)
            throw new JafError("BROWSER", String(check.result.value));
        }
        return result;
      },
      (objectId, files) => send("DOM.setFileInputFiles", { objectId, files }),
    );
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
  const { createHash } = await import("node:crypto");
  const { createReadStream } = await import("node:fs");
  const { copyFile, mkdir, mkdtemp, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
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
    return await withForm(workspace, tab, url, async (evaluate, setFiles) => {
      const { objectId } = await evaluate({ kind: "file", selector });
      if (!objectId)
        throw new JafError("BROWSER", "Chrome did not return the file input.");
      await setFiles(objectId, [staged]);
      const { files } = (await evaluate({ kind: "filename", selector }))
        .value as { files: string[] };
      verified = files.length === 1 && files[0] === basename(file);
      return {
        files,
        verified,
        attachment: verified ? { path: staged, sha256 } : null,
      };
    });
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
