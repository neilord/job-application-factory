import { buildCVs } from "../../cv/index.js";
import { JafError } from "../../errors.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Build PDF CVs from the canonical YAML.",
  usage: "jaf cv build [--variant <name>] [--json]",
  async run(args, { workspace }) {
    const {
      positionals: [action],
      values,
    } = parseOptions(args, { variant: { type: "string" } }, 1);
    if (action !== "build") throw new JafError("USAGE", "Expected cv build.");
    return { builds: await buildCVs(workspace, values.variant) };
  },
};
