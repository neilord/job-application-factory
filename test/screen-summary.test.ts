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
      {
        title: "Deployment Strategist",
        count: 1,
        sample_job_id: 1,
        relevance: [],
      },
    ]);
  });

  it("reports agent fit review fails under skills and role", () => {
    const { gate_summary, near_misses } = summarizeParked(
      [
        { job_id: 1, findings: [fail("skills"), flag("role")] },
        { job_id: 2, findings: [fail("role"), fail("skills")] },
        { job_id: 3, findings: [fail("role")] },
        { job_id: 4, findings: [fail("skills")] },
        { job_id: 5, findings: [fail("skills")] },
      ],
      new Map(),
    );
    expect(gate_summary).toEqual({
      skills: { parked: 4, alone: 3 },
      role: { parked: 2, alone: 1 },
    });
    expect(Object.keys(gate_summary)).toEqual(["skills", "role"]);
    expect(near_misses).toEqual([]);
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
      relevance: [],
    });
    expect(near_misses[1]?.title).toBe("Title 00");
  });

  it("ranks near misses by shared role family words before count", () => {
    const families = [
      {
        name: "solutions",
        titles: ["Solutions Engineer", "Implementation Consultant"],
        synonyms: ["Senior AI Solutions Architect"],
        cv_variant: "default",
      },
    ];
    const parked: { job_id: number; findings: ScreenFinding[] }[] = [];
    const titles = new Map<number, string>();
    const add = (title: string, copies: number) => {
      for (let copy = 0; copy < copies; copy++) {
        const job_id = parked.length + 1;
        parked.push({ job_id, findings: [fail(ROLE_FAMILY_GATE)] });
        titles.set(job_id, title);
      }
    };
    // High-volume unrelated titles, as a real board mix produces them.
    add("Barkeeper (m/w/d)", 40);
    add("Medewerker Klantenservice", 30);
    add("Verkäufer im Einzelhandel", 25);
    add("Senior Barista", 20);
    add("Lead Data Annotator", 12);
    add("Store Managers", 10);
    // Shares only the generic "ai" with the family synonym.
    add("AI Trainers Network", 35);
    // Relevant titles with few postings.
    add("AI Engineer - Remote", 2);
    add("Implementation Specialists", 1);
    add("Solution Engineering Manager", 1);
    add("Senior AI Solutions Consultant, EMEA", 1);

    const { near_misses } = summarizeParked(parked, titles, {
      families,
      limit: 6,
    });
    expect(near_misses).toEqual([
      {
        title: "Senior AI Solutions Consultant",
        count: 1,
        sample_job_id: 177,
        relevance: ["ai", "consultant", "solution"],
      },
      {
        title: "AI Engineer",
        count: 2,
        sample_job_id: 173,
        relevance: ["ai", "engineer"],
      },
      // A single generic shared word ranks with other one-word matches,
      // where count decides.
      {
        title: "AI Trainers Network",
        count: 35,
        sample_job_id: 138,
        relevance: ["ai"],
      },
      {
        title: "Implementation Specialists",
        count: 1,
        sample_job_id: 175,
        relevance: ["implementation"],
      },
      {
        title: "Solution Engineering Manager",
        count: 1,
        sample_job_id: 176,
        relevance: ["solution"],
      },
      {
        title: "Barkeeper",
        count: 40,
        sample_job_id: 1,
        relevance: [],
      },
    ]);
    // Seniority and function words alone never make a title relevant.
    const all = summarizeParked(parked, titles, { families, limit: 50 });
    expect(
      all.near_misses.find(({ title }) => title === "Senior Barista"),
    ).toMatchObject({ relevance: [] });
    expect(
      all.near_misses.find(({ title }) => title === "Lead Data Annotator"),
    ).toMatchObject({ relevance: [] });
    expect(
      all.near_misses.find(({ title }) => title === "Store Managers"),
    ).toMatchObject({ relevance: [] });
  });

  it("keeps hyphenated compounds as one relevance word", () => {
    const families = [
      {
        name: "frontend",
        titles: ["Front-end Developer"],
        synonyms: [],
        cv_variant: "default",
      },
    ];
    const titles = new Map([
      [1, "Back-end Engineer"],
      [2, "Back-end Engineer"],
      [3, "E-commerce Manager"],
      [4, "Frontend Engineer"],
    ]);
    const parked = [...titles.keys()].map((job_id) => ({
      job_id,
      findings: [fail(ROLE_FAMILY_GATE)],
    }));
    const { near_misses } = summarizeParked(parked, titles, { families });
    expect(
      near_misses.map(({ title, relevance }) => ({ title, relevance })),
    ).toEqual([
      { title: "Frontend Engineer", relevance: ["frontend"] },
      { title: "Back-end Engineer", relevance: [] },
      { title: "E-commerce Manager", relevance: [] },
    ]);
  });

  it("orders by count alone when no family is given", () => {
    const { near_misses } = summarizeParked(
      [
        { job_id: 1, findings: [fail(ROLE_FAMILY_GATE)] },
        { job_id: 2, findings: [fail(ROLE_FAMILY_GATE)] },
        { job_id: 3, findings: [fail(ROLE_FAMILY_GATE)] },
      ],
      new Map([
        [1, "AI Engineer"],
        [2, "Barkeeper"],
        [3, "Barkeeper"],
      ]),
    );
    expect(near_misses.map(({ title }) => title)).toEqual([
      "Barkeeper",
      "AI Engineer",
    ]);
  });
});
