import { z } from "zod";
import { loadPreferences } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { statsGroups } from "../../store/types.js";
import { validate } from "../../validation.js";
import {
  defaultVerificationRetries,
  type WorkerSettings,
} from "../../workers/settings.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary:
    "Summarize outcomes and group by status, ATS, day, reason, or company.",
  usage: "jaf stats [--by status|ats|day|reason|company] [--json]",
  async run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, { by: { type: "string" } });
    const by = validate(
      z.enum(statsGroups).optional(),
      values.by,
      "stats grouping",
    );
    const report = await withStore((store) => {
      try {
        const settings: WorkerSettings = loadPreferences(workspace).workers;
        store.requeueAwaitingCode(
          settings.awaiting_code_retry_minutes,
          settings.awaiting_code_max_retries ?? defaultVerificationRetries,
        );
      } catch (error) {
        if (!(error instanceof JafError && error.code === "INVALID_CONFIG"))
          throw error;
      }
      return store.statsReport(by);
    });
    return { by: by ?? null, ...report };
  },
};
