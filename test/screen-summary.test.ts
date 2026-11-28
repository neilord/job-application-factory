import { describe, expect, it } from "vitest";
import {
  NEAR_MISS_LIMIT,
  ROLE_FAMILY_GATE,
  summarizeParked,
} from "../src/prescreen/summary.js";
import type { ScreenFinding } from "../src/store/types.js";

const fail = (gate: string): ScreenFinding => ({
  gate,
  result: "fail",
  evidence: "fixture",
});
const flag = (gate: string): ScreenFinding => ({
  gate,
  result: "flag",
  evidence: "fixture",
});

describe("screen summary", () => {
  it("counts each failing gate once per posting and ignores flags", () => {
    const { gate_summary, near_misses } = summarizeParked(
      [
        { job_id: 1, findings: [fail(ROLE_FAMILY_GATE), flag("experience")] },
        { job_id: 2, findings: [fail(ROLE_FAMILY_GATE), fail("work_mode")] },
        { job_id: 3, findings: [fail("work_mode")] },
      ],
      new Map([
        [1, "Deployment Strategist - Remote"],
        [2, "Deployment Strategist"],
        [3, "Deployment Strategist"],
      ]),
    );
    expect(gate_summary).toEqual({
      [ROLE_FAMILY_GATE]: { parked: 2, alone: 1 },
      work_mode: { parked: 2, alone: 1 },
    });
    expect(near_misses).toEqual([
      { title: "Deployment Strategist", count: 1, sample_job_id: 1 },
    ]);
  });

  it("sorts near misses by count, then title, and keeps the top entries", () => {
    const parked = [];
    const titles = new Map<number, string>();
    let id = 0;
    for (let group = 0; group < NEAR_MISS_LIMIT + 5; group++)
      for (let copy = 0; copy <= (group === 7 ? 3 : 0); copy++) {
        id++;
        parked.push({ job_id: id, findings: [fail(ROLE_FAMILY_GATE)] });
        titles.set(
          id,
          `Title ${String(group).padStart(2, "0")} (Level ${copy})`,
        );
      }
    const { near_misses } = summarizeParked(parked, titles);
    expect(near_misses).toHaveLength(NEAR_MISS_LIMIT);
    expect(near_misses[0]).toEqual({
      title: "Title 07",
      count: 4,
      sample_job_id: 8,
    });
    expect(near_misses[1]?.title).toBe("Title 00");
  });
});
