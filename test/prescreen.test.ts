import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { preferencesSchema, profileSchema } from "../src/config/index.js";
import { fetchBoard } from "../src/discovery/adapters.js";
import { screenJob } from "../src/prescreen/index.js";
import { rankJob } from "../src/rank/index.js";
import { atsSchema } from "../src/registry/schema.js";
import type { Job } from "../src/store/types.js";

const profiles = profileSchema.parse(
  parse(
    readFileSync(
      new URL("../templates/profile.example.yaml", import.meta.url),
      "utf8",
    ),
  ),
);
const preferences = preferencesSchema.parse(
  parse(
    readFileSync(
      new URL("../templates/preferences.example.yaml", import.meta.url),
      "utf8",
    ),
  ),
);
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

describe("prescreen gates", () => {
  it.each([
    ["Requirements:\n* Fluent Japanese and English", "language"],
    ["Fluency in Japanese is required.", "language"],
    ["Applicants must currently reside in Canada.", "residency"],
    ["We require an active Top Secret clearance.", "clearance"],
    [
      "AI-generated responses are not allowed in your application.",
      "ai_policy",
    ],
    [
      "Preferred qualifications:\n- Fluent Japanese\nAI-generated responses are prohibited in applications.",
      "ai_policy",
    ],
    ["Requirements:\n* 6–8 years of software engineering experience.", "years"],
    ["", "description"],
  ])("parks an explicit incompatibility in %s", (description, gate) => {
    expect(
      screenJob(job, description, { profile: profiles, preferences }),
    ).toEqual([{ gate, result: "fail", evidence: expect.any(String) }]);
  });

  it.each([
    "Fluent German or English required.",
    "French market experience is required.",
    "Professional experience with French customers is required.",
    "Preferred qualifications:\n- Fluent Japanese\n- 7 years of experience",
    "Active clearance is not required. Ability to obtain a clearance is required.",
    "You must be able to obtain an active Top Secret clearance.",
    "Use AI tools to improve the library catalog.",
    "3–8 years of experience.",
    "8 years of professional experience or 3 years of relevant experience.",
    "Must live in Canada or be willing to relocate.",
    "Must have the right to work in Canada.",
  ])("passes %s with the example profile", (description) => {
    expect(
      screenJob(job, description, { profile: profiles, preferences }),
    ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
  });

  it("checks sponsorship and authorization against the country in the posting", () => {
    const profile = {
      ...profiles,
      work_authorization: {
        US: { authorized: true, requires_sponsorship: true },
        CA: { authorized: false, requires_sponsorship: false },
      },
    };
    expect(
      screenJob(job, "We cannot provide visa sponsorship.", {
        profile,
        preferences,
      }),
    ).toMatchObject([{ gate: "sponsorship" }]);
    expect(
      screenJob(job, "You must be legally authorized to work in Canada.", {
        profile,
        preferences,
      }),
    ).toMatchObject([{ gate: "authorization" }]);
    expect(
      screenJob(job, "You must be legally authorized to work in the US.", {
        profile,
        preferences,
      }),
    ).toMatchObject([{ result: "pass" }]);
  });

  it("checks configured exclusions, work mode, seniority, and closure together", () => {
    const config = {
      profile: profiles,
      preferences: {
        ...preferences,
        exclusions: {
          titles: ["Engineer"],
          companies: ["Example Company"],
          specialties: ["library catalog"],
        },
      },
    };
    const findings = screenJob(
      {
        ...job,
        title: "Staff Software Engineer",
        work_mode: "onsite",
        closed_at: "2026-01-03T00:00:00.000Z",
      },
      "Maintain the library catalog.",
      config,
    );
    expect(findings.map(({ gate }) => gate)).toEqual([
      "closed",
      "titles",
      "companies",
      "specialties",
      "work_mode",
      "seniority",
    ]);
  });

  it.each(atsSchema.options)(
    "calibrates against the %s feed fixture",
    async (ats) => {
      const { jobs } = await fetchBoard(
        { ats, company: "Example Company", slug: "example" },
        {
          async json() {
            return JSON.parse(
              readFileSync(
                new URL(`./fixtures/discovery/${ats}.json`, import.meta.url),
                "utf8",
              ),
            );
          },
        },
      );
      const posting = jobs[0];
      if (!posting) throw new Error("Expected a fixture posting");
      const { description, ...fields } = posting;
      const fixture = { ...job, ats, ...fields };
      const configured = {
        ...preferences,
        geographies: ["Tokyo"],
        ranking_terms: { stack: [], domain: ["catalog"] },
        ranking_weights: { role_family: 3, domain: 1, geography: 2 },
      };
      const expectedGate = ats === "workable" ? "work_mode" : "eligibility";
      expect(
        screenJob(fixture, description ?? "", {
          profile: profiles,
          preferences: configured,
        }),
      ).toMatchObject([{ gate: expectedGate }]);
      expect(
        rankJob(
          fixture,
          description ?? "",
          configured,
          new Date("2026-01-02T00:00:00Z"),
        ),
      ).toMatchObject({
        score: 3,
        score_breakdown: { role_family: 0, domain: 1, geography: 2 },
      });
    },
  );

  it("uses explainable weighted signals and UTC-day freshness", () => {
    const result = rankJob(
      job,
      "Maintain a library catalog with C++.",
      {
        ...preferences,
        ranking_weights: {
          ...preferences.ranking_weights,
          work_mode: 1,
          stack: 4,
          domain: 2,
          favorite: 1,
        },
        ranking_terms: { stack: ["C++"], domain: ["library catalog"] },
        favorites: ["Example Company"],
      },
      new Date("2026-01-17T10:00:00Z"),
    );
    expect(result).toEqual({
      score: 13.5,
      score_breakdown: {
        role_family: 3,
        geography: 2,
        work_mode: 1,
        stack: 4,
        domain: 2,
        favorite: 1,
        freshness: 0.5,
        matched_role_family: "software-engineering",
      },
    });
  });
});
