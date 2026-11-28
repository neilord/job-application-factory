import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type PreferencesConfig,
  preferencesSchema,
  profileSchema,
} from "../src/config/index.js";
import { postingGeography } from "../src/geography/index.js";
import { inferWorkMode } from "../src/geography/work-mode.js";
import { screenJob } from "../src/prescreen/index.js";
import { rankJob } from "../src/rank/index.js";
import type { Job } from "../src/store/types.js";

function example(name: string): Record<string, unknown> {
  return parse(
    readFileSync(
      new URL(`../templates/${name}.example.yaml`, import.meta.url),
      "utf8",
    ),
  );
}

const authorized = { authorized: true, requires_sponsorship: false };
const profile = profileSchema.parse({
  ...example("profile"),
  location: { city: "Lisbon", country: "PT" },
  work_authorization: { PT: authorized, ES: authorized, DE: authorized },
});
// A Lisbon resident: onsite or hybrid near home, remote within Iberia.
const preferences: PreferencesConfig = {
  ...preferencesSchema.parse(example("preferences")),
  geographies: ["Lisbon"],
  remote_geographies: ["PT", "ES"],
  geography_mode: "require",
  work_modes: ["remote", "hybrid", "onsite"],
  ranking_weights: { geography: 2 },
  // park makes a missing authorization visible as a failed gate.
  screening: {
    ...preferencesSchema.parse(example("preferences")).screening,
    unknown_sponsorship: "park",
  },
};

const baseJob: Job = {
  id: 1,
  board_id: 1,
  ats: "greenhouse",
  ats_job_id: "example",
  company_norm: "example company",
  title: "Software Engineer",
  title_norm: "software engineer",
  fingerprint: '["example company","software engineer"]',
  url: "https://example.com/catalog",
  apply_url: null,
  location: null,
  work_mode: null,
  posted_at: null,
  first_seen_at: "2026-01-02T00:00:00.000Z",
  closed_at: null,
  score: 0,
  score_breakdown: {},
  status: "new",
};
const plain = "Maintain the catalog service for the example store.";
const now = new Date(baseJob.first_seen_at);

function screen(
  location: string,
  description = plain,
  work_mode: Job["work_mode"] = null,
  config: Pick<Parameters<typeof screenJob>[2], "profile"> = { profile },
) {
  return screenJob({ ...baseJob, location, work_mode }, description, {
    ...config,
    preferences,
  });
}

function geographyFails(
  location: string,
  description = plain,
  work_mode: Job["work_mode"] = null,
) {
  return screen(location, description, work_mode).some(
    ({ gate }) => gate === "geography",
  );
}

