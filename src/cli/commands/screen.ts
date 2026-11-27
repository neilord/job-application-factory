import { loadConfig } from "../../config/index.js";
import { screenJob } from "../../prescreen/index.js";
import { normalizeCompany } from "../../store/identity.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Prescreen postings against profile and preference gates.",
  usage: "jaf screen [--json]",
  run(args, { workspace, withStore }) {
    parseOptions(args, {});
    const config = loadConfig(workspace);
    config.preferences.exclusions.companies =
      config.preferences.exclusions.companies.map(normalizeCompany);
    return withStore((store) =>
      store.screenJobs((job, description) =>
        screenJob(job, description, config),
      ),
    );
  },
};
