import type { OutcomeStatus, TimingMode } from "./types.js";

export interface TimingAttempt {
  status: OutcomeStatus | null;
  claimed_at: string;
  released_at: string | null;
}

export interface DurationSummary {
  median_seconds: number | null;
  p90_seconds: number | null;
  mean_seconds: number | null;
  min_seconds: number | null;
  max_seconds: number | null;
}

export interface TimingReport {
  mode: TimingMode;
  since: string | null;
  window: { start: string | null; end: string | null; hours: number | null };
  attempts: number;
  reclaimed: number;
  in_flight: number;
  attempts_per_hour: number | null;
  duration: DurationSummary;
  by_status: Record<string, { count: number } & DurationSummary>;
}

const round = (value: number) => Math.round(value * 10) / 10;

/** Linear interpolation between closest ranks (type 7, as in a spreadsheet's PERCENTILE.INC). */
export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const low = sorted[lower] as number;
  const high = sorted[upper] as number;
  return low + (high - low) * (position - lower);
}

export function summarizeDurations(seconds: number[]): DurationSummary {
  const sorted = [...seconds].sort((a, b) => a - b);
  const maybe = (value: number | null | undefined) =>
    value == null ? null : round(value);
  return {
    median_seconds: maybe(percentile(sorted, 0.5)),
    p90_seconds: maybe(percentile(sorted, 0.9)),
    mean_seconds: maybe(
      sorted.length
        ? sorted.reduce((sum, value) => sum + value, 0) / sorted.length
        : null,
    ),
    min_seconds: maybe(sorted[0]),
    max_seconds: maybe(sorted.at(-1)),
  };
}

/**
 * Durations run from claim to record. Only recorded attempts count toward
 * durations and throughput; reclaimed and in-flight attempts are counted
 * separately. The window starts at `since` or the earliest included claim and
 * ends at the latest recorded release.
 */
export function timingReport(
  rows: TimingAttempt[],
  mode: TimingMode,
  since: string | null,
): TimingReport {
  const recorded = rows.filter(
    (row): row is TimingAttempt & { released_at: string } =>
      row.released_at !== null && row.status !== null,
  );
  const duration = (row: { claimed_at: string; released_at: string }) =>
    Math.max(
      0,
      (Date.parse(row.released_at) - Date.parse(row.claimed_at)) / 1000,
    );
  const groups = new Map<string, number[]>();
  for (const row of recorded) {
    const key = row.status as string;
    groups.set(key, [...(groups.get(key) ?? []), duration(row)]);
  }
  // Stored timestamps are UTC ISO strings, so they sort chronologically.
  const start = since ?? rows.map((row) => row.claimed_at).sort()[0] ?? null;
  const end =
    recorded
      .map((row) => row.released_at)
      .sort()
      .at(-1) ?? null;
  const hours =
    start !== null && end !== null
      ? Math.max(0, (Date.parse(end) - Date.parse(start)) / 3_600_000)
      : null;
  return {
    mode,
    since,
    window: {
      start,
      end,
      hours: hours === null ? null : Math.round(hours * 1000) / 1000,
    },
    attempts: recorded.length,
    reclaimed: rows.filter(
      (row) => row.released_at !== null && row.status === null,
    ).length,
    in_flight: rows.filter((row) => row.released_at === null).length,
    attempts_per_hour: hours ? round(recorded.length / hours) : null,
    duration: summarizeDurations(recorded.map(duration)),
    by_status: Object.fromEntries(
      [...groups]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([status, seconds]) => [
          status,
          { count: seconds.length, ...summarizeDurations(seconds) },
        ]),
    ),
  };
}
