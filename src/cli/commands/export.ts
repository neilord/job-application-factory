import { JafError } from "../../errors.js";
import { exportApplications } from "../../export/index.js";
import { type CommandDefinition, parseOptions, required } from "../command.js";

export const command: CommandDefinition = {
  summary: "Write interview-prep packs for an attempt, job, or company.",
  usage:
    "jaf export <attempt-id|job-id|company> [--out <dir>] [--json]\n  Prefix IDs with attempt: or job: to choose explicitly.",
  run(args, { workspace, withStore }) {
    const { positionals, values } = parseOptions(
      args,
      { out: { type: "string" } },
      1,
    );
    const input = positionals[0]?.trim();
    if (!input)
      throw new JafError(
        "USAGE",
        "Expected an attempt ID, job ID, or company.",
      );
    const out =
      values.out === undefined ? undefined : required(values.out, "out");
    return withStore((store) =>
      exportApplications(store, workspace, input, out),
    );
  },
};
