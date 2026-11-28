import { assertRealProfile, loadConfig } from "../../config/index.js";
import { listedLanguageCode } from "../../config/language.js";
import { assertRealCV } from "../../cv/index.js";
import { JafError } from "../../errors.js";
import { confidentLanguage } from "../../prescreen/language.js";
import { roleFamily, titleQualifiers } from "../../rank/index.js";
import {
  type CommandDefinition,
  parseOptions,
  positiveId,
  required,
} from "../command.js";

export const command: CommandDefinition = {
  summary:
    "Claim the highest-scoring eligible job, or a chosen job with --job.",
  usage:
    "jaf next --claim [--job <job_id>] [--worker <name>] (or JAF_WORKER) [--json] (returns claim_token for later commands; claiming again returns your open, unmarked attempt)",
  async run(args, { workspace, withStore }) {
    const { values } = parseOptions(args, {
      claim: { type: "boolean" },
      worker: { type: "string" },
      job: { type: "string" },
    });
    if (!values.claim) throw new JafError("USAGE", "--claim is required.");
    const job_id =
      values.job === undefined ? undefined : positiveId(values.job, "job");
    const worker = required(values.worker ?? process.env.JAF_WORKER, "worker");
    const { profile, preferences } = loadConfig(workspace);
    const {
      caps,
      role_families: families,
      workers,
      writing,
      cv_language_variants,
    } = preferences;
    const qualifiers = titleQualifiers(preferences);
    assertRealProfile(workspace, profile);
    assertRealCV(workspace, profile);
    const claim = await withStore((store) => {
      store.requeueAwaitingCode(
        workers.awaiting_code_retry_minutes,
        workers.awaiting_code_max_retries,
      );
      return store.claimNext({
        worker,
        caps,
        worker_session: process.env.JAF_WORKER_SESSION,
        job_id,
      });
    });
    // attempt_id and claim_token lead the object so a truncated read (for
    // example through `head`) still recovers them.
    if (!claim)
      return {
        attempt_id: null,
        claim_token: null,
        job: null,
        snapshot: null,
        language: null,
        answer_language: null,
        suggested_cv_variant: null,
      };
    const detected = claim.snapshot?.language ?? null;
    const language =
      (claim.snapshot?.language_confidence ?? 0) >= confidentLanguage
        ? detected
        : null;
    const { attempt_id, claim_token, rehearsal, resumed, job, snapshot } =
      claim;
    return {
      attempt_id,
      claim_token,
      rehearsal,
      resumed,
      job,
      language,
      ...(detected && !language && { language_guess: detected }),
      answer_language:
        (writing.answer_language === "posting" ? language : null) ??
        profile.primary_language ??
        listedLanguageCode(profile.languages[0]?.language),
      suggested_cv_variant:
        (language ? cv_language_variants[language] : undefined) ??
        roleFamily(claim.job.title, families, qualifiers)?.cv_variant ??
        null,
      // The description is the bulk of the output, so it comes last.
      snapshot,
    };
  },
};
