import { loadConfig } from "../../config/index.js";
import { screenJob } from "../../prescreen/index.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Prescreen postings against profile and preference gates.",
  usage: "jaf screen [--json]",
  run(args, { workspace, withStore }) {
    parseOptions(args, {});
    const config = loadConfig(workspace);
    return withStore((store) =>
      store.screenJobs((job, description) =>
        screenJob(job, description, config),
      ),
    );
  },
};