describe("work mode inferred from the description", () => {
  it.each([
    ["Join us! #LI-Remote #LI-BX1", "remote"],
    ["We are a 100% remote company with staff in 40 countries.", "remote"],
    ["We are a fully remote team.", "remote"],
    ["Fully Remote\nWe hire globally.", "remote"],
    ["You will thrive in our remote-first organization.", "remote"],
    ["As a remote-only company, we hire around the world.", "remote"],
    ["This role is remote within the EU.", "remote"],
    ["This position is fully remote.", "remote"],
    ["This is a remote position for candidates in Spain.", "remote"],
    ["You can work remotely from anywhere in Europe.", "remote"],
    [
      "Ability to thrive in a fully remote organization is essential.",
      "remote",
    ],
    ["We are a 100% remote company serving retail clients.", "remote"],
    ["This role is fully remote. No relocation required.", "remote"],
    ["Remote doesn't mean alone. We are a 100% remote company.", "remote"],
    ["No commute, fully remote.", "remote"],
    ["No matter where you live, this role is fully remote.", "remote"],
    [
      "Whether or not you have worked remotely before, this role is fully remote.",
      "remote",
    ],
    [
      "Work from home 5 days a week, with an optional office. #LI-Remote",
      "remote",
    ],
    ["Our team works from offices. #LI-Hybrid", "hybrid"],
    ["This is a hybrid role based out of our Example City office.", "hybrid"],
    ["* Hybrid role: office attendance is expected 3 days per week.", "hybrid"],
    ["Full-time onsite at our Example City office #LI-Onsite", "onsite"],
    ["You will work in our Example City office 3 days per week.", "hybrid"],
    ["Relocation to Example City required.", "onsite"],
    ["This is an on-site role.", "onsite"],
  ] as const)("reads %j as %s", (description, mode) => {
    expect(inferWorkMode(description)).toBe(mode);
  });

  it.each([
    ["no marker", "We are a distributed company with a flexible culture."],
    ["a culture word only", "We are remote-friendly and async."],
    [
      "office-first text that denies remote-only roles",
      "This role is based out of our Example City office. We are an office-first company and value in-person collaboration; we do not offer remote-only roles.",
    ],
    [
      "a denied remote position beside a remote tag",
      "Work in the office 3 days a week (this is not a remote position). #LI-Remote",
    ],
    ["no remote work", "No remote work is available for this role."],
    ["disagreeing tags", "#LI-Remote\n#LI-Hybrid"],
    [
      "a remote-first company with a hybrid role",
      "Example Co is a remote-first company, but projects may require onsite availability, making the role hybrid in practice.",
    ],
    [
      "remote and hybrid offered as options",
      "We offer both hybrid and fully remote working options.",
    ],
    [
      "a role that mixes disciplines",
      "This is a hybrid role at the intersection of engineering and data science.",
    ],
    ["a contracted denial", "We don't offer fully remote roles."],
    ["a can't denial", "We can't offer 100% remote work for this role."],
    ["a cannot denial", "We cannot offer fully remote employment."],
    ["an unable denial", "We are unable to hire fully remote employees."],
    [
      "a denial after the marker",
      "Fully remote applications will not be considered.",
    ],
    ["a no-fully-remote denial", "No fully remote applicants, please."],
    ["an isn't denial", "The position isn't 100% remote."],
    [
      "a remote tag beside an ineligibility statement",
      "Candidates are not eligible for remote work. #LI-Remote",
    ],
    [
      "the candidate's remote experience",
      "Experience working in a fully remote environment is a plus.",
    ],
    ["remote customers", "Our customers include fully remote companies."],
    ["remote users of a product", "We build tools for remote-first teams."],
    [
      "a remote-first company that requires relocation",
      "Remote-first company. Relocation to Example City required.",
    ],
    [
      "a remote-first company that requires office days",
      "We are a remote-first company. This role requires 3 days per week in our Example City office.",
    ],
  ])("infers nothing from %s", (_, description) => {
    expect(inferWorkMode(description)).toBeNull();
  });

  it("reads an office-first hybrid posting that denies remote-only roles as hybrid", () => {
    expect(
      inferWorkMode(
        "This is a hybrid role based out of our Example City office. We are an office-first company and value in-person collaboration; we do not offer remote-only roles.",
      ),
    ).toBe("hybrid");
  });

  it("uses an inferred remote mode when the feed gives none", () => {
    const remote = "We are a 100% remote company.";
    const relocating = {
      profile: {
        ...profile,
        availability: { ...profile.availability, willing_to_relocate: true },
      },
    };
    const fails = (location: string, description: string) =>
      screen(location, description, null, relocating).some(
        ({ gate }) => gate === "geography",
      );
    expect(fails("Spain", plain)).toBe(true);
    expect(fails("Spain", remote)).toBe(false);
    expect(fails("Germany", remote)).toBe(true);
    // Without relocation, a remote role in Spain hires Spanish residents.
    expect(geographyFails("Spain", remote)).toBe(true);
    expect(geographyFails("Portugal; Spain", remote)).toBe(false);
    expect(
      rankJob({ ...baseJob, location: "Spain" }, remote, preferences, now)
        .score,
    ).toBe(2);
    expect(
      screen("Germany", remote).find(({ gate }) => gate === "geography")
        ?.evidence,
    ).toContain("Work mode inferred from the description: remote.");
  });

  it("never overrides a work mode the ATS gave", () => {
    expect(geographyFails("Spain", "#LI-Remote", "onsite")).toBe(true);
    expect(
      rankJob(
        { ...baseJob, location: "Spain", work_mode: "onsite" },
        "#LI-Remote",
        preferences,
        now,
      ).score,
    ).toBe(0);
  });

  it("does not read a denied remote role as remote", () => {
    expect(
      geographyFails(
        "Spain",
        "We are a remote-first company. This is not a remote position.",
      ),
    ).toBe(true);
  });

  it("keeps an office job in another country closed when remote is denied", () => {
    // Madrid is outside the Lisbon resident's onsite preferences, but Spain is
    // on the remote list, so a misread remote mode would let it pass.
    expect(
      geographyFails(
        "Madrid, Spain",
        "Join our Madrid office team. We don't offer fully remote roles.",
      ),
    ).toBe(true);
    expect(
      geographyFails(
        "Madrid, Spain",
        "Experience working in a fully remote environment is a plus.",
      ),
    ).toBe(true);
  });
});

