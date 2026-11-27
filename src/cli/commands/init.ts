import { prepareWorkspace } from "../../config/workspace.js";
import { type CommandDefinition, parseOptions } from "../command.js";
import { checkTools } from "../health.js";

export const command: CommandDefinition = {
  summary: "Create the workspace, example configuration, and database.",
  usage: "jaf init [--json]",
  async run(args, { workspace, withStore }) {
    parseOptions(args, {});
    const copied = prepareWorkspace(workspace);
    await withStore(() => undefined, { create: true });
    return {
      workspace: workspace.root,
      database: workspace.db,
      copied,
      checks: checkTools(),
    };
  },
};
