import { skipSchema } from "../../store/types.js";
import { validate } from "../../validation.js";
import {
  attemptId,
  type CommandDefinition,
  parseOptions,
  required,
} from "../command.js";

export const command: CommandDefinition = {
  summary: "Close a claimed job with a skip reason and note.",
  usage: "jaf skip <attempt> --reason <code> --note <text> [--json]",
  async run(args, { withStore }) {
    const {
      positionals: [id],
      values,
    } = parseOptions(
      args,
      {
        reason: { type: "string" },
        note: { type: "string" },
      },
      1,
    );
    const attemptNumber = attemptId(id);
    const data = validate(
      skipSchema,
      {
        reason: required(values.reason, "reason"),
        note: required(values.note, "note"),
      },
      "skip reason or note",
    );
    const attempt = await withStore((store) => store.skip(attemptNumber, data));
    return { attempt };
  },
};
