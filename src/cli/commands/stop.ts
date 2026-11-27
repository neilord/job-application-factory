import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Stop new claims and unmarked submit clicks.",
  usage: "jaf stop [--json]",
  async run(args, { withStore }) {
    parseOptions(args, {});
    await withStore((store) => store.setStopped(true));
    return { stopped: true };
  },
};
