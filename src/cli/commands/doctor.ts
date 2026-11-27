import { JafError } from "../../errors.js";
import { type CommandDefinition, parseOptions } from "../command.js";
import { checkWorkspace } from "../health.js";

export const command: CommandDefinition = {
  summary: "Check Node.js, workspace health, agent CLIs, and Chrome.",
  usage: "jaf doctor [--json]",
  async run(args, { workspace }) {
    parseOptions(args, {});
    const checks = await checkWorkspace(workspace);
    if (Object.values(checks).some(({ status }) => status === "error")) {
      throw new JafError(
        "DOCTOR_FAILED",
        "One or more required checks failed.",
        { workspace: workspace.root, checks },
      );
    }
    return { workspace: workspace.root, checks };
  },
};
