import type { Config } from "../config/index.js";
import type { Store } from "../store/index.js";
import type { Job, ScreenDecision, ScreenFinding } from "../store/types.js";
import {
  agentScreenInput,
  candidateFacts,
  type ReviewScope,
  screenBatch,
} from "./agent.js";
import { screenJob } from "./index.js";
import { confidentLanguage, detectLanguage } from "./language.js";
import { NEAR_MISS_LIMIT, summarizeParked } from "./summary.js";

function withFindings(rules: ScreenFinding[], extra: ScreenFinding[]) {
  return extra.length
    ? [...rules.filter(({ gate }) => gate !== "eligibility"), ...extra]
    : rules;
}

function pending(
  rules: ScreenFinding[],
  evidence: string,
  state: NonNullable<ScreenDecision["pending"]> = "deferred",
): ScreenDecision {
  return {
    pending: state,
    findings: withFindings(rules, [
      { gate: "screening/agent_pending", result: "flag", evidence },
    ]),
  };
}

const languageDisplayNames = new Intl.DisplayNames(["en"], {
  type: "language",
});

export async function screenPostings(
  store: Store,
  config: Config,
  noAgent: boolean,
  nearMisses = NEAR_MISS_LIMIT,
  { headline }: { headline?: string | undefined } = {},
) {
  const { screening, workers } = config.preferences;
  const fitReview = screening.fit_review === "agent";
  const facts = candidateFacts(config, { headline });
  const scheduled: {
    job: Job;
    snapshotId: number;
    rules: ScreenFinding[];
    input: ReturnType<typeof agentScreenInput>;
  }[] = [];
  const titles = new Map<number, string>();
  const results = new Map(
    store
      .screenJobs((job, snapshot) => {
        titles.set(job.id, job.title);
        const rules = screenJob(job, snapshot?.description ?? "", config);
        const parked = rules.some(({ result }) => result === "fail");
        // Language detection is the costliest step and matters only for a
        // posting the rules let through, so a parked posting skips it until
        // a later run passes it.
        if (!parked && snapshot?.language_confidence === null) {
          const detected = detectLanguage(snapshot.description);
          Object.assign(snapshot, detected);
          store.savePostingLanguage(
            snapshot.id,
            detected.language,
            detected.language_confidence,
          );
        }
        if (parked || !snapshot) return { findings: rules };
        const foreign =
          snapshot.language !== null &&
          snapshot.language !== "en" &&
          (snapshot.language_confidence ?? 0) >= confidentLanguage;
        let base = rules;
        let scope: ReviewScope;
        if (!foreign) {
          if (!fitReview) return { findings: rules };
          scope = "fit";
        } else {
          const name =
            languageDisplayNames.of(snapshot.language ?? "") ??
            snapshot.language;
          if (screening.non_english === "park")
            return {
              findings: withFindings(rules, [
                {
                  gate: "screening/unsupported_language",
                  result: "fail",
                  evidence: `Posting is in ${name}. Screening is configured to park non-English postings.`,
                },
              ]),
            };
          if (screening.non_english === "queue") {
            base = withFindings(rules, [
              {
                gate: "screening/unscreened_language",
                result: "flag",
                evidence: `Posting is in ${name}; text gates were not evaluated. The worker must check eligibility on the live posting.`,
              },
            ]);
            // Eligibility stays with the worker; the fit review still runs.
            if (!fitReview) return { findings: base };
            scope = "fit";
          } else scope = fitReview ? "eligibility_and_fit" : "eligibility";
        }

        const input = agentScreenInput(facts, job, snapshot, scope);
        const cached = store.cachedAgentScreen(job.id, input.hash);
        if (cached) return { findings: withFindings(base, cached) };
        if (noAgent)
          return pending(base, "Agent screening was skipped by --no-agent.");
        if (
          screening.agent_limit !== null &&
          scheduled.length >= screening.agent_limit
        )
          return pending(
            base,
            "The configured agent screening limit was reached for this run.",
          );

        scheduled.push({ job, snapshotId: snapshot.id, rules: base, input });
        return pending(base, "Awaiting agent screening.", "scheduled");
      })
      .map((row) => [row.job_id, row]),
  );

  const warnings: string[] = [];
  let agent_screened = 0;
  let agent_failed = 0;
  let superseded = 0;
  const finish = (
    { job, snapshotId }: (typeof scheduled)[number],
    decision: ScreenDecision,
    inputHash?: string,
  ) => {
    const previous = results.get(job.id);
    if (!previous) return false;
    const current = store.finishAgentScreen(
      job,
      snapshotId,
      previous.at,
      decision,
      inputHash,
    );
    if (!current) {
      superseded++;
      return false;
    }
    results.set(job.id, current);
    return true;
  };

  for (let i = 0; i < scheduled.length; i += screening.agent_batch_size) {
    const batch = scheduled.slice(i, i + screening.agent_batch_size);
    let screened: Awaited<ReturnType<typeof screenBatch>>;
    try {
      screened = await screenBatch(
        batch.map(({ input }) => input),
        facts,
        workers,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(message);
      agent_failed += batch.length;
      for (const candidate of scheduled.slice(i))
        finish(
          candidate,
          pending(candidate.rules, message.split("\n", 1)[0] ?? message),
        );
      break;
    }
    for (const candidate of batch) {
      const findings = screened.get(candidate.job.id);
      if (
        findings &&
        finish(
          candidate,
          { findings: withFindings(candidate.rules, findings) },
          candidate.input.hash,
        )
      )
        agent_screened++;
    }
  }

  if (superseded)
    warnings.push(
      `${superseded} pending reviews were superseded while the agent ran. Run jaf screen again to review current postings.`,
    );
  const parked = [];
  const flagged = [];
  const unscreened = [];
  let screened = 0;
  for (const { status, job_id, findings } of results.values()) {
    const row = { job_id, findings };
    if (status === "parked") parked.push(row);
    else if (status === "new") unscreened.push(row);
    else {
      screened++;
      if (findings.some(({ result }) => result === "flag")) flagged.push(row);
    }
  }
  return {
    screened,
    parked_count: parked.length,
    flagged_count: flagged.length,
    ...summarizeParked(parked, titles, {
      families: config.preferences.role_families,
      limit: nearMisses,
    }),
    parked,
    flagged,
    unscreened,
    agent_screened,
    agent_remaining: unscreened.length,
    agent_failed,
    warnings,
  };
}
