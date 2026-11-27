import { JafError } from "../../errors.js";
import { addJobSchema } from "../../store/types.js";
import { validate } from "../../validation.js";
import {
  type CommandDefinition,
  parseOptions,
  readJson,
  required,
} from "../command.js";

export const command: CommandDefinition = {
  summary:
    "Developer command for hand-seeding jobs before discovery is available.",
  usage: "jaf jobs add --json <file>",
  jsonFileArgument: true,
  async run([subcommand, ...args], { withStore }) {
    if (subcommand !== "add")
      throw new JafError("USAGE", "Expected jobs add --json <file>.");
    const { values } = parseOptions(args, { json: { type: "string" } });
    const job = validate(
      addJobSchema,
      readJson(required(values.json, "json")),
      "job",
    );
    return withStore((store) => store.addJob(job));
  },
};
