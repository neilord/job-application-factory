import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type PreferencesConfig,
  preferencesSchema,
  profileSchema,
} from "../src/config/index.js";
import { postingGeography } from "../src/geography/index.js";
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

const europe =
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE NO IS LI".split(
    " ",
  );
const authorized = { authorized: true, requires_sponsorship: false };
// Alex Example lives in Lisbon, may work anywhere in the EU and EEA, and will
// not relocate.
const profile = profileSchema.parse({
  ...example("profile"),
  location: { city: "Lisbon", country: "PT" },
  work_authorization: Object.fromEntries(
    europe.map((code) => [code, authorized]),
  ),
});
const relocating = {
  ...profile,
  availability: { ...profile.availability, willing_to_relocate: true },
};
const preferences: PreferencesConfig = {
  ...preferencesSchema.parse(example("preferences")),
  geographies: ["Lisbon"],
  remote_geographies: europe,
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
const remoteFirst = "We are a remote-first team.";
const now = new Date(baseJob.first_seen_at);

function screen(
  job: Partial<Job>,
  description = plain,
  candidate: typeof profile = profile,
) {
  return screenJob({ ...baseJob, ...job }, description, {
    profile: candidate,
    preferences,
  });
}

function gates(job: Partial<Job>, description = plain, candidate = profile) {
  return screen(job, description, candidate)
    .filter(({ result }) => result !== "pass")
    .map(({ gate }) => gate);
}

describe("remote roles scoped to countries", () => {
  it.each([
    ["Remote, Poland", null],
    ["Remote, Germany", null],
    ["Germany (Remote)", null],
    ["Spain", remoteFirst],
    ["Poland; Spain", remoteFirst],
    ["Greece; Spain", remoteFirst],
    ["Remote, Poland; Turkey", null],
  ] as const)(
    "fails geography for %s for a Lisbon resident",
    (location, text) => {
      expect(gates({ location }, text ?? plain)).toEqual(["geography"]);
    },
  );

  it.each([
    "Remote - Europe",
    "Remote, EMEA",
    "Remote (EU)",
    "Remote, Portugal; Remote, Spain",
    "Remote - Iberia",
  ])("still passes %s", (location) => {
    expect(gates({ location })).toEqual([]);
  });

  it.each(["Remote - Worldwide", "Remote", "Remote, Anywhere"])(
    "leaves unrestricted remote %s unchanged",
    (location) => {
      const anywhere = {
        ...preferences,
        remote_geographies: [...europe, "anywhere"],
      };
      const job = { location, work_mode: "remote" as const };
      expect(postingGeography(job, anywhere, { country: "PT" })).toEqual(
        postingGeography(job, anywhere),
      );
      expect(
        screenJob({ ...baseJob, ...job }, plain, {
          profile,
          preferences: anywhere,
        }),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
    },
  );

  it("still passes a country-only list that names Portugal", () => {
    expect(gates({ location: "Portugal; Spain" })).toEqual([]);
    expect(gates({ location: "Portugal; Spain" }, remoteFirst)).toEqual([]);
  });

  it("keeps the old behavior for a candidate willing to relocate", () => {
    for (const location of ["Remote, Poland", "Germany (Remote)"])
      expect(gates({ location }, plain, relocating)).toEqual([]);
    expect(gates({ location: "Spain" }, remoteFirst, relocating)).toEqual([]);
  });

  it("checks authorization for the residence country", () => {
    const remote = { location: "United Kingdom (Remote); EMEA" };
    const geography = (candidate?: { country: string }) =>
      postingGeography(
        { ...remote, work_mode: "remote" },
        preferences,
        candidate,
      );
    // The EMEA segment matches because the candidate lives inside it, and the
    // candidate works from there, so only PT authorization counts.
    expect(geography({ country: "PT" })).toMatchObject({
      matches: true,
      countries: ["PT"],
    });
    // Without a known residence, any EMEA country counts as before.
    expect(geography().countries).toContain("GB");
    const spainOnly = {
      ...profile,
      work_authorization: {
        ES: authorized,
        PT: { authorized: false, requires_sponsorship: true },
      },
    };
    expect(gates({ ...remote, work_mode: "remote" }, plain, spainOnly)).toEqual(
      ["authorization"],
    );
  });

  it("drops the ranking signal only when the residence is known", () => {
    const job = { ...baseJob, location: "Remote, Poland" };
    expect(rankJob(job, plain, preferences, now).score).toBe(2);
    expect(rankJob(job, plain, preferences, now, { country: "PT" }).score).toBe(
      0,
    );
    expect(
      rankJob(job, plain, preferences, now, {
        country: "PT",
        willing_to_relocate: true,
      }).score,
    ).toBe(2);
  });
});

describe("remote residency in titles", () => {
  it.each([
    "Software Engineer | Germany | Remote",
    "Software Engineer | UK | Remote",
    "Software Engineer | Remote | Sweden",
  ])("fails residency for %s", (title) => {
    expect(
      screen({ title, location: "Germany (Remote); EMEA" }, remoteFirst),
    ).toContainEqual({
      gate: "residency",
      result: "fail",
      evidence: `Title limits the remote role to: ${title}`,
    });
  });

  it.each([
    "Software Engineer | Portugal | Remote",
    "Software Engineer | EMEA | Remote",
    "Software Engineer | Remote",
    "Software Engineer - Germany",
  ])("passes %s", (title) => {
    expect(gates({ title, location: "Remote - Europe" })).toEqual([]);
  });

  it("allows a scoped title for a candidate willing to relocate", () => {
    expect(
      gates(
        {
          title: "Software Engineer | Germany | Remote",
          location: "Remote - Europe",
        },
        plain,
        relocating,
      ),
    ).toEqual([]);
  });
});

describe("residency lists in descriptions", () => {
  const ukRemote =
    "This is a remote opportunity and we would be interested in applications from the UK, Ireland, Spain and Germany.";
  const looking =
    "We are looking for candidates in the UK, Ireland, Spain, Germany or Sweden.";

  it.each([
    ["United Kingdom (Remote); EMEA", ukRemote],
    ["Republic of Ireland (Remote); EMEA", looking],
  ])("fails residency for %s with the clause as evidence", (location, text) => {
    const findings = screen({ location, work_mode: "remote" }, text);
    expect(findings).toEqual([
      { gate: "residency", result: "fail", evidence: text },
    ]);
  });

  it.each([
    "We are looking for candidates based in Germany, Austria and Switzerland.",
    "We are looking for candidates located in Spain or Italy.",
    "We welcome applications from Poland, Czechia, Slovakia or Hungary.",
    "This role is open to candidates in Canada, Mexico.",
    "You must be based in Germany or Austria.",
    "Candidates must reside in North America.",
    "This role is open to residents of Ireland.",
    "We would be interested in applicants located in Spain, Sweden, UK, Ireland or Germany.",
    "Applications from Germany or Austria only.",
    "Applications are only accepted from Canada.",
  ])("fails residency for %s", (text) => {
    expect(gates({ location: "Remote - Europe" }, text)).toEqual(["residency"]);
  });

  it.each([
    "We are looking for candidates based in Spain, Portugal and Italy.",
    "We welcome applications from the EU or Switzerland.",
    "This role is open to candidates in Iberia.",
    "Candidates must reside in the EU.",
    "This role is open to residents of Lisbon or Madrid.",
    "We help customers in 40 countries.",
    "Applications from all backgrounds are welcome.",
    "Applications from Portugal or Spain only.",
    "We welcome applications from everyone regardless of race, nationality or origin.",
    "We welcome candidates with different backgrounds and transferable experience.",
    "We are looking for candidates in IT or Finance.",
    "The base salary range for this role is currently for residents of the EU, applicable in the specified country only.",
    "Export controls apply to individuals who are located in or are nationals of the following sanctioned countries: Belarus, Cuba or Iran.",
    "Unfortunately we can't consider candidates in Germany or the UK.",
    "We are not able to accept applications from the UK or Switzerland.",
    "We are unable to hire candidates located in Germany.",
  ])("passes %s", (text) => {
    expect(gates({ location: "Remote - Europe" }, text)).toEqual([]);
  });

  it("allows a residency list for a candidate willing to relocate", () => {
    expect(gates({ location: "Remote - Europe" }, looking, relocating)).toEqual(
      [],
    );
    expect(
      gates(
        { location: "Remote - Europe" },
        "We are looking for candidates currently based in Germany.",
        relocating,
      ),
    ).toEqual(["residency"]);
    expect(
      gates(
        { location: "Remote - Europe" },
        "We are currently looking for candidates in the UK.",
        relocating,
      ),
    ).toEqual([]);
  });

  it.each([
    "We accept applications from candidates in the UK and Switzerland.",
    "We welcome applications from applicants based in Germany or Austria.",
  ])("reads the places after the people in %s", (text) => {
    expect(gates({ location: "Remote - Europe" }, text)).toEqual(["residency"]);
  });

  it.each([
    "We accept applications from candidates based in Portugal or Spain.",
    "We accept applications from candidates of all backgrounds.",
  ])("passes %s", (text) => {
    expect(gates({ location: "Remote - Europe" }, text)).toEqual([]);
  });

  it("applies a currently after the people to a relocating candidate", () => {
    expect(
      gates(
        { location: "Remote - Europe" },
        "We accept applications from candidates currently based in Germany.",
        relocating,
      ),
    ).toEqual(["residency"]);
  });

  it.each([
    [
      "Lisbon, Portugal",
      "hybrid",
      "We are hiring engineers in Berlin and Munich for other teams too.",
    ],
    [
      "Lisbon, Portugal",
      "hybrid",
      "We are looking for candidates in Berlin and Munich for other teams.",
    ],
    [
      "Remote - Europe",
      null,
      "We help companies hiring talent in Germany and the UK.",
    ],
    [
      "Remote - Europe",
      null,
      "We are hiring engineers in Berlin and London to join our distributed team across Europe.",
    ],
    [
      "Remote, Portugal; Remote, Spain",
      null,
      "We are looking for candidates in Spain.",
    ],
  ] as const)(
    "ignores company copy for %s (%s): %s",
    (location, work_mode, text) => {
      expect(gates({ location, work_mode }, text)).toEqual([]);
    },
  );

  it("reads a list on a posting with no known work mode", () => {
    expect(
      gates(
        { location: "EMEA" },
        "We are looking for candidates in the UK or Germany.",
      ),
    ).toContain("residency");
  });

  it.each([
    "You must be based in Germany or Austria.",
    "You must be based in Germany.",
    "Candidates must reside in Germany.",
    "This role is open to residents of the Netherlands.",
  ])("allows %s for a candidate willing to relocate", (text) => {
    expect(gates({ location: "Remote - Europe" }, text, relocating)).toEqual(
      [],
    );
  });

  it("keeps a currently residence for a candidate willing to relocate", () => {
    expect(
      gates(
        { location: "Remote - Europe" },
        "You must currently be based in Germany.",
        relocating,
      ),
    ).toEqual(["residency"]);
  });

  it("keeps bare country codes after explicit residency wording", () => {
    expect(
      gates({ location: "Remote - Europe" }, "Applicants must reside in CA."),
    ).toEqual(["residency"]);
  });
});

describe("remote residency under the default queue mode", () => {
  const queue: PreferencesConfig = {
    ...preferences,
    screening: { ...preferences.screening, unknown_sponsorship: "queue" },
  };
  const queued = (
    job: Partial<Job>,
    description = plain,
    candidate = profile,
  ) =>
    screenJob({ ...baseJob, ...job }, description, {
      profile: candidate,
      preferences: queue,
    })
      .filter(({ result }) => result !== "pass")
      .map(({ gate, result }) => `${gate}:${result}`);

  it.each(["Remote, Poland", "Germany (Remote)", "Remote, Poland; Turkey"])(
    "still fails geography for %s for a Lisbon resident",
    (location) => {
      expect(queued({ location })).toEqual(["geography:fail"]);
    },
  );

  it("still fails explicit residency wording", () => {
    expect(
      queued({ location: "Remote - Europe" }, "Applicants must reside in CA."),
    ).toEqual(["residency:fail"]);
  });

  it("queues the residence country instead of parking it", () => {
    const spainOnly = {
      ...profile,
      work_authorization: {
        ES: authorized,
        PT: { authorized: false, requires_sponsorship: true },
      },
    };
    const job = {
      location: "United Kingdom (Remote); EMEA",
      work_mode: "remote" as const,
    };
    const findings = screenJob({ ...baseJob, ...job }, plain, {
      profile: spainOnly,
      preferences: queue,
    });
    // The residence country, not the posting's GB segment, is the one named.
    expect(findings).toEqual([
      {
        gate: "screening/unknown_sponsorship",
        result: "flag",
        evidence: expect.stringMatching(/\bin PT\b/u),
      },
    ]);
    expect(queued(job, "We do not sponsor visas.", spainOnly)).toEqual([
      "sponsorship:fail",
    ]);
  });
});
