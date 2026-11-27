import { loadConfig } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { normalizeIdentity } from "../../store/types.js";
import { type CommandDefinition, parseOptions, required } from "../command.js";

export const command: CommandDefinition = {
  summary: "Claim the highest-scoring eligible job.",
  usage: "jaf next --claim --worker <name> [--json]",
  async run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, {
      claim: { type: "boolean" },
      worker: { type: "string" },
    });
    if (!values.claim) throw new JafError("USAGE", "--claim is required.");
    const worker = required(values.worker, "worker");
    const { caps, role_families: families } = loadConfig(workspace).preferences;
    const claim = await withStore((store) => store.claimNext({ worker, caps }));
    if (!claim)
      return {
        job: null,
        snapshot: null,
        attempt_id: null,
        claim_token: null,
        suggested_cv_variant: null,
      };
    const family = families.find(({ titles, synonyms }) =>
      [...titles, ...synonyms].some(
        (title) => normalizeIdentity(title) === claim.job.title_norm,
      ),
    );
    return { ...claim, suggested_cv_variant: family?.cv_variant ?? null };
  },
};
