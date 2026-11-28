import { readFileSync } from "node:fs";
import { JafError } from "../../errors.js";
import { manualJobSchema, manualJobsSchema } from "../../store/types.js";
import { validate } from "../../validation.js";
import {
  type CommandDefinition,
  humanOutput,
  parseOptions,
  positiveId,
  readJson,
  required,
} from "../command.js";

function readDescription(file: string | undefined): string {
  if (file === undefined && process.stdin.isTTY)
    throw new JafError(
      "USAGE",
      "Pipe the posting description to --description-stdin.",
    );
  try {
    return readFileSync(file ?? 0, "utf8");
  } catch {
    throw new JafError(
      "INVALID_INPUT",
      "Unable to read the posting description.",
    );
  }
}

function additions(args: string[]) {
  const { values } = parseOptions(args, {
    json: { type: "string" },
    company: { type: "string" },
    title: { type: "string" },
    url: { type: "string" },
    "apply-url": { type: "string" },
    location: { type: "string" },
    "work-mode": { type: "string" },
    "description-file": { type: "string" },
    "description-stdin": { type: "boolean" },
    "posted-at": { type: "string" },
  });
  const { json, ...fields } = values;
  if (json !== undefined) {
    if (Object.keys(fields).length)
      throw new JafError(
        "USAGE",
        "Use --json <file> on its own or pass the single-posting flags.",
      );
    const source = readJson(json);
    return validate(
      manualJobsSchema,
      Array.isArray(source) ? source : [source],
      "posting file",
    );
  }
  const company = required(fields.company, "company");
  const title = required(fields.title, "title");
  const url = required(fields.url, "url");
  if (
    (fields["description-file"] !== undefined) ===
    Boolean(fields["description-stdin"])
  )
    throw new JafError(
      "USAGE",
      "Provide exactly one of --description-file or --description-stdin.",
    );
  return [
    validate(
      manualJobSchema,
      {
        company,
        title,
        url,
        apply_url: fields["apply-url"],
        location: fields.location,
        work_mode: fields["work-mode"],
        description: readDescription(fields["description-file"]),
        posted_at: fields["posted-at"],
      },
      "posting",
    ),
  ];
}

/** Dismissal applies to the fingerprint, so name every other job it covers. */
function siblings(action: string, ids: number[]): string[] {
  return ids.length
    ? [
        `Also ${action} ${ids.length} other open job(s) with the same company and title: ${ids.join(", ")}.`,
      ]
    : [];
}

export const command: CommandDefinition = {
  summary:
    "Add postings from outside supported feeds, or dismiss and restore jobs.",
  usage: [
    "jaf jobs add --json <file>",
    "jaf jobs add --company <name> --title <title> --url <url>",
    "    [--apply-url <url>] [--location <text>] [--work-mode remote|hybrid|onsite]",
    "    (--description-file <path> | --description-stdin) [--posted-at <date>] [--json]",
    "jaf jobs dismiss <job_id> [--reason <text>] [--json]",
    "jaf jobs restore <job_id> [--json]",
  ].join("\n       "),
  jsonFileArgument: "add",
  run([action, ...args], { withStore }) {
    switch (action) {
      case "add": {
        const postings = additions(args);
        return withStore((store) => store.addManualJobs(postings));
      }
      case "dismiss": {
        const {
          positionals: [id],
          values,
        } = parseOptions(args, { reason: { type: "string" } }, 1);
        const jobId = positiveId(id, "job");
        const reason =
          values.reason === undefined
            ? null
            : required(values.reason, "reason").trim();
        return withStore((store) => {
          const result = store.dismissJob(jobId, reason);
          return {
            ...result,
            [humanOutput]: [
              `Dismissed job ${jobId}.`,
              ...siblings("dismissed", result.also_dismissed),
            ].join("\n"),
          };
        });
      }
      case "restore": {
        const {
          positionals: [id],
        } = parseOptions(args, {}, 1);
        const jobId = positiveId(id, "job");
        return withStore((store) => {
          const result = store.restoreJob(jobId);
          return {
            ...result,
            [humanOutput]: [
              `Restored job ${jobId} (${result.status}).`,
              ...siblings("restored", result.also_restored),
              ...(result.next_step
                ? [`Run ${result.next_step} to queue it again.`]
                : []),
            ].join("\n"),
          };
        });
      }
      default:
        throw new JafError(
          "USAGE",
          "Expected jobs add, dismiss, or restore. Run jaf jobs --help.",
        );
    }
  },
};
