import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { preferencesSchema, profileSchema } from "../src/config/index.js";
import { fetchBoard } from "../src/discovery/adapters.js";
import {
  countryCode,
  countryName,
  locationCountries,
  roleFamily,
  singularWord,
  titleExclusionConflicts,
  titleQualifiers,
} from "../src/matching.js";
import { screenJob } from "../src/prescreen/index.js";
import { fitFlagPenalty, rankJob } from "../src/rank/index.js";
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

it.each([
  ["posting country", "<country>FR</country>", "", "Lauterbourg, France", ""],
  [
    "subcompany name",
    "<subcompany>Example France SAS</subcompany>",
    "",
    "Lauterbourg, France",
    "",
  ],
  [
    "structured office",
    "",
    "<city>Lauterbourg</city><country>France</country>",
    "Lauterbourg, France",
    "",
  ],
  [
    "an unrelated posting with a country",
    "",
    "",
    "Lauterbourg",
    "<office>Berlin, Germany</office>",
  ],
  [
    "an additional office on an unrelated posting",
    "",
    "",
    "Lauterbourg",
    "<additionalOffices><office>Example City, France</office></additionalOffices>",
  ],
  [
    "mixed-country board",
    "",
    "",
    "Lauterbourg",
    "<office>Example City, France</office><additionalOffices><office>Example City, Germany</office></additionalOffices>",
  ],
] as const)(
  "screens a Personio city using %s evidence",
  async (_source, fields, office, expected, other) => {
    const { jobs } = await fetchBoard(
      { ats: "personio", slug: "example", company: "Example Co" },
      {
        json: async () => ({}),
        xml: async () => `<workzag-jobs>
        <position><id>1</id><name>Catalog Engineer</name><office>${office || "Lauterbourg"}</office>${fields}</position>
        ${other ? `<position><id>2</id><name>Catalog Engineer</name>${other}</position>` : ""}
      </workzag-jobs>`,
      },
    );
    const posting = jobs.find(({ ats_job_id }) => ats_job_id === "1");
    expect(posting?.location).toBe(expected);
    const findings = screenJob(
      { ...job, ats: "personio", location: posting?.location ?? null },
      "Maintain the catalog.",
      {
        profile: profiles,
        preferences: {
          ...preferences,
          geography_mode: "require",
          geographies: ["France"],
        },
      },
    );
    expect(
      findings.some(
        ({ gate, result }) => gate === "geography" && result === "fail",
      ),
    ).toBe(expected === "Lauterbourg");
  },
);

it("defaults and validates the optional profile skills", () => {
  const { skills: _skills, ...withoutSkills } = profiles;
  expect(profileSchema.parse(withoutSkills).skills).toEqual([]);
  expect(
    profileSchema.parse({
      ...profiles,
      skills: [" TypeScript ", "Library catalog search"],
    }).skills,
  ).toEqual(["TypeScript", "Library catalog search"]);
  for (const skills of [
    [""],
    ["  "],
    ["TypeScript", "typescript"],
    "TypeScript",
    [42],
    ["x".repeat(121)],
  ])
    expect(profileSchema.safeParse({ ...profiles, skills }).success).toBe(
      false,
    );
});

