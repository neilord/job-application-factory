import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type ProfileConfig,
  preferencesSchema,
  profileSchema,
} from "../src/config/index.js";
import { screenJob } from "../src/prescreen/index.js";
import type { Job } from "../src/store/types.js";

const template = (name: string) =>
  parse(
    readFileSync(
      new URL(`../templates/${name}.example.yaml`, import.meta.url),
      "utf8",
    ),
  );
const profiles = profileSchema.parse(template("profile"));
const preferences = preferencesSchema.parse(template("preferences"));
const job: Job = {
  id: 1,
  board_id: 1,
  ats: "greenhouse",
  ats_job_id: "catalog",
  company_norm: "example company",
  title: "Software Engineer",
  title_norm: "software engineer",
  fingerprint: '["example company","software engineer"]',
  url: "https://example.com/catalog",
  apply_url: null,
  location: "New York, United States",
  work_mode: "hybrid",
  posted_at: null,
  first_seen_at: "2026-01-02T00:00:00.000Z",
  closed_at: null,
  score: 0,
  score_breakdown: {},
  status: "new",
};

describe("unknown sponsorship", () => {
  const needsSponsorship = { authorized: false, requires_sponsorship: true };
  // Lives in BE on a permit that does not count as work authorization and
  // will relocate within the configured geographies.
  const profile = {
    ...profiles,
    location: { city: "Example City", country: "BE" },
    availability: { ...profiles.availability, willing_to_relocate: true },
    work_authorization: { BE: needsSponsorship, NL: needsSponsorship },
  };
  const relocating = {
    ...preferences,
    geographies: ["BE", "NL", "DE"],
    geography_mode: "require" as const,
    work_modes: [],
  };
  const configFor = (
    mode: "queue" | "park",
    candidate: ProfileConfig = profile,
  ) => ({
    profile: candidate,
    preferences: {
      ...relocating,
      screening: { ...relocating.screening, unknown_sponsorship: mode },
    },
  });
  const amsterdam = { ...job, location: "Amsterdam, Netherlands" };
  const berlin = { ...job, location: "Berlin, Germany" };
  const failures = (findings: { result: string }[]) =>
    findings.filter(({ result }) => result === "fail");

  it("defaults to queue", () => {
    expect(
      preferencesSchema.parse({ ...preferences, screening: {} }).screening
        .unknown_sponsorship,
    ).toBe("queue");
    expect(
      preferencesSchema.safeParse({
        ...preferences,
        screening: { unknown_sponsorship: "agent" },
      }).success,
    ).toBe(false);
  });

  it("passes a listed relocation country with no sponsorship text in queue mode", () => {
    expect(
      screenJob(amsterdam, "Maintain the catalog.", configFor("queue")),
    ).toEqual([
      {
        gate: "screening/unknown_sponsorship",
        result: "flag",
        evidence: expect.stringContaining("NL"),
      },
    ]);
  });

  it("parks the same posting in park mode", () => {
    expect(
      screenJob(amsterdam, "Maintain the catalog.", configFor("park")),
    ).toMatchObject([{ gate: "authorization", result: "fail" }]);
  });

  it("treats an unlisted country in a populated map as needing sponsorship", () => {
    expect(
      failures(screenJob(berlin, "Maintain the catalog.", configFor("queue"))),
    ).toEqual([]);
    expect(
      screenJob(berlin, "Maintain the catalog.", configFor("park")),
    ).toMatchObject([{ gate: "authorization", result: "fail" }]);
  });

  it.each(["queue", "park"] as const)(
    "parks a posting that rules out sponsorship (%s)",
    (mode) => {
      const clause = "Unfortunately we are unable to offer visa sponsorship.";
      for (const posting of [amsterdam, berlin])
        expect(screenJob(posting, clause, configFor(mode))).toContainEqual({
          gate: "sponsorship",
          result: "fail",
          evidence: clause,
        });
    },
  );

  it.each(["queue", "park"] as const)(
    "blocks a right-to-work clause for an unlisted country (%s)",
    (mode) => {
      const clause = "You must have the right to work in the UK.";
      // In park mode the location check already failed the same gate and
      // keeps its evidence.
      expect(screenJob(amsterdam, clause, configFor(mode))).toEqual([
        {
          gate: "authorization",
          result: "fail",
          evidence: mode === "queue" ? clause : expect.any(String),
        },
      ]);
    },
  );

  it("keeps an unclear status for a listed country as a flag", () => {
    const unclear = {
      ...profile,
      work_authorization: {
        NL: { authorized: false, requires_sponsorship: false },
      },
    };
    for (const mode of ["queue", "park"] as const)
      expect(
        screenJob(amsterdam, "Maintain the catalog.", configFor(mode, unclear)),
      ).toMatchObject([{ gate: "authorization", result: "flag" }]);
  });

  it("leaves an authorized candidate unaffected", () => {
    for (const mode of ["queue", "park"] as const)
      expect(
        screenJob(job, "Maintain the catalog.", {
          profile: profiles,
          preferences: {
            ...preferences,
            screening: { ...preferences.screening, unknown_sponsorship: mode },
          },
        }),
      ).toEqual([
        {
          gate: "eligibility",
          result: "pass",
          evidence: "No configured gate blocked this posting.",
        },
      ]);
  });
});
