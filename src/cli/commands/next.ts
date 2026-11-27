import { assertRealProfile, loadConfig } from "../../config/index.js";
import { JafError } from "../../errors.js";
import { roleFamily } from "../../rank/index.js";
import {
  defaultVerificationRetries,
  type WorkerSettings,
} from "../../workers/settings.js";
import { type CommandDefinition, parseOptions, required } from "../command.js";

export const command: CommandDefinition = {
  summary: "Claim the highest-scoring eligible job.",
  usage:
    "jaf next --claim [--worker <name>] (or JAF_WORKER) [--json] (returns claim_token for later commands)",
  async run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, {
      claim: { type: "boolean" },
      worker: { type: "string" },
    });
    if (!values.claim) throw new JafError("USAGE", "--claim is required.");
    const worker = required(values.worker ?? process.env.JAF_WORKER, "worker");
    const {
      profile,
      preferences: { caps, role_families: families, workers },
    } = loadConfig(workspace);
    assertRealProfile(workspace, profile);
    const settings: WorkerSettings = workers;
    const claim = await withStore((store) => {
      store.requeueAwaitingCode(
        settings.awaiting_code_retry_minutes,
        settings.awaiting_code_max_retries ?? defaultVerificationRetries,
      );
      return store.claimNext({
        worker,
        caps,
        worker_session: process.env.JAF_WORKER_SESSION,
      });
    });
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
