import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Clear the workspace stop marker.",
  usage: "jaf resume [--json]",
  async run(args, { withStore }) {
    parseOptions(args, {});
    await withStore((store) => store.setStopped(false));
    return { stopped: false };
  },
};
