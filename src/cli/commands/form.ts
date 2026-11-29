import { z } from "zod";
import type { FormEdit } from "../../browser/document.js";
import {
  attachFile,
  fillForm,
  inspectForm,
  submitForm,
} from "../../browser/forms.js";
import { browserWorker, requireBrowserActive } from "../../browser/tabs.js";
import { assertRealProfile } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { httpUrl, type RequiredQuestion } from "../../store/types.js";
import { validate } from "../../validation.js";
import {
  attemptId,
  type CommandDefinition,
  parseOptions,
  readJson,
  required,
} from "../command.js";

const text = z.string().trim().min(1);
const valueEdit = z.strictObject({
  selector: text,
  value: z.union([z.string(), z.boolean(), z.array(z.string())]),
});
// A choice edit names a combobox, select, radio group, checkbox group, or
// button group by CSS selector or question label and picks options by their
// visible labels.
const choiceEdit = z
  .strictObject({
    selector: text.optional(),
    label: text.optional(),
    choose: z.union([text, z.array(text), z.boolean()]),
    search: text.optional(),
  })
  .refine(
    ({ selector, label }) => (selector === undefined) !== (label === undefined),
    {
      message: "Give exactly one of selector or label.",
    },
  );
const editFile = z
  .array(z.union([valueEdit, choiceEdit]))
  .min(1)
  .refine(
    (edits) =>
      new Set(
        edits.map((edit) =>
          edit.selector !== undefined
            ? `selector:${edit.selector}`
            : `label:${"label" in edit ? edit.label : ""}`,
        ),
      ).size === edits.length,
    {
      message: "Each CSS selector or label may appear only once.",
    },
  );

const target = {
  tab: { type: "string" },
  url: { type: "string" },
  worker: { type: "string" },
} as const;
const selector = { selector: { type: "string" } } as const;
const fields = { fields: { type: "string" } } as const;

export function parseEdits(value: unknown): FormEdit[] {
  return validate(editFile, value, "form edits").map((edit) => {
    if ("value" in edit) return edit;
    const { selector, label, choose, search } = edit;
    return {
      ...(selector === undefined ? {} : { selector }),
      ...(label === undefined ? {} : { label }),
      ...(search === undefined ? {} : { search }),
      choose,
    };
  });
}

function readEdits(path: string): FormEdit[] {
  return parseEdits(readJson(path));
}

function formTarget(values: {
  tab?: string | undefined;
  url?: string | undefined;
}) {
  const tab = required(values.tab, "tab");
  const url = new URL(
    validate(httpUrl, required(values.url, "url"), "tab URL"),
  );
  if (url.username || url.password)
    throw new JafError("INVALID_INPUT", "The tab URL must omit credentials.");
  return [tab, url.href] as const;
}