describe("mixed location lists", () => {
  const remoteText = "We are a 100% remote company.";

  it("lets an untagged segment inherit the posting's work mode", () => {
    const location = "UK | Remote | United Kingdom (Remote); EMEA";
    expect(geographyFails(location, plain, "remote")).toBe(false);
    expect(geographyFails(location, remoteText)).toBe(false);
    expect(geographyFails(location, plain)).toBe(true);
  });

  it("keeps a tagged segment's own work mode", () => {
    // Berlin is hybrid here, so a remote posting does not make it remote.
    expect(
      geographyFails(
        "Berlin (Hybrid); Remote - United States",
        plain,
        "remote",
      ),
    ).toBe(true);
    expect(
      geographyFails(
        "Madrid (Hybrid); Remote - United States",
        plain,
        "remote",
      ),
    ).toBe(true);
  });
});

describe("country-only locations with no work mode", () => {
  it.each([
    ["Portugal; Spain", true],
    ["Portugal", true],
    ["PT", true],
    ["Spain; Portugal", true],
    ["Portugal | Spain", true],
    ["Spain", false],
    ["Spain; Poland", false],
    ["Porto, Portugal", false],
    ["Madrid", false],
    ["Portugal (Hybrid)", false],
  ] as const)("Lisbon matches %s = %s", (location, matches) => {
    expect(geographyFails(location)).toBe(!matches);
  });

  it("needs an unknown work mode", () => {
    expect(geographyFails("Portugal; Spain", plain, "onsite")).toBe(true);
    expect(geographyFails("Portugal; Spain", plain, "hybrid")).toBe(true);
    expect(
      geographyFails("Portugal; Spain", "#LI-Onsite at the Example office"),
    ).toBe(true);
  });

  it("matches a country-qualified city preference", () => {
    const qualified = { ...preferences, geographies: ["Lisboa, PT"] };
    const match = (location: string) =>
      postingGeography({ location, work_mode: null }, qualified).matches;
    expect(match("Portugal; Spain")).toBe(true);
    expect(match("Spain")).toBe(false);
    expect(
      postingGeography({ location: "Portugal", work_mode: "onsite" }, qualified)
        .matches,
    ).toBe(false);
  });

  it("still checks authorization for the country", () => {
    const spainOnly = {
      ...profile,
      work_authorization: {
        ES: authorized,
        PT: { authorized: false, requires_sponsorship: true },
      },
    };
    expect(
      screen("Portugal", plain, null, { profile: spainOnly }),
    ).toMatchObject([{ gate: "authorization", result: "fail" }]);
  });
});

describe("work mode under the default queue mode", () => {
  const queue: PreferencesConfig = {
    ...preferences,
    screening: { ...preferences.screening, unknown_sponsorship: "queue" },
  };
  const spainOnly = {
    ...profile,
    work_authorization: {
      ES: authorized,
      PT: { authorized: false, requires_sponsorship: true },
    },
  };
  const queued = (
    location: string,
    description = plain,
    work_mode: Job["work_mode"] = null,
    candidate = profile,
  ) =>
    screenJob({ ...baseJob, location, work_mode }, description, {
      profile: candidate,
      preferences: queue,
    })
      .filter(({ result }) => result !== "pass")
      .map(({ gate, result }) => `${gate}:${result}`);

  it("still fails geography on an excluded work mode", () => {
    expect(queued("Portugal; Spain", plain, "onsite")).toEqual([
      "geography:fail",
    ]);
  });

  it("queues a country that needs sponsorship and parks on posting text", () => {
    expect(queued("Portugal", plain, null, spainOnly)).toEqual([
      "screening/unknown_sponsorship:flag",
    ]);
    expect(
      queued(
        "Portugal",
        "You must already have the right to work in Portugal.",
        null,
        spainOnly,
      ),
    ).toEqual(["authorization:fail"]);
  });
});
