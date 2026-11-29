import { loadPreferences } from "../../config/index.js";
import { recordSchema, requiresRecordReason } from "../../store/types.js";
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
  usage: `jaf record <attempt> --status <status> --answers <file> --evidence <text> [--reason <text>] [--cv-variant <name>] [--cv-path <file>] [--screenshot <file>] [--confirmation-url <url>] ${claimOwnerHelp} [--json]
--reason is required for MANUAL, NEEDS_USER, and BLOCKED.`,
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
        reason: { type: "string" },
        "cv-variant": { type: "string" },
        "cv-path": { type: "string" },
        screenshot: { type: "string" },
        "confirmation-url": { type: "string" },
      },
      1,
    );
    const attemptNumber = attemptId(id);
    const status = required(values.status, "status");
    const reason = requiresRecordReason(status)
      ? required(values.reason, "reason")
      : values.reason;
    const data = validate(
      recordSchema,
      {
        status,
        answers: readJson(required(values.answers, "answers")),
        evidence: required(values.evidence, "evidence"),
        reason,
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
