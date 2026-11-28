import { loadConfig } from "../../config/index.js";
import { screenPostings } from "../../prescreen/run.js";
import { normalizeCompany } from "../../store/identity.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Prescreen postings against profile and preference gates.",
  usage: "jaf screen [--no-agent] [--summary] [--json]",
  async run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, {
      "no-agent": { type: "boolean" },
      summary: { type: "boolean" },
    });
    const config = loadConfig(workspace);
    config.preferences.exclusions.companies =
      config.preferences.exclusions.companies.map(normalizeCompany);
    const result = await withStore((store) =>
      screenPostings(store, config, values["no-agent"] ?? false),
    );
    if (!values.summary) return result;
    // --summary drops the per-job lists; counts, gate_summary, near_misses
    // and warnings stay.
    const { parked: _parked, flagged: _flagged, ...summary } = result;
    return summary;
  },
};
