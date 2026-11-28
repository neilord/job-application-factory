import { z } from "zod";
import { loadPreferences } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { statsGroups, timingModes } from "../../store/types.js";
import { validate } from "../../validation.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary:
    "Summarize outcomes by status, ATS, day, reason, or company, or report attempt timing.",
  usage:
    "jaf stats [--by status|ats|day|reason|company] [--json]\n       jaf stats --timing [--mode all|rehearsal|live] [--since <iso-time>] [--json]",
  async run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, {
      by: { type: "string" },
      timing: { type: "boolean" },
      mode: { type: "string" },
      since: { type: "string" },
    });
    if (values.timing) {
      if (values.by !== undefined)
        throw new JafError("USAGE", "Use --by or --timing, not both.");
      const mode = validate(
        z.enum(timingModes).default("all"),
        values.mode,
        "timing mode",
      );
      return {
        timing: await withStore((store) =>
          store.timing(mode, values.since ?? null),
        ),
      };
    }
    if (values.mode !== undefined || values.since !== undefined)
      throw new JafError("USAGE", "--mode and --since require --timing.");
    const by = validate(
      z.enum(statsGroups).optional(),
      values.by,
      "stats grouping",
    );
    const report = await withStore((store) => {
      try {
        const settings = loadPreferences(workspace).workers;
        store.requeueAwaitingCode(
          settings.awaiting_code_retry_minutes,
          settings.awaiting_code_max_retries,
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
