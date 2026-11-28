import { existsSync } from "node:fs";
import { buildCVs, listCVs, pruneCVs } from "../../cv/index.js";
import { JafError } from "../../errors.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Build or list generated and supplied PDF CVs.",
  usage:
    "jaf cv build [--variant <name>] [--json]\n       jaf cv list [--json]",
  async run(args, { workspace, withStore }) {
    const {
      positionals: [action],
      values,
    } = parseOptions(args, { variant: { type: "string" } }, 1);
    if (action === "build") {
      const builds = await buildCVs(workspace, values.variant);
      // An in-flight application may still upload or record an older render.
      const references = existsSync(workspace.db)
        ? await withStore((store) => store.cvReferences())
        : undefined;
      const removed =
        references && !references.active
          ? await pruneCVs(workspace, builds, references, values.variant)
          : [];
      return { builds, removed };
    }
    if (action === "list" && values.variant === undefined)
      return { variants: await listCVs(workspace) };
    throw new JafError("USAGE", "Expected cv build or cv list.");
  },
};
