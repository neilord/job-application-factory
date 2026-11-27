import { z } from "zod";
import {
  attachFile,
  fillForm,
  inspectForm,
  submitForm,
} from "../../browser/forms.js";
import { browserWorker, requireBrowserActive } from "../../browser/tabs.js";
import { assertRealProfile } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { type Attempt, httpUrl } from "../../store/types.js";
import { validate } from "../../validation.js";
import {
  attemptId,
  type CommandDefinition,
  parseOptions,
  readJson,
  required,
} from "../command.js";

const editFile = z
  .array(
    z.strictObject({
      selector: z.string().trim().min(1),
      value: z.union([z.string(), z.boolean(), z.array(z.string())]),
    }),
  )
  .min(1)
  .refine(
    (edits) =>
      new Set(edits.map(({ selector }) => selector)).size === edits.length,
    {
      message: "Each CSS selector may appear only once.",
    },
  );

const target = {
  tab: { type: "string" },
  url: { type: "string" },
  worker: { type: "string" },
} as const;
const selector = { selector: { type: "string" } } as const;
const fields = { fields: { type: "string" } } as const;

function readEdits(path: string) {
  return validate(editFile, readJson(path), "form edits");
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
    "jaf form inspect | fill/check --fields <json-file> | attach [--attempt <id>] --selector <css> --file <path> | submit <attempt> --selector <css> [--fields <json-file>] [--claim-token <token> or JAF_CLAIM_TOKEN] (all require --tab <id> --url <url> and --worker <name> or JAF_WORKER) [--json]",
  async run([subcommand, ...args], { workspace, withStore }) {
    requireBrowserActive(workspace);
    if (subcommand === "inspect") {
      const { values } = parseOptions(args, target);
      return inspectForm(
        workspace,
        ...formTarget(values),
        browserWorker(values.worker),
      );
    }
    if (subcommand === "fill" || subcommand === "check") {
      const { values } = parseOptions(args, { ...target, ...fields });
      const edits = readEdits(required(values.fields, "fields"));
      return fillForm(
        workspace,
        ...formTarget(values),
        edits,
        subcommand === "fill",
        browserWorker(values.worker),
      );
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
        return { ...result, sha256: attachment?.sha256 ?? null };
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
        // Pass the owner to the transactional marker. The preflight also checks
        // ownership before reading from the tab.
        const markClick: (
          id: number,
          formUrl: string,
          attachment: string | null,
          owner: { claim_token: string },
        ) => Attempt = store.markClick.bind(store);
        let marked = false;
        try {
          return await submitForm(
            workspace,
            tab,
            url,
            control,
            edits,
            () => {
              const markedAttempt = markClick(
                number,
                url,
                attempt.cv_attachment_path,
                { claim_token: token },
              );
              marked = true;
              return markedAttempt;
            },
            attempt.cv_attachment_path,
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
