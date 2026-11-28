import type { Config } from "../config/index.js";
import type { Store } from "../store/index.js";
import type { Job, ScreenDecision, ScreenFinding } from "../store/types.js";
import {
  AgentOutputError,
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
  {
    headline,
    warning,
  }: { headline?: string | undefined; warning?: string | undefined } = {},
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

  const warnings: string[] = warning ? [warning] : [];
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

  // Batches run in job-id order. When the agent cannot run at all, every
  // remaining posting stays pending. When it runs but its output for a batch
  // is unusable, which a single posting can cause, the batch's postings are
  // retried one at a time so that posting cannot hold back the rest of the
  // queue. Two single-posting failures in a row mean the problem is not one
  // posting, and the run stops there.
  const queue: (typeof scheduled)[] = [];
  for (let i = 0; i < scheduled.length; i += screening.agent_batch_size)
    queue.push(scheduled.slice(i, i + screening.agent_batch_size));
  const failure = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message);
    return message.split("\n", 1)[0] ?? message;
  };
  let outputFailures = 0;
  for (let unit = queue.shift(); unit; unit = queue.shift()) {
    let screened: Awaited<ReturnType<typeof screenBatch>>;
    try {
      screened = await screenBatch(
        unit.map(({ input }) => input),
        facts,
        workers,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = failure(message);
      if (error instanceof AgentOutputError) {
        if (unit.length > 1) {
          queue.unshift(...unit.map((candidate) => [candidate]));
          continue;
        }
        if (++outputFailures < 2) {
          agent_failed += unit.length;
          for (const candidate of unit)
            finish(candidate, pending(candidate.rules, reason));
          continue;
        }
      }
      agent_failed += unit.length;
      for (const candidate of [unit, ...queue].flat())
        finish(candidate, pending(candidate.rules, reason));
      break;
    }
    outputFailures = 0;
    for (const candidate of unit) {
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
