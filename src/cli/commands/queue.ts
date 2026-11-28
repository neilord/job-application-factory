import { loadPreferences } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Preview eligible jobs in claim order.",
  usage: "jaf queue [--top <count>] [--include-dismissed] [--json]",
  run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, {
      top: { type: "string" },
      "include-dismissed": { type: "boolean" },
    });
    const raw = values.top ?? "20";
    const limit = Number(raw);
    if (!/^[1-9][0-9]*$/u.test(raw) || !Number.isSafeInteger(limit)) {
      throw new JafError("USAGE", "--top must be a positive integer.");
    }
    const { caps } = loadPreferences(workspace);
    return withStore((store) =>
      store.previewQueue(caps, limit, values["include-dismissed"]),
    );
  },
};
