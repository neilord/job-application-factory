import { normalizeIdentity } from "../store/identity.js";
import type { ScreenFinding } from "../store/types.js";

export const ROLE_FAMILY_GATE = "FIT/no_role_family";
export const NEAR_MISS_LIMIT = 25;

export interface GateCount {
  /** Parked postings with at least one failing finding for this gate. */
  parked: number;
  /** Parked postings for which this is the only failing gate. */
  alone: number;
}

export interface NearMiss {
  title: string;
  count: number;
  sample_job_id: number;
}

interface ParkedRow {
  job_id: number;
  findings: readonly ScreenFinding[];
}

// The title before its first " - ", ",", "(" or "|", which usually starts a
// location, level or team qualifier: "Solution Engineer - Berlin" and
// "Solution Engineer (EMEA)" group as "Solution Engineer".
function baseTitle(title: string): string {
  return title.split(/\s[-–—]\s|[,(|]/u, 1)[0]?.trim() || title.trim();
}

/**
 * Tallies parked postings by failing gate, and groups postings whose only
 * failing gate is FIT/no_role_family by base title. Uses findings already
 * produced by the run; it makes no further calls.
 */
export function summarizeParked(
  parked: readonly ParkedRow[],
  titles: ReadonlyMap<number, string>,
): { gate_summary: Record<string, GateCount>; near_misses: NearMiss[] } {
  const counts = new Map<string, GateCount>();
  const groups = new Map<
    string,
    { count: number; sample: number; spellings: Map<string, number> }
  >();
  for (const { job_id, findings } of parked) {
    const gates = new Set(
      findings
        .filter(({ result }) => result === "fail")
        .map(({ gate }) => gate),
    );
    for (const gate of gates) {
      const count = counts.get(gate) ?? { parked: 0, alone: 0 };
      count.parked++;
      if (gates.size === 1) count.alone++;
      counts.set(gate, count);
    }
    const title = titles.get(job_id);
    if (gates.size !== 1 || !gates.has(ROLE_FAMILY_GATE) || !title) continue;
    const display = baseTitle(title);
    const key = normalizeIdentity(display);
    const group = groups.get(key) ?? {
      count: 0,
      sample: job_id,
      spellings: new Map<string, number>(),
    };
    group.count++;
    group.spellings.set(display, (group.spellings.get(display) ?? 0) + 1);
    groups.set(key, group);
  }
  const byCount = <T>(entries: [string, T][], count: (value: T) => number) =>
    entries.sort(
      ([a, x], [b, y]) => count(y) - count(x) || (a < b ? -1 : a > b ? 1 : 0),
    );
  const gate_summary = Object.fromEntries(
    byCount([...counts], ({ parked }) => parked),
  );
  const near_misses = byCount(
    [...groups.values()].map(
      ({ count, sample, spellings }): [string, NearMiss] => {
        const title = byCount([...spellings], (n) => n)[0]?.[0] ?? "";
        return [title, { title, count, sample_job_id: sample }];
      },
    ),
    ({ count }) => count,
  )
    .slice(0, NEAR_MISS_LIMIT)
    .map(([, nearMiss]) => nearMiss);
  return { gate_summary, near_misses };
}
