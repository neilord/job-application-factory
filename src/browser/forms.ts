import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import type {
  Attempt,
  CvAttachmentMode,
  RequiredQuestion,
} from "../store/types.js";
import {
  type ChoiceEdit,
  type ChoiceKind,
  choiceKit,
  committedComboboxValue,
  dateKit,
  matchOption,
  type Point,
  requiredMarker,
  selectedButtons,
} from "./choices.js";
import {
  type FieldEdit,
  type FormEdit,
  type FormRequest,
  formAction,
  satisfiedCheckbox,
} from "./document.js";
import { withBrowser } from "./index.js";
import { workerPage } from "./page.js";
import { browserWorker, requireBrowserActive } from "./tabs.js";

interface Evaluated {
  result: { objectId?: string; className?: string; value?: unknown };
  exceptionDetails?: unknown;
}
type Evaluate = (request: FormRequest) => Promise<Evaluated["result"]>;
type ChoiceStep = Extract<FormRequest, { kind: "choice" }>["step"];
type Step = (phase: ChoiceStep) => Promise<StepResult>;
type ChoiceFailure = (message: string, details?: object) => JafError;
// Trusted pointer and keyboard input for widgets that ignore scripted events.
interface PageInput {
  focus: () => Promise<void>;
  click: (
    point: Point,
    confirmHit?: () => Promise<boolean>,
  ) => Promise<boolean>;
  type: (text: string) => Promise<void>;
  escape: () => Promise<void>;
}

async function withForm<T>(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  worker: string,
  run: (
    evaluate: Evaluate,
    setFile: (objectId: string, path: string) => Promise<void>,
    filePath: (objectId: string) => Promise<string>,
    input: PageInput,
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
      expression: `((satisfiedCheckbox) => (${formAction.toString()}).bind(
        { document, root: document.documentElement },
        ${JSON.stringify(url)},
        (${choiceKit.toString()})(${matchOption.toString()}, ${selectedButtons.toString()}, satisfiedCheckbox, ${requiredMarker.toString()}, ${dateKit.toString()}, ${committedComboboxValue.toString()}),
        satisfiedCheckbox,
      ))(${satisfiedCheckbox.toString()})`,
      contextId: executionContextId,
    });
    const current = await mainFrame();
    if (
      !action.objectId ||
      current.id !== frame.id ||
      current.loaderId !== frame.loaderId
    )
      throw new JafError("BROWSER", "The tab document changed.");

    const evaluate = async (request: FormRequest) => {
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
    let focused = false;
    // Background worker tabs keep focus-dependent widgets working.
    const focus = async () => {
      requireBrowserActive(workspace);
      if (focused) return;
      await send("Emulation.setFocusEmulationEnabled", { enabled: true });
      focused = true;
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
      {
        focus,
        async click({ x, y }, confirmHit) {
          await focus();
          await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
          if (confirmHit && !(await confirmHit())) return false;
          for (const type of ["mousePressed", "mouseReleased"])
            await send("Input.dispatchMouseEvent", {
              type,
              x,
              y,
              button: "left",
              buttons: type === "mousePressed" ? 1 : 0,
              clickCount: 1,
            });
          return true;
        },
        async type(text) {
          await focus();
          await send("Input.insertText", { text });
        },
        async escape() {
          await focus();
          for (const type of ["keyDown", "keyUp"])
            await send("Input.dispatchKeyEvent", {
              type,
              key: "Escape",
              code: "Escape",
              windowsVirtualKeyCode: 27,
            });
        },
      },
    );
  });
}

interface StepResult {
  kind: ChoiceKind;
  done?: boolean;
  click?: Point;
  option?: string;
  type?: string;
  options?: string[];
  ambiguous?: boolean;
  busy?: boolean;
  value?: unknown;
  expanded?: boolean;
  escape?: boolean;
  committed?: boolean;
  matches?: boolean;
  valid?: boolean;
  editable?: boolean;
  moving?: boolean;
  formats?: number;
  picked?: string | null;
  popup?: boolean;
  shown?: boolean;
  unambiguous?: boolean;
  text?: string;
}

const optionTimeout = 5_000;
// How long an opened list may show no match before an editable combobox
// gets a search typed.
const openTime = 1_000;
const commitTimeout = 3_000;
const pollInterval = 100;
const settleTime = 2_000;
const uploadTimeout = 8_000;

function detailsOf(error: unknown): Record<string, unknown> | undefined {
  if (!(error instanceof JafError)) return undefined;
  const { details } = error;
  return typeof details === "object" && details !== null
    ? (details as Record<string, unknown>)
    : undefined;
}

