import { loadConfig } from "../../config/index.js";
import { screenPostings } from "../../prescreen/run.js";
import { normalizeCompany } from "../../store/identity.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Prescreen postings against profile and preference gates.",
  usage: "jaf screen [--no-agent] [--json]",
  run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, { "no-agent": { type: "boolean" } });
    const config = loadConfig(workspace);
    config.preferences.exclusions.companies =
      config.preferences.exclusions.companies.map(normalizeCompany);
    return withStore((store) =>
      screenPostings(store, config, values["no-agent"] ?? false),
    );
  },
};
