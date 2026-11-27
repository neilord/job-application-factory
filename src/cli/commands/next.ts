import { assertRealProfile, loadConfig } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { roleFamily } from "../../rank/index.js";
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
    const {
      profile,
      preferences: { caps, role_families: families },
    } = loadConfig(workspace);
    assertRealProfile(workspace, profile);
    const claim = await withStore((store) => store.claimNext({ worker, caps }));
    if (!claim)
      return {
        job: null,
        snapshot: null,
        attempt_id: null,
        claim_token: null,
        suggested_cv_variant: null,
      };
    const family = roleFamily(claim.job.title, families);
    return { ...claim, suggested_cv_variant: family?.cv_variant ?? null };
  },
};
