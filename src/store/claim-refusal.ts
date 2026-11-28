/**
 * Why a specific job cannot be claimed with `jaf next --claim --job <id>`.
 * Reasons are checked in this order; the first failing check wins.
 */
export const claimRefusalReasons = [
  "closed",
  "not_ready",
  "dismissed",
  "board_disabled",
  "duplicate",
  "ats_hold",
  "company_cap",
  "daily_cap",
  "not_eligible",
] as const;

export type ClaimRefusalReason = (typeof claimRefusalReasons)[number];

export interface ClaimFacts {
  job_id: number;
  status: string;
  closed: boolean;
  dismissed: boolean;
  board_disabled: boolean;
  duplicate: boolean;
  hold_until: string | null;
  company_used: number;
  per_company: number;
  daily_used: number;
  daily: number | null;
}

export interface ClaimRefusal {
  reason: ClaimRefusalReason;
  message: string;
  details: {
    job_id: number;
    reason: ClaimRefusalReason;
    status?: string;
    until?: string;
    used?: number;
    cap?: number;
  };
}

/**
 * Returns the first failing claim check, or null when every specific check
 * passes. Callers decide eligibility with the shared queue filter; this only
 * explains a refusal.
 */
export function claimRefusal(facts: ClaimFacts): ClaimRefusal | null {
  const { job_id } = facts;
  const refuse = (
    reason: ClaimRefusalReason,
    message: string,
    extra: Omit<ClaimRefusal["details"], "job_id" | "reason"> = {},
  ): ClaimRefusal => ({
    reason,
    message: `Job ${job_id} cannot be claimed: ${message}`,
    details: { job_id, reason, ...extra },
  });

  if (facts.closed)
    return refuse("closed", "the posting is closed.", {
      status: facts.status,
    });
  if (facts.status !== "ready")
    return refuse("not_ready", notReadyMessage(facts.status), {
      status: facts.status,
    });
  if (facts.dismissed)
    return refuse(
      "dismissed",
      "it is dismissed. Restore it with jaf jobs restore first.",
    );
  if (facts.board_disabled)
    return refuse(
      "board_disabled",
      "its board is disabled. Enable it with jaf boards enable first.",
    );
  if (facts.duplicate)
    return refuse(
      "duplicate",
      "the same company and title are already claimed, submitted, or click-marked.",
    );
  if (facts.hold_until !== null)
    return refuse(
      "ats_hold",
      `its ATS is on a rate-limit hold until ${facts.hold_until}.`,
      { until: facts.hold_until },
    );
  if (facts.company_used >= facts.per_company)
    return refuse(
      "company_cap",
      `the company cap (${facts.per_company}) is reached.`,
      { used: facts.company_used, cap: facts.per_company },
    );
  if (facts.daily !== null && facts.daily_used >= facts.daily)
    return refuse("daily_cap", `the daily cap (${facts.daily}) is reached.`, {
      used: facts.daily_used,
      cap: facts.daily,
    });
  return null;
}

function notReadyMessage(status: string): string {
  switch (status) {
    case "claimed":
      return "it is already claimed by an active attempt.";
    case "done":
      return "an attempt for it has already finished.";
    case "screened":
      return "it is screened but not ranked. Run jaf rank to queue it.";
    case "parked":
      return "screening parked it. See jaf screen --json for the evidence.";
    case "new":
      return "it is not screened yet. Run jaf screen and jaf rank to queue it.";
    default:
      return `its status is ${status}, not ready.`;
  }
}

/** Fallback when the queue filter excludes a job that no specific check explains. */
export function notEligible(job_id: number): ClaimRefusal {
  return {
    reason: "not_eligible",
    message: `Job ${job_id} cannot be claimed: it is not eligible for the queue.`,
    details: { job_id, reason: "not_eligible" },
  };
}
