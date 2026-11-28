import { existsSync } from "node:fs";
import { buildCVs, listCVs, pruneCVs } from "../../cv/index.js";
import { JafError } from "../../errors.js";
import {
  asJafError,
  type CommandDefinition,
  parseOptions,
} from "../command.js";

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
      if (!existsSync(workspace.db)) return { builds, removed: [] };
      try {
        const references = await withStore((store) => store.cvReferences());
        // An in-flight application may still upload or record an older render.
        const removed = references.active
          ? []
          : await pruneCVs(workspace, builds, references, values.variant);
        return { builds, removed };
      } catch (error) {
        return {
          builds,
          removed: [],
          warnings: [
            `Superseded CV renders were kept: ${asJafError(error).message}`,
          ],
        };
      }
    }
    if (action === "list" && values.variant === undefined)
      return { variants: await listCVs(workspace) };
    throw new JafError("USAGE", "Expected cv build or cv list.");
  },
};
