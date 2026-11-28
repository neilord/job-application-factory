import { loadConfig } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { screenPostings } from "../../prescreen/run.js";
import { NEAR_MISS_LIMIT, NEAR_MISS_MAX } from "../../prescreen/summary.js";
import { normalizeCompany } from "../../store/identity.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Prescreen postings against profile and preference gates.",
  usage: "jaf screen [--no-agent] [--summary] [--near-misses <n>] [--json]",
  async run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, {
      "no-agent": { type: "boolean" },
      summary: { type: "boolean" },
      "near-misses": { type: "string" },
    });
    const raw = values["near-misses"] ?? String(NEAR_MISS_LIMIT);
    const nearMisses = Number(raw);
    if (!/^[1-9][0-9]*$/u.test(raw) || nearMisses > NEAR_MISS_MAX) {
      throw new JafError(
        "USAGE",
        `--near-misses must be an integer from 1 to ${NEAR_MISS_MAX}.`,
      );
    }
    const config = loadConfig(workspace);
    config.preferences.exclusions.companies =
      config.preferences.exclusions.companies.map(normalizeCompany);
    const result = await withStore((store) =>
      screenPostings(store, config, values["no-agent"] ?? false, nearMisses),
    );
    if (!values.summary) return result;
    // --summary drops the per-job lists; counts, gate_summary, near_misses
    // and warnings stay.
    const { parked: _parked, flagged: _flagged, ...summary } = result;
    return summary;
  },
};