export const command: CommandDefinition = {
  summary: "Inspect and fill application forms in the dedicated Chrome.",
  usage:
    "jaf form inspect | fill --fields <json-file> (value or choice edits) | check [--fields <json-file>] | attach [--attempt <id>] --selector <css> --file <path> | submit <attempt> --selector <css> [--fields <json-file>] [--claim-token <token> or JAF_CLAIM_TOKEN] (all require --tab <id> --url <url> and --worker <name> or JAF_WORKER) [--json]",
  async run([subcommand, ...args], { workspace, withStore }) {
    requireBrowserActive(workspace);
    // Keep each form command's required-unanswered list on the worker's
    // attempt whose posting or application URL is the tab URL, so a
    // rehearsal DRAFTED record can refuse an incomplete draft. A page
    // without any form control (a posting overview) says nothing about the
    // form and is not kept. Other forms report attempt_id null.
    const remember = async <
      T extends { required_unanswered: RequiredQuestion[]; controls: number },
    >(
      worker: string,
      url: string,
      { controls, ...result }: T,
    ) => ({
      ...result,
      attempt_id:
        controls > 0
          ? await withStore((store) =>
              store.recordFormCompleteness(
                worker,
                url,
                result.required_unanswered,
              ),
            )
          : null,
    });
    if (subcommand === "inspect") {
      const { values } = parseOptions(args, target);
      const [tab, url] = formTarget(values);
      const worker = browserWorker(values.worker);
      return remember(
        worker,
        url,
        await inspectForm(workspace, tab, url, worker),
      );
    }
    if (subcommand === "fill" || subcommand === "check") {
      const { values } = parseOptions(args, { ...target, ...fields });
      // check without --fields only reports the required-unanswered list.
      const edits =
        subcommand === "check" && values.fields === undefined
          ? []
          : readEdits(required(values.fields, "fields"));
      const [tab, url] = formTarget(values);
      const worker = browserWorker(values.worker);
      const result = await remember(
        worker,
        url,
        await fillForm(
          workspace,
          tab,
          url,
          edits,
          subcommand === "fill",
          worker,
        ),
      );
      if (subcommand === "check" && result.required_unanswered.length > 0)
        return {
          ...result,
          guidance:
            "Use jaf form fill to answer the listed fields or re-select their choices, then run jaf form check again.",
        };
      return result;
    }
    if (subcommand === "attach") {
      const { values } = parseOptions(args, {
        ...target,
        ...selector,
        file: { type: "string" },
        attempt: { type: "string" },
      });
      const [tab, url] = formTarget(values);
      const control = required(values.selector, "selector");
      const file = required(values.file, "file");
      const worker = browserWorker(values.worker);
      const number =
        values.attempt === undefined ? undefined : attemptId(values.attempt);
      return withStore(async (store) => {
        const { attachment, ...result } = await store.attachCv(
          url,
          file,
          (source) => attachFile(workspace, tab, url, control, source, worker),
          number,
        );
        return {
          ...result,
          sha256: attachment?.sha256 ?? null,
          mode: attachment?.mode ?? null,
        };
      });
    }
    if (subcommand === "submit") {
      const {
        values,
        positionals: [id],
      } = parseOptions(
        args,
        {
          ...target,
          ...selector,
          ...fields,
          "claim-token": { type: "string" },
        },
        1,
      );
      const number = attemptId(id);
      const [tab, url] = formTarget(values);
      const control = required(values.selector, "selector");
      assertRealProfile(workspace);
      const edits = values.fields === undefined ? [] : readEdits(values.fields);
      const token = required(
        values["claim-token"] ?? process.env.JAF_CLAIM_TOKEN,
        "claim-token",
      );
      const worker = browserWorker(values.worker);
      return withStore(async (store) => {
        const conflict = () =>
          new JafError(
            "CONFLICT",
            "Application attempt was released or already marked for submission.",
          );
        const attempt = store.getAttempt(number);
        if (!attempt)
          throw new JafError("NOT_FOUND", "Application attempt not found.");
        if (attempt.worker !== worker || attempt.claim_token !== token)
          throw new JafError(
            "CONFLICT",
            "The worker or claim token does not match the attempt.",
          );
        if (attempt.released_at || attempt.click_marker_at) throw conflict();
        // Refuse before touching the page, not only inside the marker callback.
        store.assertSubmitAllowed(number);
        let marked = false;
        try {
          return await submitForm(
            workspace,
            tab,
            url,
            control,
            edits,
            () => {
              const markedAttempt = store.markClick(
                number,
                url,
                attempt.cv_attachment_path,
                { claim_token: token },
              );
              marked = true;
              return markedAttempt;
            },
            attempt.cv_attachment_path === null
              ? null
              : {
                  path: attempt.cv_attachment_path,
                  mode: attempt.cv_attachment_mode ?? "input",
                  scope: store.cvAttachmentScope(number),
                },
            worker,
          );
        } catch (error) {
          if (
            !marked &&
            error instanceof JafError &&
            error.code === "BROWSER"
          ) {
            // A concurrent submit can navigate the tab during preflight.
            const current = store.getAttempt(number);
            if (current?.released_at || current?.click_marker_at)
              throw conflict();
          }
          throw error;
        }
      });
    }
    throw new JafError(
      "USAGE",
      "Expected form inspect, fill, check, attach, or submit.",
    );
  },
};
