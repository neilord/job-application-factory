import { z } from "zod";
import { statsGroups } from "../../store/types.js";
import { validate } from "../../validation.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Count attempts overall or by ATS, day, or skip reason.",
  usage: "jaf stats [--by ats|day|reason] [--json]",
  async run(args, { withStore }) {
    const { values } = parseOptions(args, { by: { type: "string" } });
    const by = validate(
      z.enum(statsGroups).optional(),
      values.by,
      "stats grouping",
    );
    const rows = await withStore((store) => store.stats(by));
    return { by: by ?? null, rows };
  },
};
