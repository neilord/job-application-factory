import { loadPreferences } from "../../config/index.js";
import { rankJob } from "../../rank/index.js";
import { normalizeCompany } from "../../store/identity.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Score screened postings and make them ready to claim.",
  usage: "jaf rank [--json]",
  run(args, { workspace, withStore }) {
    parseOptions(args, {});
    const preferences = loadPreferences(workspace);
    preferences.favorites = preferences.favorites.map(normalizeCompany);
    return withStore((store) =>
      store.rankJobs((job, description, now) =>
        rankJob(job, description, preferences, now),
      ),
    );
  },
};
