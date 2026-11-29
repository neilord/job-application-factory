import {
  loadPreferences,
  loadYamlConfig,
  profileSchema,
  type WorkspacePaths,
} from "../../config/index.js";
import { rankJob } from "../../rank/index.js";
import { normalizeCompany } from "../../store/identity.js";
import { type CommandDefinition, parseOptions } from "../command.js";

// Ranking needs only preferences. A valid profile adds where the candidate
// lives, so a remote role scoped elsewhere loses its geography signal.
// Without one, ranking reads geography as before.
function candidate(workspace: WorkspacePaths) {
  try {
    const { location, availability } = loadYamlConfig(
      workspace.profile,
      profileSchema,
    );
    return {
      country: location.country,
      willing_to_relocate: availability.willing_to_relocate,
    };
  } catch {
    return undefined;
  }
}

export const command: CommandDefinition = {
  summary: "Score screened postings and make them ready to claim.",
  usage: "jaf rank [--json]",
  run(args, { workspace, withStore }) {
    parseOptions(args, {});
    const preferences = loadPreferences(workspace);
    preferences.favorites = preferences.favorites.map(normalizeCompany);
    const residence = candidate(workspace);
    return withStore((store) =>
      store.rankJobs((job, description, now, findings) =>
        rankJob(job, description, preferences, now, residence, findings),
      ),
    );
  },
};
