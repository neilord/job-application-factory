import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { sponsorshipWarning } from "../src/cli/health.js";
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

  it.each([
    [
      "You must already have the right to work in the Netherlands.",
      "authorization",
    ],
    ["You must hold a valid work permit for the Netherlands.", "authorization"],
    [
      "Applicants must already be authorized to work in the EU.",
      "authorization",
    ],
    ["Candidates must have a valid work permit.", "authorization"],
    ["You must be eligible to work in the Netherlands.", "authorization"],
    [
      "Applicants must have valid work authorization in the Netherlands.",
      "authorization",
    ],
    ["This role is not eligible for visa sponsorship.", "sponsorship"],
    ["We are not able to sponsor work permits for this role.", "sponsorship"],
    ["We are not able to offer visa sponsorship.", "sponsorship"],
  ])("parks %s in queue mode", (clause, gate) => {
    for (const posting of [amsterdam, berlin])
      expect(screenJob(posting, clause, configFor("queue"))).toEqual([
        { gate, result: "fail", evidence: clause },
      ]);
  });

  it.each([
    "We offer visa sponsorship.",
    "Visa sponsorship is available for this role.",
    "We help new hires obtain a work permit.",
    "You must hold a valid driving licence.",
    "Candidates who are eligible to work in the EU are encouraged to apply.",
  ])("keeps %s eligible in queue mode", (clause) => {
    expect(failures(screenJob(amsterdam, clause, configFor("queue")))).toEqual(
      [],
    );
  });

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

describe("sponsorship warning", () => {
  const needsSponsorship = { authorized: false, requires_sponsorship: true };
  const authorized = { authorized: true, requires_sponsorship: false };
  const warn = (
    geographies: string[],
    work_authorization: ProfileConfig["work_authorization"],
    mode: "queue" | "park" = "park",
  ) =>
    sponsorshipWarning(
      { ...profiles, work_authorization },
      {
        ...preferences,
        geographies,
        screening: { ...preferences.screening, unknown_sponsorship: mode },
      },
    );

  it.each([
    [["BE", "NL"]],
    [["Europe"]],
    [["Brussels, Belgium"]],
    [["Amsterdam"]],
    [[]],
  ])("warns for %j when the candidate is authorized nowhere", (places) => {
    expect(warn(places, { BE: needsSponsorship })).toContain(
      "screening.unknown_sponsorship is park",
    );
    expect(warn(places, { BE: needsSponsorship }, "queue")).toBeUndefined();
  });

  it("warns for a city geography outside the authorized countries", () => {
    const map = { FR: authorized, BE: needsSponsorship };
    expect(warn(["Brussels, Belgium"], map)).toContain(
      "none of the geographies",
    );
    expect(warn(["Paris, France"], map)).toBeUndefined();
    expect(warn([], map)).toBeUndefined();
  });

  it("stays silent for an empty authorization map", () => {
    expect(warn(["BE"], {})).toBeUndefined();
  });
});
