import { z } from "zod";
import { statsGroups } from "../../store/types.js";
import { validate } from "../../validation.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary:
    "Summarize outcomes and group by status, ATS, day, reason, or company.",
  usage: "jaf stats [--by status|ats|day|reason|company] [--json]",
  async run(args, { withStore }) {
    const { values } = parseOptions(args, { by: { type: "string" } });
    const by = validate(
      z.enum(statsGroups).optional(),
      values.by,
      "stats grouping",
    );
    const report = await withStore((store) => store.statsReport(by));
    return { by: by ?? null, ...report };
  },
};
