import { buildCVs, listCVs } from "../../cv/index.js";
import { JafError } from "../../errors.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Build or list generated and supplied PDF CVs.",
  usage:
    "jaf cv build [--variant <name>] [--json]\n       jaf cv list [--json]",
  async run(args, { workspace }) {
    const {
      positionals: [action],
      values,
    } = parseOptions(args, { variant: { type: "string" } }, 1);
    if (action === "build")
      return { builds: await buildCVs(workspace, values.variant) };
    if (action === "list" && values.variant === undefined)
      return { variants: await listCVs(workspace) };
    throw new JafError("USAGE", "Expected cv build or cv list.");
  },
};