it("defaults and validates the optional screening preferences", () => {
  expect(
    preferencesSchema.parse({ ...preferences, screening: undefined }).screening,
  ).toEqual({
    non_english: "agent",
    fit_review: "agent",
    unknown_sponsorship: "queue",
    agent_batch_size: 10,
    agent_limit: 50,
    seniority_terms: {},
    clearance_terms: [],
  });
  for (const screening of [
    { non_english: "unknown" },
    { fit_review: "queue" },
    { fit_review: null },
    { unknown_sponsorship: "agent" },
    { agent_batch_size: 0 },
    { agent_batch_size: 26 },
    { agent_limit: -1 },
    { seniority_terms: { unknown: ["example"] } },
    { clearance_terms: [" "] },
  ])
    expect(
      preferencesSchema.safeParse({ ...preferences, screening }).success,
    ).toBe(false);
});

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
    "Use AI tools to improve the library catalog.",
    "3–8 years of experience.",
    "8 years of professional experience or 3 years of relevant experience.",
  ])("passes %s with the example profile", (description) => {
    expect(
      screenJob(job, description, { profile: profiles, preferences }),
    ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
  });

  const payablPerks = [
    "The perks of being a payabl.er:",
    " * Grow with Us: Annual Learning Budget for professional development (eligible after probation).",
    " * Speak Like a Local: Join free Greek language classes, twice a week, open to all team members.",
  ].join("\n");

  it.each([
    payablPerks,
    `\n${payablPerks.replaceAll("\n", "\n\n")}\n`,
    "Perks & benefits\n- Fluent Greek colleagues to learn from.",
    "Why join us?\n1. Native Greek speakers on every team.",
    "Fluent English required, free Greek classes provided.",
    "Join free Greek language classes, twice a week.",
    "Weekly lessons in Greek help you speak like a local.",
    "Learn to speak Greek with a tutor.",
  ])("does not read a benefit as a requirement in %s", (description) => {
    expect(
      screenJob(job, description, { profile: profiles, preferences }),
    ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
  });

  it.each([
    ["Requirements:\n* Fluent Greek is required", "language"],
    [`${payablPerks}\nRequirements:\n* Fluent Greek is required`, "language"],
    [`${payablPerks}\nYour profile\n* Fluent Greek`, "language"],
    ["What we offer:\n* Fluent Greek is required.", "language"],
    ["Fluent German required, free Greek classes provided.", "language"],
    ["Native German speaker required to teach German courses.", "language"],
    [
      "What we offer:\n* Free lunch\nRequirements:\n* 8 years of experience",
      "years",
    ],
    ["Native Greek speaker to teach Greek lessons.", "language"],
    ["Fluent Greek to teach Greek classes to students.", "language"],
    ["Fluent Greek for Greek classes", "language"],
    // Bare headings, as htmlToText renders <h3>, end a benefit section.
    [
      "WHAT WE OFFER\n\n * Free lunch\n\n\nWHO WE'RE LOOKING FOR\n\n * Fluent Greek",
      "language",
    ],
    [
      "Our benefits\n\n * Gym\n\nThe ideal candidate\n\n * Fluent Greek speaker",
      "language",
    ],
    ["Benefits\nThe ideal candidate\n* 10+ years of experience", "years"],
    [
      "## Our benefits\n- Free lunch\n## Your skills\n- Fluent Greek",
      "language",
    ],
    ["Perks\n- lunch\nThe role\n- Fluent Greek", "language"],
    ["What we offer\n* Free lunch\nFluent Greek speaker", "language"],
  ])("still parks a requirement near benefits in %s", (description, gate) => {
    expect(
      screenJob(job, description, { profile: profiles, preferences }),
    ).toEqual([{ gate, result: "fail", evidence: expect.any(String) }]);
  });

  // A benefit heading relaxes only the language gate, and only for the list
  // items directly under it; any other line ends the benefit section.
  const needsSponsorship = {
    ...profiles,
    work_authorization: {
      US: { authorized: true, requires_sponsorship: true },
    },
  };
  it.each([
    [
      "Requirements:\n- 3 years of experience\nBenefits:\n- Gym\n- Health insurance\nAcme is an equal opportunity employer. We are unable to sponsor or take over sponsorship of an employment visa at this time.",
      "sponsorship",
    ],
    [
      "What we offer:\nHealth insurance, 401k.\nWe are unable to sponsor visas for this position.",
      "sponsorship",
    ],
    [
      "Requirements:\n- 3 years of experience\nWhat we offer:\nHealth insurance, 401k.\nWe are unable to sponsor visas for this position.",
      "sponsorship",
    ],
    ["Benefits:\n- Visa sponsorship is not available.", "sponsorship"],
  ])("screens sponsorship near benefits in %s", (description, gate) => {
    expect(
      screenJob(job, description, {
        profile: needsSponsorship,
        preferences,
      }),
    ).toMatchObject([{ gate, result: "fail" }]);
  });

  it.each([
    [
      "Benefits:\n- Gym\nThis position requires an active TS/SCI clearance.",
      ["clearance"],
    ],
    ["Benefits:\n- Gym\n- Active TS/SCI clearance required.", ["clearance"]],
    [
      "Why join Acme?\nWe are a fast-growing startup. Candidates will need fluent German and 8+ years of experience.",
      ["years"],
    ],
    [
      "Perks: Free lunch.\nYou will have 8+ years of experience building APIs.\nFluent German (C1).",
      ["years", "language"],
    ],
    ["Perks:\n* 10 years of experience", ["years"]],
    ["Benefits:\n- Gym\n2. Requirements\n- Fluent German", ["language"]],
    ["Benefits:\n- Gym\n1) Requirements\n- Fluent German (C1)", ["language"]],
    [
      "Benefits:\n- Gym\n3. Qualifications\n- Native German speaker",
      ["language"],
    ],
    [
      "What we offer:\n* Mentoring from engineers with 10 years of experience.",
      ["years"],
    ],
    ...[
      "Requirements (must-have):",
      "Your profile – what you bring:",
      "Requisitos (imprescindibles):",
      "Skills & experience (essential):",
      "2. Requirements:",
      "2. Requirements",
      "1) Requirements",
      "3. Qualifications",
      "- Requirements:",
      "- What you need to succeed",
      "* Requirements (must-have)",
      "Requirements",
    ].map(
      (heading) =>
        [
          `Benefits:\n- Gym\n- Free lunch\n${heading}\n- Fluent German\n- 8+ years of experience in Java`,
          ["language", "years"],
        ] as [string, string[]],
    ),
  ])("screens every other gate near benefits in %s", (description, gates) => {
    expect(
      screenJob(job, description, { profile: profiles, preferences }),
    ).toEqual(
      gates.map((gate) => ({
        gate,
        result: "fail",
        evidence: expect.any(String),
      })),
    );
  });

  it.each(["Paris, France", "Remote - UK", "Remote - European Union"])(
    "parks jobs scoped to countries where the candidate needs sponsorship (%s)",
    (location) => {
      const screen = (unknown_sponsorship: "queue" | "park") =>
        screenJob({ ...job, location }, "Maintain the catalog.", {
          profile: profiles,
          preferences: {
            ...preferences,
            screening: { ...preferences.screening, unknown_sponsorship },
          },
        });
      expect(screen("park")).toMatchObject([
        { gate: "authorization", result: "fail" },
      ]);
      expect(screen("queue")).toMatchObject([
        { gate: "screening/unknown_sponsorship", result: "flag" },
      ]);
    },
  );

  it.each(["Remote - Worldwide", "Remote - UK / US"])(
    "passes remote scope that includes the candidate (%s)",
    (location) => {
      expect(
        screenJob(
          { ...job, location, work_mode: "remote" },
          "Maintain the catalog.",
          {
            profile: profiles,
            preferences: {
              ...preferences,
              geography_mode: "require" as const,
              remote_geographies: ["anywhere", "US"],
            },
          },
        ),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
    },
  );

  it("can require a configured geography and keeps ranking as the default", () => {
    const elsewhere = { ...job, location: "Seattle, WA" };
    const config = {
      profile: profiles,
      preferences: { ...preferences, geographies: ["New York"] },
    };
    expect(screenJob(elsewhere, "Maintain the catalog.", config)).toMatchObject(
      [{ gate: "eligibility", result: "pass" }],
    );
    expect(
      screenJob(elsewhere, "Maintain the catalog.", {
        ...config,
        preferences: {
          ...config.preferences,
          geography_mode: "require" as const,
        },
      }),
    ).toMatchObject([{ gate: "geography", result: "fail" }]);
  });

  it.each([
    ["Lisboa, Lisboa, Portugal", "Lisbon", "eligibility"],
    ["Lisbon, Portugal", "Lisboa", "eligibility"],
    ["München, Bavaria, Germany", "Munich", "eligibility"],
    ["Munich, Germany", "Muenchen", "eligibility"],
    ["Köln, Germany", "Cologne", "eligibility"],
    ["Den Haag, Netherlands", "The Hague", "eligibility"],
    ["Ciudad de México, Mexico", "CDMX", "eligibility"],
    ["Porto, Portugal", "Lisbon", "geography"],
    ["Porto, Portugal", "Lisboa", "geography"],
    ["Frankfurt, Germany", "Munich", "geography"],
    ["Lisboa, Lisboa, Portugal", "Lisbon, Portugal", "eligibility"],
    ["Lisboa, Lisboa, Portugal", "Lisboa, PT", "eligibility"],
    ["Lisbon, Portugal", "Lisboa, Portugal", "eligibility"],
    ["Porto, Portugal", "Lisbon, Portugal", "geography"],
    ["Lisboa, Portugal", "Lisbon, Germany", "geography"],
    ["Frankfurt, Germany", "Frankfurt am Main", "eligibility"],
    ["Frankfurt (Oder), Germany", "Frankfurt am Main", "geography"],
    ["Frankfurt (Oder), Germany", "Frankfurt am Main, Germany", "geography"],
    ["San Francisco, CA", "San Francisco, CA", "eligibility"],
    ["Denver, CO", "Denver, CO", "eligibility"],
  ])(
    "treats alternate city names as one place: %s with preference %s",
    (location, geography, gate) => {
      const local = { ...job, location, work_mode: "hybrid" as const };
      const authorized = { authorized: true, requires_sponsorship: false };
      expect(
        screenJob(local, "Maintain the catalog.", {
          profile: {
            ...profiles,
            work_authorization: {
              PT: authorized,
              DE: authorized,
              NL: authorized,
              MX: authorized,
              US: authorized,
            },
          },
          preferences: {
            ...preferences,
            geographies: [geography],
            geography_mode: "require" as const,
          },
        }),
      ).toMatchObject([{ gate }]);
    },
  );

  it("parks unmatched roles by default and can allow them explicitly", () => {
    const unmatched = { ...job, title: "Indexer" };
    expect(
      screenJob(unmatched, "Maintain the catalog.", {
        profile: profiles,
        preferences,
      }),
    ).toMatchObject([{ gate: "FIT/no_role_family", result: "fail" }]);
    expect(
      screenJob(unmatched, "Maintain the catalog.", {
        profile: profiles,
        preferences: { ...preferences, allow_unmatched_roles: true },
      }),
    ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
  });

  it.each([
    "Senior Director, Software Engineer",
    "Software Engineer – VP",
    "Software Engineer, Vice President",
    "Software Engineer / Head of Engineering",
    "Senior Software Engineer Manager",
    "Software Engineer II (Principal)",
    "Software Engineer, Staff",
    "Software Engineer, Junior",
  ])("enforces the configured seniority band for %s", (title) => {
    expect(
      screenJob({ ...job, title }, "Maintain the catalog.", {
        profile: profiles,
        preferences,
      }),
    ).toMatchObject([{ gate: "seniority", result: "fail" }]);
  });

  it.each(["JÚNIOR", "ŞEF", "責任者"])(
    "recognizes whole title terms such as %s",
    (title) => {
      const config = {
        profile: profiles,
        preferences: {
          ...preferences,
          screening: {
            ...preferences.screening,
            seniority_terms: { lead: ["şef", "責任者"] },
          },
        },
      };
      expect(
        screenJob(
          { ...job, title: `Software Engineer (${title})` },
          "Maintain the catalog.",
          config,
        ),
      ).toMatchObject([{ gate: "seniority", result: "fail" }]);
      expect(
        screenJob(
          { ...job, title: `Software Engineer (pré${title})` },
          "Maintain the catalog.",
          config,
        ),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
    },
  );

  it.each(["Vérification Élevée", "特定秘密"])(
    "evaluates the configured clearance %s",
    (name) => {
      const config = {
        profile: { ...profiles, security_clearances: ["Secret"] },
        preferences: {
          ...preferences,
          screening: { ...preferences.screening, clearance_terms: [name] },
        },
      };
      const description = `You must hold active ${name.normalize("NFD")} clearance.`;
      expect(screenJob(job, description, config)).toMatchObject([
        { gate: "clearance", result: "fail" },
      ]);
      config.profile.security_clearances.push(name.toUpperCase());
      expect(screenJob(job, description, config)).toMatchObject([
        { gate: "eligibility", result: "pass" },
      ]);
      expect(
        screenJob(job, "We require active Top Secret clearance.", config),
      ).toMatchObject([{ gate: "clearance", result: "fail" }]);
    },
  );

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
          async xml() {
            return readFileSync(
              new URL(`./fixtures/discovery/${ats}.xml`, import.meta.url),
              "utf8",
            );
          },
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
        allow_unmatched_roles: true,
        geographies: ["Tokyo"],
        ranking_terms: { stack: [], domain: ["catalog"] },
        ranking_weights: { role_family: 3, domain: 1, geography: 2 },
      };
      const expectedGate = ats === "workable" ? "work_mode" : "eligibility";
      expect(
        screenJob(fixture, description ?? "", {
          profile: {
            ...profiles,
            work_authorization: {
              ...profiles.work_authorization,
              JP: { authorized: true, requires_sponsorship: false },
            },
          },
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

  it("ranks every borderline fit verdict below every apply of the same role family", () => {
    const now = new Date("2026-01-02T00:00:00Z");
    const plain = rankJob(job, "", preferences, now, undefined, [
      { gate: "eligibility", result: "pass" },
      { gate: "authorization", result: "flag" },
      // Legacy v1 fit gates no longer carry a penalty.
      { gate: "skills", result: "flag" },
    ]);
    expect(plain.score_breakdown).not.toHaveProperty("fit_flag");
    const penalty = fitFlagPenalty(preferences);
    // Example weights: geography 2 + freshness 1, plus one.
    expect(penalty).toBe(4);
    const flagged = rankJob(job, "", preferences, now, undefined, [
      { gate: "fit", result: "flag" },
      { gate: "years", result: "flag" },
    ]);
    expect(flagged.score).toBe(plain.score - penalty);
    expect(flagged.score_breakdown).toMatchObject({ fit_flag: -penalty });

    // The extreme case, with a negative weight: a borderline posting with
    // every other signal at its best still ranks below an apply posting of
    // the same family with every other signal at its worst.
    const weighted = {
      ...preferences,
      ranking_weights: {
        role_family: 3,
        geography: 2,
        work_mode: -1.5,
        stack: 1,
        domain: 0.5,
        favorite: 2,
        freshness: 1,
      },
      ranking_terms: { stack: ["TypeScript"], domain: ["catalog"] },
      favorites: ["example company"],
      work_modes: ["remote" as const],
    };
    expect(fitFlagPenalty(weighted)).toBe(9);
    const best = rankJob(
      { ...job, work_mode: "onsite", location: "New York, United States" },
      "TypeScript catalog",
      weighted,
      now,
      undefined,
      [{ gate: "fit", result: "flag" }],
    );
    const worst = rankJob(
      {
        ...job,
        company_norm: "other company",
        work_mode: "remote",
        location: "Tokyo, Japan",
        first_seen_at: "2025-01-01T00:00:00.000Z",
      },
      "",
      weighted,
      now,
    );
    expect(best.score_breakdown.matched_role_family).toBe(
      worst.score_breakdown.matched_role_family,
    );
    expect(best.score).toBeLessThan(worst.score);
  });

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

describe.each(["agent", "off"] as const)(
  "screening recall with fit review %s",
  (fit_review) => {
    const config = {
      profile: profiles,
      preferences: {
        ...preferences,
        allow_unmatched_roles: true,
        seniority: { min: "senior", max: "senior" } as const,
        screening: { ...preferences.screening, fit_review },
      },
    };

    it.each([
      "Senior / Staff Platform Engineer",
      "Senior or Staff Platform Engineer",
      "Staff/Senior Platform Engineer",
      "Mid/Senior Platform Engineer",
      "Junior Platform Engineer (all levels)",
    ])("passes %s when senior is an option", (title) => {
      expect(
        screenJob({ ...job, title }, "Operate build infrastructure.", config),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
    });

    it.each([
      "Staff Engineer",
      "Senior Staff Engineer",
      "Mid/Staff Engineer",
      "Principal Software Engineer — mentors engineers (all levels)",
      "Principal Software Engineer — mentors Senior or Staff engineers",
      "Principal Software Engineer mentors engineers (all levels)",
    ])("parks %s when senior is outside the offered levels", (title) => {
      expect(
        screenJob({ ...job, title }, "Operate build infrastructure.", config),
      ).toMatchObject([{ gate: "seniority", result: "fail" }]);
    });

    it("parks a multi-level title when the posting hires at Principal only", () => {
      expect(
        screenJob(
          { ...job, title: "Senior/Staff/Principal Software Engineer" },
          "We are filling this opening at Principal level only.",
          config,
        ),
      ).toMatchObject([{ gate: "seniority", result: "fail" }]);
    });

    it("uses the stated level of this opening over an all-levels title", () => {
      expect(
        screenJob(
          { ...job, title: "Principal Platform Engineer (all levels)" },
          "This specific vacancy is for a Principal Platform Engineer. We advertise other levels separately.",
          config,
        ),
      ).toMatchObject([{ gate: "seniority", result: "fail" }]);
    });

    it.each(["Tbilisi", "Batumi"])(
      "keeps both countries when %s identifies Georgia",
      (city) => {
        const location = `United States, ${city}, Georgia`;
        expect(locationCountries(location)).toEqual(["US", "GE"]);
        expect(
          screenJob({ ...job, location }, "Operate build infrastructure.", {
            ...config,
            preferences: {
              ...config.preferences,
              geography_mode: "require",
              geographies: ["Georgia"],
            },
          }),
        ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
      },
    );

    it.each([". ", "; ", " — ", " - "])(
      "keeps required German after an optional clause separated by %j",
      (separator) => {
        expect(
          screenJob(
            job,
            `German is nice-to-have for internal meetings${separator}fluent German is required for customer calls`,
            config,
          ),
        ).toMatchObject([{ gate: "language", result: "fail" }]);
      },
    );

    it("preserves Canada when Georgia resolves to the US", () => {
      const location = "US, Canada, Georgia";
      expect(locationCountries(location)).toEqual(["US", "CA"]);
      expect(
        screenJob({ ...job, location }, "Operate build infrastructure.", {
          profile: profiles,
          preferences: {
            ...config.preferences,
            geography_mode: "require",
            geographies: ["Canada"],
          },
        }),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
    });

    it("checks sponsorship alongside an optional language", () => {
      expect(
        screenJob(
          job,
          "Visa sponsorship is not available (German is nice-to-have).",
          {
            ...config,
            profile: {
              ...profiles,
              work_authorization: {
                US: { authorized: true, requires_sponsorship: true },
              },
            },
          },
        ),
      ).toMatchObject([{ gate: "sponsorship", result: "fail" }]);
    });

    it.each([
      [
        "Applicants must be eligible for an existing DV clearance transfer.",
        "clearance",
        "fail",
      ],
      [
        "You will work with a team with 9 years of relevant experience required for this position.",
        "years",
        "fail",
      ],
      [
        "Eligibility for transfer of active SC clearance is required",
        "clearance",
        "fail",
      ],
      [
        "Active SC clearance is required (eligibility for DV clearance preferred)",
        "clearance",
        "fail",
      ],
      [
        "Minimum experience: Our team hires engineers with 8+ years of relevant experience",
        "years",
        "fail",
      ],
      ["Our team hires engineers with 8+ years.", "years", "fail"],
      [
        "Our team combines 20 years of experience (8+ years of experience required for this position).",
        "years",
        "fail",
      ],
      ["Our team brings 20 years of experience.", "eligibility", "pass"],
      [
        "Engineers with 20+ years of combined experience.",
        "eligibility",
        "pass",
      ],
      [
        "Minimum experience: Our team only interviews candidates with 10+ years of experience.",
        "years",
        "fail",
      ],
      ["Fluent German — Italian is an advantage.", "language", "fail"],
      [
        "English is required (other required languages: French and German).",
        "language",
        "fail",
      ],
      [
        "Active SC clearance is required for London or Bristol (eligibility for DV clearance is also required).",
        "clearance",
        "fail",
      ],
      ["Must currently hold SC clearance", "clearance", "fail"],
      [
        "About our group: our team includes apprentices and designers with 20 years of experience.",
        "eligibility",
        "pass",
      ],
      [
        "You'll work alongside engineers with over 20 years of experience.",
        "eligibility",
        "pass",
      ],
      [
        "Our team has 20 years of experience, but you need 10 years of experience.",
        "years",
        "fail",
      ],
      ["10+ years required.", "years", "fail"],
      [
        "Fluent English required, conversational proficiency in German is beneficial.",
        "eligibility",
        "pass",
      ],
      ["English is required, German is a plus.", "eligibility", "pass"],
      [
        "English is required and German fluency is nice to have.",
        "eligibility",
        "pass",
      ],
      [
        "Fluent German required and English is an advantage.",
        "language",
        "fail",
      ],
      ["Fluent German required.", "language", "fail"],
      [
        "Fluent German is required for a competitive advantage.",
        "language",
        "fail",
      ],
      [
        "Fluent German and English (other European languages are beneficial but are not required).",
        "language",
        "fail",
      ],
      ["Ideally, German (C1).", "eligibility", "pass"],
      [
        "Current clearance is preferred, but you must be eligible for UK SC.",
        "clearance",
        "flag",
      ],
      [
        "Eligibility for a UK Security Check (SC) clearance is required. Holding one is an advantage.",
        "clearance",
        "flag",
      ],
      [
        "Active clearance is not required. Ability to obtain a clearance is required.",
        "clearance",
        "flag",
      ],
      [
        "You must be able to obtain an active Top Secret clearance.",
        "clearance",
        "flag",
      ],
      ["Active SC clearance is required.", "clearance", "fail"],
      ["Active Secret or higher clearance.", "clearance", "fail"],
      ["Active Secret or Top Secret security clearance.", "clearance", "fail"],
      [
        "Must hold an active SC clearance or be able to obtain it.",
        "clearance",
        "flag",
      ],
      [
        "Eligibility for SC clearance and active Secret clearance are required.",
        "clearance",
        "fail",
      ],
      [
        "Active SC clearance is required, experience with catalog systems is beneficial.",
        "clearance",
        "fail",
      ],
    ])("screens %s as %s %s", (description, gate, result) => {
      expect(screenJob(job, description, config)).toMatchObject([
        { gate, result },
      ]);
    });
  },
);

describe("adversarial eligibility calibration", () => {
  const profile = {
    ...profiles,
    work_authorization: {
      US: { authorized: true, requires_sponsorship: true },
      CA: { authorized: false, requires_sponsorship: false },
      DE: { authorized: true, requires_sponsorship: false },
    },
  };
  const config = { profile, preferences };

  it.each([
    ["Application instructions:\nDo not use AI tools.", "ai_policy", "fail"],
    [
      "Do not use AI to write customer support responses.",
      "eligibility",
      "pass",
    ],
    [
      "Responsibilities:\nAI tools are prohibited when responding to customers.",
      "eligibility",
      "pass",
    ],
    ["Do not use AI tools in your interview answers.", "ai_policy", "fail"],
    [
      "Application instructions:\nDo not use AI tools.\nResponsibilities:\nDo not use AI for customer service.",
      "ai_policy",
      "fail",
    ],
    ["We do not use AI in interviews.", "eligibility", "pass"],
    [
      "Candidates may not use AI to complete the exercise.",
      "ai_policy",
      "fail",
    ],
    ["How to apply: Do not use ChatGPT.", "ai_policy", "fail"],
    [
      "The application must be completed without any AI-generated assistance. Candidates who use it will be disqualified.",
      "ai_policy",
      "fail",
    ],
    ["Submit your application without AI help.", "ai_policy", "fail"],
    [
      "How to apply: Complete the form without any AI tools.",
      "ai_policy",
      "fail",
    ],
    ["Do not use AI to draft your application.", "ai_policy", "fail"],
    ["You must not use AI to generate your answers.", "ai_policy", "fail"],
    [
      "Application instructions: Do not use AI to write responses.",
      "ai_policy",
      "fail",
    ],
    [
      "Our software indexes library records without any AI-generated assistance.",
      "eligibility",
      "pass",
    ],
    [
      "Our indexers must not use AI to generate customer support answers.",
      "eligibility",
      "pass",
    ],
    ["Fluent German required, Spanish is a plus.", "language", "fail"],
    [
      "Our team has 10 years of experience, but you need 7 years of experience.",
      "years",
      "fail",
    ],
    [
      "You need 3 years of experience and our team has 10 years of experience.",
      "eligibility",
      "pass",
    ],
    ["We require ability to obtain a security clearance.", "clearance", "flag"],
    [
      "Must have authorization to work in Germany without sponsorship.",
      "eligibility",
      "pass",
    ],
    [
      "Our team requires candidates to have 10 years of experience.",
      "years",
      "fail",
    ],
    ["CA work authorization required.", "authorization", "fail"],
    ["Candidates without sponsorship may apply.", "eligibility", "pass"],
    [
      "Applicants must relocate to Canada before starting.",
      "residency",
      "fail",
    ],
    ["Join our team with 10 years of experience.", "eligibility", "pass"],
    ["Preferred qualifications: 8 years of experience.", "eligibility", "pass"],
    [
      "We cannot sponsor visas for this role working with customers in Germany.",
      "sponsorship",
      "fail",
    ],
    ["Fluent German is required, and Spanish is a plus", "language", "fail"],
    [
      "We require an active Secret clearance and the ability to obtain a Top Secret clearance.",
      "clearance",
      "fail",
    ],
    ["Our team has 10 years of experience.", "eligibility", "pass"],
    [
      "Requirements:\n8 years of engineering experience or a relevant degree.",
      "eligibility",
      "pass",
    ],
    [
      "A degree or 8 years of relevant experience is required.",
      "eligibility",
      "pass",
    ],
    ["Required: 8 years of experience and a relevant degree.", "years", "fail"],
    [
      "No visa sponsorship documents are needed from you.",
      "eligibility",
      "pass",
    ],
    ["Must live in Canada or Germany.", "residency", "fail"],
    ["Must live in Canada or the United States.", "eligibility", "pass"],
    ["Must live in Canada or be willing to relocate.", "residency", "fail"],
    [
      "Must currently live in Canada. We help with relocation.",
      "residency",
      "fail",
    ],
    ["No visa sponsorship in Canada or Germany.", "eligibility", "pass"],
    [
      "No visa sponsorship in Canada. Germany is a customer market.",
      "sponsorship",
      "fail",
    ],
  ])("%s → %s %s", (description, gate, result) => {
    expect(screenJob(job, description, config)).toEqual([
      { gate, result, evidence: expect.any(String) },
    ]);
  });

  it("allows explicit relocation alternatives using the profile", () => {
    const willing = {
      ...profile,
      availability: { ...profile.availability, willing_to_relocate: true },
    };
    expect(
      screenJob(job, "Must live in Canada or be willing to relocate.", {
        profile: willing,
        preferences,
      }),
    ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
    expect(
      screenJob(
        job,
        "Must currently live in Canada. Relocation is available.",
        {
          profile: willing,
          preferences,
        },
      ),
    ).toMatchObject([{ gate: "residency", result: "fail" }]);
  });

  describe("relocation in the title", () => {
    const local = {
      ...profile,
      location: { city: "Lisbon", country: "PT" },
    };
    const screenTitle = (title: string, candidate = local) =>
      screenJob({ ...job, title }, "Maintain the catalog.", {
        profile: candidate,
        preferences,
      });

    it.each([
      "Software Engineer - Relocation to Cyprus",
      "Software Engineer (Core Gateway) - Relocation to Cyprus",
      "Software Engineer (Relocate to Berlin, Germany)",
      "Software Engineer (Relocation)",
      "Software Engineer - Relocation Required",
      "Software Engineer | Relocation to Porto",
    ])("fails residency for %s when not willing to relocate", (title) => {
      expect(screenTitle(title)).toEqual([
        {
          gate: "residency",
          result: "fail",
          evidence: `Title requires relocation: ${title}`,
        },
      ]);
    });

    it.each([
      "Software Engineer - Relocation to Portugal",
      "Software Engineer - Relocation to Lisbon",
      "Software Engineer (Relocation Package)",
      "Software Engineer (Relocation Support)",
      "Software Engineer - Relocation support to Cyprus",
      "Software Engineer (Remote or Relocation to Berlin)",
      "Relocation Software Engineer",
    ])("passes %s", (title) => {
      expect(screenTitle(title)).toMatchObject([
        { gate: "eligibility", result: "pass" },
      ]);
    });

    it("passes a required move for a candidate willing to relocate", () => {
      const willing = {
        ...local,
        availability: { ...local.availability, willing_to_relocate: true },
      };
      expect(
        screenTitle("Software Engineer - Relocation to Cyprus", willing),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
    });

    it("parks an off-stack, relocating title for a backend persona", () => {
      const findings = screenJob(
        {
          ...job,
          title:
            "Senior Backend Python Engineer (APM Gateway) - Relocation to Cyprus",
        },
        "Maintain the catalog.",
        {
          profile: local,
          preferences: {
            ...preferences,
            ranking_terms: {
              stack: ["TypeScript", "Go", "PostgreSQL"],
              domain: [],
            },
            role_families: [
              {
                name: "backend",
                titles: ["Senior Backend Engineer"],
                synonyms: ["Backend Engineer"],
                cv_variant: "engineering",
              },
            ],
          },
        },
      );
      expect(findings.map((finding) => finding.gate).sort()).toEqual([
        "FIT/no_role_family",
        "residency",
      ]);
    });
  });

  describe("mid-level and numbered titles", () => {
    const band = {
      profile,
      preferences: {
        ...preferences,
        seniority: { min: "senior" as const, max: "staff" as const },
      },
    };
    const gates = (title: string) =>
      screenJob({ ...job, title }, "Maintain the catalog.", band).map(
        (finding) => finding.gate,
      );

    it.each([
      "Intermediate Software Engineer",
      "Software Engineer (Intermediate)",
      "Mid-Level Software Engineer",
    ])("treats %s as mid and below a senior band", (title) => {
      expect(gates(title)).toEqual(["seniority"]);
    });

    it.each(["Senior Software Engineer", "Software Engineer II"])(
      "passes %s, since numbered levels carry no seniority",
      (title) => {
        expect(gates(title)).toEqual(["eligibility"]);
      },
    );
  });

  it("blocks a named jurisdiction missing from a populated authorization map", () => {
    expect(
      screenJob(job, "Must have the right to work in France.", config),
    ).toMatchObject([{ gate: "authorization", result: "fail" }]);
  });

  it("flags a named jurisdiction when the authorization map is empty", () => {
    expect(
      screenJob(job, "Must have the right to work in France.", {
        ...config,
        profile: { ...profile, work_authorization: {} },
      }),
    ).toMatchObject([{ gate: "authorization", result: "flag" }]);
  });

  it("flags a restriction with no known jurisdiction, without parking", () => {
    expect(
      screenJob({ ...job, location: "Remote" }, "No visa sponsorship.", config),
    ).toMatchObject([{ gate: "sponsorship", result: "flag" }]);
  });

  describe("requirement wording from reviewed postings", () => {
    const gates = (description: string, posting: Partial<Job> = {}) =>
      screenJob({ ...job, ...posting }, description, config).map(
        ({ gate, result }) => `${gate}:${result}`,
      );

    it.each([
      "Requirements:\n- You are fluent in German (C1+) and English",
      "You are fluent in both German and English.",
      "Requirements:\n- German C2",
      "C1 German is a must.",
      "Fluency in German is required.",
    ])("fails a required language level the candidate lacks: %s", (text) => {
      expect(gates(text)).toEqual(["language:fail"]);
    });

    it.each([
      "Nice to have:\n- Fluent in German (C1)",
      "German (C1) is a plus.",
      "Our team is fluent in German and English.",
      "We are a B2B German market leader.",
      "You are fluent in English (C1).",
    ])("passes language wording that requires nothing missing: %s", (text) => {
      expect(gates(text)).toEqual(["eligibility:pass"]);
    });

    it("fails a required right to work in the country of application", () => {
      const text =
        "Full right to work in the country of application is required.";
      expect(gates(text, { location: "Toronto, Canada" })).toEqual([
        "authorization:fail",
      ]);
      expect(gates(text)).toEqual(["eligibility:pass"]);
      expect(gates("Right to work in Canada is required.")).toEqual([
        "authorization:fail",
      ]);
      expect(
        gates(
          "You value the right to work in a team where ownership is essential.",
          { location: "Toronto, Canada" },
        ),
      ).toEqual(
        gates("Maintain the catalog.", { location: "Toronto, Canada" }),
      );
    });

    it.each([
      "Requirements:\n- 8+ years in solutions architecture, consulting or engineering",
      "Ideally 8 to 11 years of related experience",
      "A minimum of 8 years in software engineering.",
      "At least 6 years building distributed systems.",
      "You have 6 years as a backend engineer.",
    ])("fails years beyond max_years_required: %s", (text) => {
      expect(gates(text)).toEqual(["years:fail"]);
    });

    it.each([
      "Nice to have:\n- 8+ years in fintech",
      "8+ years in fintech is a plus.",
      "With 15 years in the market, Example Co builds catalog tools.",
      "With 20+ years in business, our company leads the field.",
      "We have been building catalogs for 20 years.",
      "Founded 20 years ago, we have 10 years in the market.",
      "Requirements:\n- 5+ years in software engineering",
      "8 years in a row we were named a great workplace.",
    ])(
      "passes years wording that requires nothing beyond the limit: %s",
      (text) => {
        expect(gates(text)).toEqual(["eligibility:pass"]);
      },
    );

    it("flags rather than parks a clearance the posting only prefers", () => {
      expect(gates("Ideally you hold an active SC clearance.")).toEqual([
        "clearance:flag",
      ]);
      expect(gates("Active DV clearance is highly preferred.")).toEqual([
        "eligibility:pass",
      ]);
      expect(gates("You must hold an active SC clearance.")).toEqual([
        "clearance:fail",
      ]);
    });

    it.each([
      "Staff Software Engineer",
      "Principal Software Engineer",
      "Distinguished Software Engineer",
    ])("parks %s above a senior maximum", (title) => {
      expect(gates("Maintain the catalog.", { title })).toEqual([
        "seniority:fail",
      ]);
    });

    it.each([
      "Requirements:\n- Fluent in English; German C1 is an advantage",
      "Requirements:\n- German C1 would be beneficial",
      "Ideally fluent in German.",
      "Requirements:\n- Ideally German (C1)",
      "The team is fluent in German and English.",
      "You will work with clients who are fluent in German.",
      "We support you to reach German B2 within your first year.",
      "Bonus points:\n- Fluent in German (C1)",
      "German (B2+) would be a plus",
    ])(
      "passes optional, offered or third-party language wording: %s",
      (text) => {
        expect(gates(text)).toEqual(["eligibility:pass"]);
      },
    );

    it("keeps a required language next to an optional one", () => {
      expect(gates("Fluent in German (C1), English is an advantage.")).toEqual([
        "language:fail",
      ]);
      expect(gates("Fluent German required, French is an advantage")).toEqual([
        "language:fail",
      ]);
    });

    it.each([
      "Join a team with 30+ years in healthcare.",
      "The role reports to a leader with 12+ years in product.",
      "You will join engineers who have 10+ years in distributed systems.",
      "Requirements:\n- 4+ years in software engineering\n- Experience at a company with 10+ years in SaaS",
      "Requirements:\n- 8+ years in software engineering is an advantage",
      "Experience:\n- 10+ years in tech would be great",
      "Requirements:\n- Ideally 6+ years in solutions architecture; we welcome candidates with less",
      "Preferably 8+ years in solutions architecture",
      "8+ years in backend engineering, or equivalent practical experience",
    ])("passes years that describe others or are optional: %s", (text) => {
      expect(gates(text)).toEqual(["eligibility:pass"]);
    });

    it("fails years the candidate is the subject of", () => {
      expect(gates("Candidates with 8+ years in backend engineering.")).toEqual(
        ["years:fail"],
      );
      expect(
        gates("Requirements:\n- Proven 8+ years in backend engineering"),
      ).toEqual(["years:fail"]);
    });

    it("needs the requirement word to end the right-to-work clause", () => {
      const london = { location: "London, United Kingdom" };
      expect(gates("Right to work in the UK is required.", london)).toEqual([
        "authorization:fail",
      ]);
      expect(
        gates(
          "Candidates with the right to work in the UK are required to bring ID on day one.",
          london,
        ),
      ).toEqual(gates("Maintain the catalog.", london));
      expect(
        gates(
          "The right to work in the EU is essential to our mission of free movement.",
          { location: "Berlin, Germany" },
        ),
      ).toEqual(
        gates("Maintain the catalog.", { location: "Berlin, Germany" }),
      );
    });

    it("keeps the extended rule coverage off when the fit review is off", () => {
      const off = {
        ...config,
        preferences: {
          ...config.preferences,
          screening: { ...config.preferences.screening, fit_review: "off" },
        },
      } as typeof config;
      const offGates = (description: string, posting: Partial<Job> = {}) =>
        screenJob({ ...job, ...posting }, description, off).map(
          ({ gate, result }) => `${gate}:${result}`,
        );
      expect(
        offGates("Right to work in the UK is required.", {
          location: "London, United Kingdom",
        }),
      ).toEqual(["screening/unknown_sponsorship:flag"]);
      expect(offGates("Ideally you hold an active SC clearance.")).toEqual([
        "clearance:flag",
      ]);
      for (const text of [
        "Requirements:\n- You are fluent in German (C1+) and English",
        "Requirements:\n- German C2",
        "Requirements:\n- 8+ years in solutions architecture, consulting or engineering",
        "A minimum of 8 years in software engineering.",
      ])
        expect(offGates(text)).toEqual(["eligibility:pass"]);
      expect(
        offGates("Maintain the catalog.", {
          title: "Distinguished Software Engineer",
        }),
      ).toEqual(["eligibility:pass"]);
      // Rules that predate the fit review still apply.
      expect(offGates("Ideally 8 to 11 years of related experience")).toEqual([
        "years:fail",
      ]);
    });
  });

  it("matches San Francisco, CA to the United States in screening and ranking", () => {
    const california = { ...job, location: "San Francisco, CA" };
    expect(screenJob(california, "No visa sponsorship.", config)).toMatchObject(
      [{ gate: "sponsorship", result: "fail" }],
    );
    for (const [country, score] of [
      ["CA", 0],
      ["US", 2],
    ] as const) {
      expect(
        rankJob(
          california,
          "",
          {
            ...preferences,
            geographies: [country],
            ranking_weights: { geography: 2 },
          },
          new Date(),
        ).score,
      ).toBe(score);
    }
  });
});

it.each([
  ["France", "FR"],
  ["Germany", "DE"],
  ["Russia", "RU"],
  ["Serbia", "RS"],
  ["Benin", "BJ"],
  ["Burkina Faso", "BF"],
  ["Congo - Kinshasa", "CD"],
  ["Congo-Kinshasa", "CD"],
  ["DR Congo", "CD"],
  ["Democratic Republic of the Congo", "CD"],
  ["Timor-Leste", "TL"],
  ["Myanmar (Burma)", "MM"],
  ["Myanmar", "MM"],
  ["Vietnam", "VN"],
  ["Yemen", "YE"],
  ["Zimbabwe", "ZW"],
  ["Vanuatu", "VU"],
  ["Curaçao", "CW"],
  ["United Kingdom", "GB"],
])("resolves %s to its current country code %s", (name, code) => {
  expect(countryCode(name)).toBe(code);
  expect(countryCode(code)).toBe(code);
  expect(countryCode(countryName(code) ?? "")).toBe(code);
  expect(locationCountries(`Example City, ${name}`)).toEqual([code]);
});

it("excludes deprecated, reserved, and user-assigned codes from display names", () => {
  for (const code of "AN BU CS DD DY FX HV NH NT RH SU TP VD YD YU ZR AC CP DG EA EU IC TA UN XK ZZ".split(
    " ",
  )) {
    expect(countryName(code), code).toBeUndefined();
    expect(countryCode(code), code).toBeUndefined();
  }
  expect(countryName("UK")).toBeUndefined();
  expect(countryCode("UK")).toBe("GB");
});

it.each([
  ["San Francisco, CA", ["US"]],
  ["US-CA", ["US"]],
  ["Toronto, ON", ["CA"]],
  ["Vancouver, BC, CA", ["CA"]],
  ["Remote (CA)", ["CA"]],
  ["Remote - United States", ["US"]],
  ["Remote Spain", ["ES"]],
  ["Remote - US, Canada, or Mexico", ["US", "CA", "MX"]],
  ["Germany, Austria, or Switzerland", ["DE", "AT", "CH"]],
  ["Spain, Portugal, and France", ["ES", "PT", "FR"]],
  ["Hybrid Netherlands", ["NL"]],
  ["Remote Spain or Portugal", ["ES", "PT"]],
  ["Spain Remote", ["ES"]],
  ["Remote", []],
  ["Germany, Canada", ["DE", "CA"]],
  ["San Francisco, CA; Berlin, Germany", ["US", "DE"]],
])("resolves location country scope for %s", (location, expected) => {
  expect(locationCountries(location)).toEqual(expected);
});

describe("role-family title matching", () => {
  const backend = {
    name: "backend",
    titles: [
      "Senior Backend Engineer",
      "Senior Software Engineer",
      "Platform Engineer",
      "Staff Backend Engineer",
      "Staff Software Engineer",
    ],
    synonyms: [
      "Senior Backend Developer",
      "Senior Platform Engineer",
      "Staff Platform Engineer",
      "Backend Engineer",
    ],
    cv_variant: "engineering",
  };

  it.each([
    "Senior Backend Python Developer",
    "Senior Backend Python Engineer (APM Gateway)",
    "Senior Python Backend Developer",
  ])("matches %s with up to two inserted words", (title) => {
    expect(roleFamily(title, [backend], ["Python"])?.name).toBe("backend");
  });

  it("matches a language in another title part contiguously", () => {
    expect(
      roleFamily("Senior Software Engineer (GOlang, Engine)", [backend])?.name,
    ).toBe("backend");
  });

  it.each([
    "Senior Backend Python Engineer (APM Gateway)",
    "Senior Backend Python Engineer (APM Gateway) - Relocation to Cyprus",
    "Senior Backend Python Developer",
    "Senior Python Backend Developer",
    "Senior Backend Ruby Engineer",
    "Senior Backend Java Engineer, Customer Platform",
    "Staff Backend Kotlin Engineer",
  ])("does not insert a language outside the user's stack in %s", (title) => {
    const qualifiers = titleQualifiers({
      ranking_terms: { stack: ["TypeScript", "Go", "PostgreSQL"], domain: [] },
    });
    expect(roleFamily(title, [backend])).toBeUndefined();
    expect(roleFamily(title, [backend], qualifiers)).toBeUndefined();
  });

  it.each([
    ["Senior Backend Golang Engineer", "Go"],
    ["Senior Backend Go Engineer", "golang"],
    ["Senior Backend NodeJS Engineer", "Node.js"],
    ["Senior Backend Node Engineer", "nodejs"],
    ["Senior Backend TS Engineer", "TypeScript"],
    ["Senior Backend TypeScript Engineer", "ts"],
    ["Senior Backend Python Engineer", "python"],
  ])("matches %s with stack %s and its spellings", (title, term) => {
    expect(roleFamily(title, [backend])).toBeUndefined();
    expect(roleFamily(title, [backend], [term])?.name).toBe("backend");
  });

  it.each([
    "Senior Backend Python Go Rust Developer",
    "Frontend Engineer",
    "Senior Data Engineer",
    "Backend Engineering Manager",
    "Backend Lead / Data Engineer",
    "Backend Lead | Data Engineer",
    "Backend (Sales) Engineer",
    "Backend Lead - Data Engineer",
    "Backend Lead \u2014 Data Engineer",
  ])("does not match %s", (title) => {
    expect(roleFamily(title, [backend])).toBeUndefined();
  });

  it.each([
    "Staff Cloud Platform Engineer",
    "Senior Backend Development Engineer",
    "Senior AWS Platform Engineer",
    "Senior Intermediate Platform Engineer",
  ])("matches %s with built-in qualifiers", (title) => {
    expect(roleFamily(title, [backend])?.name).toBe("backend");
  });

  it.each([
    "Senior Backend Full Stack Developer",
    "Senior Backend Full-Stack Developer",
    "Senior Backend Payments Engineer",
    "Senior Platform Backend Developer",
    "Senior Backend Java Engineer, Customer Platform",
  ])("matches %s only with the user's ranking terms", (title) => {
    const qualifiers = ["Full Stack", "payments", "Platform", "Java"];
    expect(roleFamily(title, [backend])).toBeUndefined();
    expect(roleFamily(title, [backend], qualifiers)?.name).toBe("backend");
  });

  it("threads stack and domain ranking terms through titleQualifiers", () => {
    const qualifiers = titleQualifiers({
      ranking_terms: { stack: ["Full Stack"], domain: ["payments"] },
    });
    expect(qualifiers).toEqual(["Full Stack", "payments"]);
    expect(
      roleFamily("Senior Backend Payments Engineer", [backend], qualifiers)
        ?.name,
    ).toBe("backend");
  });

  describe("inserted-word allowlist", () => {
    const family = (name: string, title: string) => ({
      name,
      titles: [title],
      synonyms: [],
      cv_variant: name,
    });
    const software = family("software", "Software Engineer");
    const product = family("product", "Product Manager");
    const data = family("data", "Data Engineer");
    const backendOnly = family("backend", "Backend Engineer");
    const account = family("account", "Account Executive");
    const platform = family("platform", "Platform Engineer");
    const analyst = family("analyst", "Data Analyst");

    it.each([
      // Leaks found against real titles with the earlier stoplist.
      ["Product Category Manager", product],
      ["Product Merchandising Manager", product],
      ["Account Payable Executive", account],
      ["Account Collections Executive", account],
      ["Data Storage Engineer", data],
      ["Data Cabling Engineer", data],
      ["Software Safety Engineer", software],
      ["Platform Firmware Engineer", platform],
      ["Data Privacy Analyst", analyst],
      ["Product Development Manager", product],
      ["Account Development Executive", account],
      ["Software R&D Engineer", software],
      ["Software Quality Assurance Engineer", software],
      ["Software Test Engineer", software],
      ["Software Sales Engineer", software],
      ["Software Pre-Sales Engineer", software],
      ["Software Support Engineer", software],
      ["Software Implementation Engineer", software],
      ["Software License Compliance Engineer", software],
      ["Senior Software QA Engineer", software],
      ["Software Data Engineer", software],
      ["Software Security Engineer", software],
      ["Product Marketing Manager", product],
      ["Product Operations Manager", product],
      ["Product Support Manager", product],
      ["Product Design Manager", product],
      ["Data Center Engineer", data],
      ["Data Entry Engineer", data],
      ["Data Quality Engineer", data],
      ["Backend Support Engineer", backendOnly],
      ["Backend QA Engineer", backendOnly],
      ["Account Management Executive", account],
      ["Software Development Engineer in Test", software],
      ["Software Development Engineer, Test", software],
      ["Software Development Engineer (Test)", software],
      ["QA - Software Development Engineer", software],
      ["Software Q.A. Engineer", software],
      ["Software Q.A Engineer", software],
      ["Software Verification Engineer", software],
      ["Software Validation Engineer", software],
      ["Software Escalation Engineer", software],
      ["Software Documentation Engineer", software],
      ["Software Training Engineer", software],
      ["Product Engineering Manager", product],
      ["Product Owner Manager", product],
      ["Product Training Manager", product],
      ["Product Documentation Manager", product],
      ["Data Annotation Engineer", data],
      ["Data Labeling Engineer", data],
      ["Data Labelling Engineer", data],
      ["Product Payments Manager", product],
      ["Senior Data Platform Engineer", data],
      ["Backend API Engineer", backendOnly],
      // "Software" and "Development" only qualify a software discipline.
      ["Systems Software Engineer", family("systems", "Systems Engineer")],
      ["Network Software Engineer", family("network", "Network Engineer")],
      ["Security Software Engineer", family("security", "Security Engineer")],
      [
        "Solutions Software Engineer",
        family("solutions", "Solutions Engineer"),
      ],
      ["Hardware Software Engineer", family("hardware", "Hardware Engineer")],
      ["Sales Software Engineer", family("sales", "Sales Engineer")],
      ["Product Development Engineer", family("product", "Product Engineer")],
      [
        "Senior Product Development Engineer",
        family("product", "Product Engineer"),
      ],
      ["Platform Development Engineer", platform],
      ["Sales Development Engineer", family("sales", "Sales Engineer")],
      // Often the same role, but not on the allowlist: add such titles as
      // synonyms, or the word as a ranking term.
      ["Backend Services Engineer", backendOnly],
      ["Software Design Engineer", software],
    ])("does not match %s", (title, target) => {
      expect(roleFamily(title, [target])).toBeUndefined();
    });

    it.each([
      ["Software Python Engineer", software, "Python"],
      ["Software Golang Engineer", software, "Go"],
      ["Backend Java Engineer", backendOnly, "java"],
      ["Software .NET Engineer", software, "dotnet"],
      ["Software C++ Engineer", software, "C++"],
      ["Software Objective-C Engineer", software, "Objective-C"],
      ["Backend Node.js Engineer", backendOnly, "Node"],
      [
        "Frontend React Engineer",
        family("frontend", "Frontend Engineer"),
        "React",
      ],
    ])(
      "matches %s only with the language in the stack",
      (title, target, term) => {
        expect(roleFamily(title, [target])).toBeUndefined();
        expect(roleFamily(title, [target], [term])?.name).toBe(target.name);
      },
    );

    it.each([
      ["Senior Software Engineer", software],
      ["Senior Product Manager", product],
      ["Account Executive", account],
      ["Software Development Engineer", software],
      ["Senior Software Development Engineer (Payments)", software],
      ["Software Development Engineer II", software],
      ["Backend Software Engineer", backendOnly],
      ["Senior Backend Software Engineer, Payments", backendOnly],
      ["Platform Senior Engineer", platform],
      ["Platform Software Engineer", platform],
      ["Data Software Engineer", data],
      ["Backend Software Development Engineer", backendOnly],
      [
        "Senior Backend Software Developer",
        family("backend", "Senior Backend Developer"),
      ],
      ["Data Mid-Level Engineer", data],
    ])("still matches %s", (title, target) => {
      expect(roleFamily(title, [target])?.name).toBe(target.name);
    });

    it("allows the user's multi-word and domain terms as inserted words", () => {
      expect(
        roleFamily("Product Payments Manager", [product], ["Payments"])?.name,
      ).toBe("product");
      expect(
        roleFamily("Senior Data Platform Engineer", [data], ["platform"])?.name,
      ).toBe("data");
      expect(
        roleFamily(
          "Software Machine Learning Engineer",
          [software],
          ["machine learning"],
        )?.name,
      ).toBe("software");
      // A term the user chose still does not let a testing word through.
      expect(
        roleFamily("Software Test Engineer", [software], ["test"]),
      ).toBeUndefined();
    });

    it.each([
      ["Product Marketing Manager", product, "marketing"],
      ["Product Analytics Manager", product, "analytics"],
      ["Product Operations Manager", product, "operations"],
      ["Product Data Manager", product, "data"],
      ["Product Program Manager", product, "Program Management"],
      [
        "Customer Success Operations Manager",
        family("csm", "Customer Success Manager"),
        "operations",
      ],
      ["Software Security Engineer", software, "security"],
      ["Account Sales Executive", account, "sales"],
    ])(
      "does not let the user's term name a different function in %s",
      (title, target, term) => {
        expect(roleFamily(title, [target], [term])).toBeUndefined();
      },
    );

    it("leaves exact and contiguous matches alone", () => {
      expect(roleFamily("Data Engineer", [data])?.name).toBe("data");
      expect(roleFamily("Senior QA Data Engineer", [data])?.name).toBe("data");
      expect(roleFamily("Sales Account Executive", [account])?.name).toBe(
        "account",
      );
    });
  });

  it("prefers a contiguous match in a later family over a spaced one", () => {
    const python = {
      name: "python",
      titles: ["Python Developer"],
      synonyms: [],
      cv_variant: "python",
    };
    expect(
      roleFamily("Senior Backend Python Developer", [backend, python])?.name,
    ).toBe("python");
  });

  describe("singular and plural titles", () => {
    const family = (name: string, ...titles: string[]) => ({
      name,
      titles,
      synonyms: [],
      cv_variant: "default",
    });
    const solutions = family(
      "solutions",
      "Solutions Engineer",
      "Solutions Architect",
    );
    const implementation = family(
      "implementation",
      "Implementation Specialist",
    );

    it.each([
      ["Solution Engineer", solutions],
      ["Senior Solution Architect", solutions],
      ["Solution Architect - Berlin", solutions],
      ["Solutions Engineer", family("singular", "Solution Engineer")],
      ["Implementation Specialists", implementation],
      ["Senior Implementation Specialists (EMEA)", implementation],
      ["Lead Solution Engineer", solutions],
      ["Senior Solution Engineer II", solutions],
    ])("matches %s", (title, target) => {
      expect(roleFamily(title, [target])?.name).toBe(target.name);
    });

    it.each([
      ["Sales Engineer", solutions],
      ["Sale Engineer", family("sales", "Sales Engineer")],
      ["Solutions Software Engineer", solutions],
      ["Solution Software Engineer", solutions],
      ["Solution Sales Engineer", solutions],
      ["Solution QA Engineer", solutions],
      ["Solution Senior Engineer in Test", solutions],
      ["Systems Software Engineer", family("systems", "Systems Engineer")],
      ["Systems Software Engineer", family("system", "System Engineer")],
      ["System Engineer", family("systems", "Systems Engineer")],
      ["Systems Engineer", family("system", "System Engineer")],
      ["Operation Manager", family("operations", "Operations Manager")],
      ["Analytic Engineer", family("analytics", "Analytics Engineer")],
      ["Busines Analyst", family("business", "Business Analyst")],
      ["Product Development Engineers", family("product", "Product Engineer")],
    ])("does not match %s", (title, target) => {
      expect(roleFamily(title, [target])).toBeUndefined();
    });

    it("does not let a function word through in its singular form", () => {
      expect(
        roleFamily("Solution Sales Engineer", [solutions], ["sales"]),
      ).toBeUndefined();
      expect(
        roleFamily("Solution Operations Engineer", [solutions], ["operations"]),
      ).toBeUndefined();
      expect(
        roleFamily("Solution Payments Engineer", [solutions], ["Payments"])
          ?.name,
      ).toBe("solutions");
    });

    it("keeps the family an unfolded match chose", () => {
      const singular = family("singular", "Solution Engineer");
      const plural = family("plural", "Solutions Engineer");
      expect(roleFamily("Solutions Engineer", [singular, plural])?.name).toBe(
        "plural",
      );
      expect(roleFamily("Solution Engineer", [plural, singular])?.name).toBe(
        "singular",
      );
    });

    it("lets a plural term allow the development qualifier", () => {
      const plural = family("software", "Software Engineers");
      expect(roleFamily("Software Development Engineer", [plural])?.name).toBe(
        "software",
      );
      expect(
        roleFamily("Product Development Engineer", [
          family("product", "Product Engineers"),
        ]),
      ).toBeUndefined();
    });

    it("does not fold names that end in s", () => {
      expect(
        roleFamily("Senior Rails Engineer", [family("rail", "Rail Engineer")]),
      ).toBeUndefined();
      expect(
        roleFamily("Windows Engineer", [family("window", "Window Engineer")]),
      ).toBeUndefined();
    });

    it("folds again after the families array changes", () => {
      const families = [family("other", "Data Analyst")];
      expect(roleFamily("Solution Engineer", families)).toBeUndefined();
      expect(
        roleFamily("Solution Engineer", [...families, solutions])?.name,
      ).toBe("solutions");
    });

    it("folds only conservative plurals", () => {
      expect(singularWord("solutions")).toBe("solution");
      expect(singularWord("specialists")).toBe("specialist");
      for (const word of [
        "sales",
        "systems",
        "operations",
        "analytics",
        "business",
        "status",
        "analysis",
        "devops",
        "kubernetes",
        "rails",
        "windows",
        "ios",
        "aws",
      ])
        expect(singularWord(word)).toBe(word);
    });
  });

  it("reports a title exclusion conflict once per term", () => {
    expect(
      titleExclusionConflicts({
        role_families: [
          {
            name: "tam",
            titles: ["Technical Account Manager"],
            synonyms: ["Technical Account Manager", "Account Manager"],
            cv_variant: "default",
          },
        ],
        exclusions: { ...preferences.exclusions, titles: ["Manager"] },
      }),
    ).toEqual([
      'exclusions.titles "Manager" also excludes role family title "Technical Account Manager".',
      'exclusions.titles "Manager" also excludes role family synonym "Account Manager".',
    ]);
  });

  it("screens spaced matches in and still applies title exclusions", () => {
    const config = {
      profile: profiles,
      preferences: {
        ...preferences,
        ranking_terms: { stack: ["Python"], domain: [] },
        role_families: [backend],
        exclusions: {
          ...preferences.exclusions,
          titles: ["Manager", "Contractor"],
        },
      },
    };
    const gates = (title: string) =>
      screenJob({ ...job, title }, "Maintain the catalog.", config).map(
        (finding) => finding.gate,
      );
    expect(gates("Senior Backend Python Developer")).not.toContain(
      "FIT/no_role_family",
    );
    expect(gates("Backend Engineering Manager")).toContain("titles");
    const excluded = gates("Senior Backend Python Engineer, Contractor");
    expect(excluded).toContain("titles");
    expect(excluded).not.toContain("FIT/no_role_family");
  });
});
