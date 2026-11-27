import {
  claimOwner,
  claimOwnerHelp,
  claimOwnerOptions,
} from "../../workers/ownership.js";
import { attemptId, type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Persist a marker immediately before clicking Submit.",
  usage: `jaf mark-click <attempt> ${claimOwnerHelp} [--json]`,
  async run(args, { withStore }) {
    const {
      positionals: [id],
      values,
    } = parseOptions(args, claimOwnerOptions, 1);
    const attempt = await withStore((store) =>
      store.markClick(attemptId(id), undefined, undefined, claimOwner(values)),
    );
    return { attempt };
  },
};
