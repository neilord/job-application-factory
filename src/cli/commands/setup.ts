import { JafError } from "../../errors.js";
import {
  type CommandDefinition,
  humanOutput,
  parseOptions,
} from "../command.js";
import { setupStatus } from "../setup.js";

export const command: CommandDefinition = {
  summary: "Check setup progress and report the next step.",
  usage: "jaf setup status [--json]",
  async run(args, { workspace }) {
    const {
      positionals: [action],
    } = parseOptions(args, {}, 1);
    if (action !== "status")
      throw new JafError("USAGE", "Expected setup status.");
    const result = await setupStatus(workspace);
    const lines = result.steps.flatMap(({ id, status, detail, warnings }) => [
      `${id}: ${status} · ${detail}`,
      ...(warnings ?? []).map((warning) => `  Warning: ${warning}`),
    ]);
    lines.push(
      result.next
        ? `Next: ${result.next.command ?? result.next.detail}`
        : "Setup complete.",
    );
    return { ...result, [humanOutput]: lines.join("\n") };
  },
};
