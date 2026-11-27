import { readFileSync } from "node:fs";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Report the jaf version and runtime environment.",
  usage: "jaf version | jaf --version [--json]",
  run(args) {
    parseOptions(args, {});
    const { version } = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    );
    return { version, node: process.version, platform: process.platform };
  },
};
