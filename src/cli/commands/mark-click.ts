import { attemptId, type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Persist a marker immediately before clicking Submit.",
  usage: "jaf mark-click <attempt> [--json]",
  async run(args, { withStore }) {
    const {
      positionals: [id],
    } = parseOptions(args, {}, 1);
    const attempt = await withStore((store) => store.markClick(attemptId(id)));
    return { attempt };
  },
};