function editKey(edit: FormEdit) {
  return "label" in edit && edit.label !== undefined
    ? { label: edit.label }
    : { selector: edit.selector ?? "" };
}

// A text date picker: click it, then type each candidate display format
// until the open calendar marks the wanted day (or, with no calendar, the
// text reads back as that date alone), close the calendar with Escape, and
// leave the field. The kit records the accepted format on the input.
async function chooseDate(
  step: Step,
  input: PageInput,
  start: StepResult,
  failure: ChoiceFailure,
) {
  if (!start.click) throw failure("The date picker could not be clicked.");
  await input.click(start.click);
  const tried: string[] = [];
  for (let format = 0; format < (start.formats ?? 0); format++) {
    const typed = await step({ phase: "date", action: "type", format });
    if (typed.type === undefined) break;
    await input.type(typed.type);
    tried.push(typed.type);
    // Pickers parse typed text on change and redraw the calendar.
    let read: StepResult | undefined;
    const deadline = performance.now() + openTime;
    for (;;) {
      await sleep(pollInterval * 2);
      read = await step({ phase: "date", action: "read", format });
      if (read.picked || !read.popup || performance.now() > deadline) break;
    }
    // An open calendar must mark exactly the requested day. Without one, the
    // typed text must stay and mean only that date.
    const accepted =
      read.value === read.text &&
      (read.picked
        ? read.shown === true
        : !read.popup && read.unambiguous === true);
    if (!accepted) continue;
    await input.escape();
    const committed = performance.now() + commitTimeout;
    for (;;) {
      const state = await step({ phase: "date", action: "commit", format });
      if (state.committed && !state.popup) return;
      if (performance.now() > committed)
        throw failure("The date picker did not keep the typed date.", {
          value: state.value,
          popup: state.popup,
        });
      await input.escape();
      await sleep(pollInterval);
    }
  }
  await input.escape();
  throw failure(
    "The date picker did not show the requested date in any known format. Use the browser UI and check the result.",
    { tried },
  );
}

async function choose(
  evaluate: Evaluate,
  input: PageInput,
  edit: ChoiceEdit,
  attempt = 1,
): Promise<void> {
  const step: Step = async (phase) =>
    (await evaluate({ kind: "choice", edit, step: phase })).value as StepResult;
  const failure = (message: string, details: object = {}) =>
    new JafError("BROWSER", message, { ...editKey(edit), ...details });

  // Widgets can react to focus, so emulate it before the first step.
  await input.focus();
  let result = await step({ phase: "start" });
  if (result.done) return;
  if (result.kind === "date") {
    await chooseDate(step, input, result, failure);
    return;
  }
  if (result.kind !== "combobox") {
    // Each click toggles one option. Stop if a click leaves the state as it was.
    let previous: string | undefined;
    for (let clicks = 0; !result.done; clicks++) {
      if (!result.click || clicks > 50)
        throw failure("The choice could not be applied.");
      if (result.option === previous) {
        const deadline = performance.now() + commitTimeout;
        while (result.option === previous && !result.done) {
          if (performance.now() > deadline)
            throw failure(
              result.kind === "buttons"
                ? `Clicking "${previous}" showed no selected state, so the choice could not be verified.`
                : `Clicking "${previous}" did not change its state.`,
            );
          await sleep(pollInterval);
          result = await step({ phase: "start" });
        }
        continue;
      }
      previous = result.option;
      await input.click(result.click);
      result = await step({ phase: "start" });
    }
    return;
  }

  const cancel = async () => {
    const state = await step({ phase: "cancel" });
    if (state.escape) await input.escape();
  };
  try {
    const state = await chooseCombobox(step, input, edit, result, failure);
    if (!state) return;
    if (attempt === 1) {
      // A missed click can leave a search open. Dismiss it before retrying.
      await cancel();
      const deadline = performance.now() + commitTimeout;
      while ((await step({ phase: "closed" })).expanded) {
        if (performance.now() > deadline)
          throw failure("The combobox menu did not close.", state);
        await sleep(pollInterval);
      }
    } else {
      throw failure("The combobox did not keep the chosen option.", state);
    }
  } catch (error) {
    // The tab might have changed or stopped. Keep the original failure.
    await cancel().catch(() => {});
    throw error;
  }
  await choose(evaluate, input, edit, attempt + 1);
}

