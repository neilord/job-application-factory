import { loadPreferences } from "../../config/index.js";
import { recordSchema } from "../../store/types.js";
import { validate } from "../../validation.js";
import {
  claimOwner,
  claimOwnerHelp,
  claimOwnerOptions,
} from "../../workers/ownership.js";
import {
  attemptId,
  type CommandDefinition,
  parseOptions,
  readJson,
  required,
} from "../command.js";

export const command: CommandDefinition = {
  summary: "Record an application outcome and its evidence.",
  usage: `jaf record <attempt> --status <status> --answers <file> --evidence <text> [--cv-variant <name>] [--cv-path <file>] [--screenshot <file>] [--confirmation-url <url>] ${claimOwnerHelp} [--json]`,
  async run(args, { workspace, withStore }) {
    const {
      positionals: [id],
      values,
    } = parseOptions(
      args,
      {
        ...claimOwnerOptions,
        status: { type: "string" },
        answers: { type: "string" },
        evidence: { type: "string" },
        "cv-variant": { type: "string" },
        "cv-path": { type: "string" },
        screenshot: { type: "string" },
        "confirmation-url": { type: "string" },
      },
      1,
    );
    const attemptNumber = attemptId(id);
    const data = validate(
      recordSchema,
      {
        status: required(values.status, "status"),
        answers: readJson(required(values.answers, "answers")),
        evidence: required(values.evidence, "evidence"),
        cv_variant: values["cv-variant"],
        cv_path: values["cv-path"],
        screenshot_path: values.screenshot,
        confirmation_url: values["confirmation-url"],
      },
      "application record",
    );
    const { warnings, ...attempt } = await withStore((store) =>
      store.record(
        attemptNumber,
        data,
        claimOwner(values),
        data.status === "BLOCKED"
          ? loadPreferences(workspace).workers.rate_limit_hold_minutes
          : undefined,
      ),
    );
    return { attempt, ...(warnings ? { warnings } : {}) };
  },
};