async function chooseCombobox(
  step: Step,
  input: PageInput,
  edit: ChoiceEdit,
  result: StepResult,
  failure: ChoiceFailure,
) {
  // The start step opens the list with a click, or types a search when the
  // control cannot be clicked. An editable combobox gets a search typed once
  // the open list shows no match (or right away when the edit names one).
  // A previous menu's scroll animation can also shift the opening click.
  const openingDeadline = performance.now() + commitTimeout;
  while (result.click) {
    const { x, y } = result.click;
    if (
      await input.click(result.click, async () => {
        const current = await step({ phase: "start", scroll: false });
        return current.click?.x === x && current.click.y === y;
      })
    )
      break;
    if (performance.now() > openingDeadline)
      throw failure("The combobox moved before it could be opened.");
    await sleep(pollInterval);
    result = await step({ phase: "start" });
    if (result.done) return;
  }
  let typed = result.type !== undefined;
  if (result.type !== undefined) await input.type(result.type);
  let deadline = performance.now() + optionTimeout;
  let seen: string | undefined;
  let since = performance.now();
  const opened = performance.now();
  // The open list before a search, reported if the search finds nothing.
  let listed: StepResult | undefined;
  const search = async () => {
    const searched = await step({ phase: "search" });
    if (searched.type === undefined) return false;
    await input.type(searched.type);
    typed = true;
    deadline = performance.now() + optionTimeout;
    seen = undefined;
    since = performance.now();
    return true;
  };
  if (!typed && edit.search !== undefined) await search();

  // Wait for the option list to settle after debounced searches. Click a
  // match once two polls agree on the list and on where the option is: pages
  // keep scrolling for a moment after a menu opens, and a click computed
  // during that motion lands on a neighbouring option. Give up early when a
  // non-empty list without a match stays unchanged.
  let point: string | undefined;
  for (;;) {
    result = await step({ phase: "options" });
    const options = JSON.stringify(result.options ?? []);
    const { click, option } = result;
    const at = click ? `${click.x},${click.y}` : undefined;
    if (click && at === point && options === seen && option) {
      // Moving the pointer can trigger a layout change or scroll. Check the
      // option again before pressing at the previously measured point.
      const clicked = await input.click(click, async () => {
        const current = await step({ phase: "options" });
        return (
          current.option === option &&
          current.click?.x === click.x &&
          current.click.y === click.y &&
          JSON.stringify(current.options ?? []) === options
        );
      });
      if (clicked) break;
      point = undefined;
    } else {
      point = at;
    }
    const now = performance.now();
    if (options !== seen) since = now;
    seen = options;
    // Opening showed nothing usable: no list, an empty list (an async
    // lookup), or a steady list without the option. Search instead.
    if (
      !typed &&
      result.editable &&
      !result.click &&
      !result.busy &&
      now - (result.options?.length ? since : opened) > openTime
    ) {
      if (result.options?.length) listed = result;
      if (await search()) {
        await sleep(pollInterval);
        continue;
      }
    }
    const settled =
      Boolean(result.options?.length) &&
      !result.busy &&
      !result.moving &&
      now - since > settleTime;
    if (now > deadline || (settled && !result.click)) {
      if (!result.options?.length && listed) result = listed;
      const message = !result.options?.length
        ? "No options appeared for the combobox."
        : result.moving
          ? "The option list kept moving, so no option was clicked."
          : result.ambiguous
            ? "More than one option matches. Use the full option label."
            : "No option matches the requested value.";
      throw failure(message, { options: result.options ?? [] });
    }
    await sleep(pollInterval);
  }

  const option = result.option ?? "";
  const committed = performance.now() + commitTimeout;
  for (;;) {
    const state = await step({ phase: "commit", option });
    if (state.committed) return;
    if (performance.now() > committed)
      return {
        option,
        value: state.value,
        expanded: state.expanded,
      };
    await sleep(pollInterval);
  }
}

async function verifyEdits(evaluate: Evaluate, edits: FormEdit[]) {
  const fieldEdits = edits.filter(
    (edit): edit is FieldEdit => !("choose" in edit),
  );
  const fields = fieldEdits.length
    ? [
        ...(
          (await evaluate({ kind: "verify", edits: fieldEdits })).value as {
            fields: { selector: string; matches: boolean; valid: boolean }[];
          }
        ).fields,
      ]
    : [];
  const results: {
    selector?: string;
    label?: string;
    matches: boolean;
    valid: boolean;
    value?: unknown;
  }[] = [];
  for (const edit of edits) {
    if (!("choose" in edit)) {
      const field = fields.shift();
      if (field) results.push(field);
      continue;
    }
    const { matches, valid, value } = (
      await evaluate({ kind: "choice", edit, step: { phase: "verify" } })
    ).value as StepResult;
    results.push({
      ...editKey(edit),
      matches: matches === true,
      valid: valid === true,
      value,
    });
  }
  return results;
}

export async function inspectForm(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  worker = browserWorker(),
) {
  return withForm(workspace, tab, url, worker, async (evaluate) => {
    await settle(evaluate);
    return (await evaluate({ kind: "inspect" })).value as {
      fields: unknown[];
      choices: unknown[];
      required_unanswered: RequiredQuestion[];
      controls: number;
      submit_controls: {
        selector: string;
        label: string;
        disabled: boolean;
      }[];
    };
  });
}

const settleQuiet = 600;
const settleTimeout = 5_000;

// Waits until the page has gone settleQuiet ms without a DOM change (at
// most settleTimeout), so answers that reveal or remove conditional
// questions have rendered before completeness is read.
async function settle(evaluate: Evaluate) {
  const deadline = performance.now() + settleTimeout;
  for (;;) {
    const { quiet } = (await evaluate({ kind: "settle" })).value as {
      quiet: number;
    };
    if (quiet >= settleQuiet || performance.now() >= deadline) return;
    await sleep(Math.max(pollInterval, settleQuiet - quiet));
  }
}

export async function fillForm(
  workspace: WorkspacePaths,
  tab: string,
  url: string,
  edits: FormEdit[],
  write: boolean,
  worker = browserWorker(),
) {
  return withForm(
    workspace,
    tab,
    url,
    worker,
    async (evaluate, _setFile, _filePath, input) => {
      if (write) {
        // Apply edits in order: an answer can reveal the next question.
        let batch: { edit: FieldEdit; index: number }[] = [];
        const flush = async () => {
          if (!batch.length) return;
          const pending = batch;
          batch = [];
          try {
            await evaluate({
              kind: "fill",
              edits: pending.map(({ edit }) => edit),
            });
          } catch (error) {
            const index = detailsOf(error)?.index;
            if (error instanceof JafError && typeof index === "number")
              throw new JafError(error.code, error.message, {
                ...detailsOf(error),
                index: pending[index]?.index ?? index,
              });
            throw error;
          }
        };
        for (const [index, edit] of edits.entries()) {
          if (!("choose" in edit)) {
            batch.push({ edit, index });
            continue;
          }
          await flush();
          try {
            await choose(evaluate, input, edit);
          } catch (error) {
            if (error instanceof JafError)
              throw new JafError(error.code, error.message, {
                ...detailsOf(error),
                index,
              });
            throw error;
          }
        }
        await flush();
      }
      await settle(evaluate);
      const fields = await verifyEdits(evaluate, edits);
      const { required_unanswered, controls } = (
        await evaluate({ kind: "completeness" })
      ).value as { required_unanswered: RequiredQuestion[]; controls: number };
      return {
        fields,
        verified: fields.every(({ matches, valid }) => matches && valid),
        required_unanswered,
        controls,
      };
    },
  );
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
        const deadline = performance.now() + uploadTimeout;
        for (;;) {
          const { files, mode, pending, scope } = (
            await evaluate({ kind: "filename" })
          ).value as {
            files: string[];
            mode: CvAttachmentMode | null;
            pending?: boolean;
            scope?: string;
          };
          if (!pending || performance.now() >= deadline) {
            const attachment =
              mode && files[0] === basename(staged)
                ? { path: staged, sha256, mode, scope: scope ?? null }
                : null;
            verified = attachment !== null;
            return { files, verified, attachment };
          }
          await sleep(pollInterval);
        }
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
  edits: FormEdit[],
  markClick: () => Attempt,
  expectedAttachment: {
    path: string;
    mode: CvAttachmentMode;
    scope?: string | null;
  } | null = null,
  worker = browserWorker(),
) {
  return withForm(
    workspace,
    tab,
    url,
    worker,
    async (evaluate, _setFile, filePath) => {
      if (expectedAttachment?.mode === "uploaded" && !expectedAttachment.scope)
        throw new JafError(
          "CONFLICT",
          "The CV upload was recorded before jaf kept the uploader's container. Attach the CV again with jaf form attach before submitting.",
        );
      const review = {
        selector,
        edits,
        ...(expectedAttachment?.mode === "uploaded"
          ? {
              uploadedFilename: basename(expectedAttachment.path),
              uploadedScope: expectedAttachment.scope ?? "",
            }
          : {}),
      };
      await evaluate({ kind: "check-submit", ...review });
      if (expectedAttachment?.mode === "input") {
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
          if ((await filePath(objectId)) === expectedAttachment.path) break;
        }
      }
      const attempt = markClick();
      try {
        const { value } = await evaluate({ kind: "submit", ...review });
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
