import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type PreferencesConfig,
  preferencesSchema,
  profileSchema,
} from "../src/config/index.js";
import { citiesByCountry } from "../src/geography/cities.js";
import { isCountryCode } from "../src/geography/countries.js";
import { locationCountries, matchesGeography } from "../src/geography/index.js";
import { regionAliases } from "../src/geography/regions.js";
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

const defaults = preferencesSchema.parse(example("preferences"));
const authorized = { authorized: true, requires_sponsorship: false };
// Willing to relocate, so these cases test preferences and authorization
// without the residence rule for scoped remote roles (tested separately).
const profile = profileSchema.parse({
  ...example("profile"),
  work_authorization: { PT: authorized, ES: authorized },
  availability: {
    ...(example("profile").availability as object),
    willing_to_relocate: true,
  },
});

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
const description = "Maintain the catalog.";
const now = new Date(baseJob.first_seen_at);

function geographyScore(
  location: string,
  preferences: Partial<PreferencesConfig>,
  work_mode: Job["work_mode"] = null,
) {
  return rankJob(
    { ...baseJob, location, work_mode },
    description,
    { ...defaults, ...preferences, ranking_weights: { geography: 2 } },
    now,
  ).score;
}

describe("geography configuration", () => {
  it("defaults the new fields in existing preferences", () => {
    const legacy = example("preferences");
    delete legacy.geography_aliases;
    delete legacy.remote_geographies;
    expect(preferencesSchema.parse(legacy)).toMatchObject({
      geography_aliases: {},
      remote_geographies: null,
    });
  });

  it.each(["UK", "EU", "AN", "XX", "pt", "Portugal"])(
    "rejects %s as a configured alias code",
    (code) => {
      expect(
        preferencesSchema.safeParse({
          ...defaults,
          geography_aliases: { "Example Place": [code] },
        }).success,
      ).toBe(false);
    },
  );

  it("accepts current ISO codes and both remote list settings", () => {
    const geography_aliases = {
      "Bay Area": ["US"],
      Lisbon: ["PT"],
      "Example Place": ["AX"],
    };
    for (const remote_geographies of [[], ["Iberia", "anywhere"]]) {
      const preferences = preferencesSchema.parse({
        ...defaults,
        geography_aliases,
        remote_geographies,
      });
      expect(preferences).toMatchObject({
        geography_aliases,
        remote_geographies,
      });
    }
  });
});

describe("geography aliases and cities", () => {
  it.each([
    ["Atlanta, Georgia", ["US"]],
    ["Atlanta, GA", ["US"]],
    ["Atlanta GA", ["US"]],
    ["Georgia, United States", ["US"]],
    ["Georgia, US", ["US"]],
    ["Tbilisi, Georgia", ["GE"]],
    ["Georgia", ["GE"]],
    ["Nashville, Tennessee, United States; Atlanta, Georgia", ["US"]],
    ["Atlanta, Georgia; Tbilisi, Georgia", ["US", "GE"]],
  ])("resolves ambiguous Georgia locations in %s", (location, countries) => {
    expect(locationCountries(location)).toEqual(countries);
  });

  it.each(["agent", "off"] as const)(
    "requires US geography with fit review %s",
    (fit_review) => {
      const config = {
        profile: { ...profile, work_authorization: { US: authorized } },
        preferences: {
          ...defaults,
          geographies: ["US"],
          geography_mode: "require" as const,
          screening: { ...defaults.screening, fit_review },
        },
      };
      const screen = (location: string) =>
        screenJob({ ...baseJob, location }, description, config);
      expect(screen("Atlanta, Georgia")).toMatchObject([
        { gate: "eligibility", result: "pass" },
      ]);
      expect(screen("Tbilisi, Georgia")).toContainEqual({
        gate: "geography",
        result: "fail",
        evidence: expect.any(String),
      });
    },
  );

  it.each(
    regionAliases.flatMap(({ names, countries }) =>
      names.map((name) => ({ name, countries })),
    ),
  )("resolves $name in preferences and postings", ({ name, countries }) => {
    expect(locationCountries(`Remote - ${name} region`)).toEqual(countries);
    expect(countries.every(isCountryCode)).toBe(true);
    expect(countries).not.toContain("AQ");
    for (const country of countries) {
      expect(matchesGeography(country, name)).toBe(true);
      expect(matchesGeography(`Remote - ${name}`, country)).toBe(true);
      expect(
        geographyScore(country, { remote_geographies: [name] }, "remote"),
      ).toBe(2);
    }
    expect(geographyScore("AQ", { geographies: [name] })).toBe(0);
  });

  it.each([
    ["DACH", ["DE", "AT", "CH"]],
    ["Benelux", ["BE", "NL", "LU"]],
    ["Nordics", ["DK", "FI", "IS", "NO", "SE"]],
    ["Baltics", ["EE", "LV", "LT"]],
    ["Iberia", ["ES", "PT"]],
    ["UK and Ireland", ["GB", "IE"]],
    ["North America", ["US", "CA"]],
  ] as const)("uses the specified membership for %s", (alias, codes) => {
    expect(locationCountries(alias)).toEqual(codes);
  });

  it("lets configured aliases extend and override built-ins across spellings", () => {
    const geography_aliases = {
      LATAM: ["MX"],
      "Bay Area": ["US"],
      Lisbon: ["ES"],
    };
    expect(
      locationCountries("Remote - Latin America", geography_aliases),
    ).toEqual(["MX"]);
    expect(locationCountries("Lisbon", geography_aliases)).toEqual(["ES"]);
    expect(locationCountries("Lisbon, Portugal", geography_aliases)).toEqual([
      "ES",
    ]);
    expect(
      geographyScore("Brazil", {
        geography_aliases,
        geographies: ["Latin America"],
      }),
    ).toBe(0);
    expect(
      geographyScore("Mexico", {
        geography_aliases,
        geographies: ["Latin America"],
      }),
    ).toBe(2);
    expect(
      geographyScore("Remote - Bay Area", {
        geography_aliases,
        remote_geographies: ["US"],
      }),
    ).toBe(2);
    expect(
      geographyScore("United States", {
        geography_aliases,
        geographies: ["Bay Area"],
      }),
    ).toBe(2);
  });

  it("keeps aliases with state and country qualifiers in postings and preferences", () => {
    const geography_aliases = { "Bay Area": ["US"] };
    expect(locationCountries("Bay Area, CA", geography_aliases)).toEqual([
      "US",
    ]);
    expect(locationCountries("Iberia, Portugal")).toEqual(["ES", "PT"]);
    expect(
      geographyScore("Remote - Bay Area, CA", {
        geography_aliases,
        remote_geographies: ["US"],
      }),
    ).toBe(2);
    expect(
      geographyScore("United States", {
        geography_aliases,
        geographies: ["Bay Area, CA"],
      }),
    ).toBe(2);
  });

  it.each([
    // Country results captured from main before phase 2 (5733cbe).
    "Springfield, IL",
    "Boise, ID",
    "San Jose, CA",
    "Mobile, AL",
    "Wilmington, DE",
    "Dublin, CA",
    "Athens, GA",
    "Rome, GA",
    "Paris, TN",
    "Moscow, ID",
    "Berlin, MD",
    "Boston, MA",
    "New York, NY",
    "Washington, DC",
    "Seattle, WA",
  ])("matches pre-phase-2 main's US country for %s", (location) => {
    expect(locationCountries(location)).toEqual(["US"]);
  });

  it.each([
    ["Paris, France", ["FR"]],
    ["Dublin, Ireland", ["IE"]],
    ["Toronto, ON", ["CA"]],
    ["Ottawa, ON, CA", ["CA"]],
    ["Amsterdam, NL", ["NL"]],
    ["Tel Aviv, IL", ["IL"]],
    ["Jakarta, ID", ["ID"]],
    ["Germany or Austria", ["DE", "AT"]],
    ["Spain and Portugal", ["ES", "PT"]],
    ["Berlin or Vienna", ["DE", "AT"]],
    ["Berlin, Germany or Vienna, Austria", ["DE", "AT"]],
    ["Bosnia and Herzegovina and Trinidad and Tobago", ["BA", "TT"]],
    ["Remote - Trinidad and Tobago or Germany", ["TT", "DE"]],
  ] as const)(
    "resolves country qualifiers and all named alternatives in %s",
    (name, codes) => {
      expect(locationCountries(name)).toEqual(codes);
    },
  );

  it("matches UN M49 Europe and lets the user override its membership", () => {
    const countries = locationCountries("Remote - Europe");
    expect(countries).toHaveLength(51);
    expect(countries).toEqual(
      expect.arrayContaining(["GB", "CH", "NO", "UA", "AX", "RU"]),
    );
    expect(countries).not.toContain("CY");
    expect(countries).not.toContain("US");
    expect(
      geographyScore("Remote - Europe", { remote_geographies: ["NO"] }),
    ).toBe(2);
    expect(locationCountries("Remote - Europe", { Europe: ["GB"] })).toEqual([
      "GB",
    ]);
  });

  it.each([
    ["Lisbon", ["PT"]],
    ["Lisboa", ["PT"]],
    ["Paris", ["FR"]],
    ["Paris, TX", ["US"]],
    ["Berlin, DE", ["DE"]],
    ["Remote - Sao Paulo", ["BR"]],
    ["Copenhagen (Hybrid)", ["DK"]],
    ["Montreal; Singapore; Nairobi", ["CA", "SG", "KE"]],
    ["Cambridge", []],
    ["Santiago", []],
    ["San José", []],
    ["Valencia", []],
    ["Example City", []],
  ] as const)("resolves the country of %s", (name, codes) => {
    expect(locationCountries(name)).toEqual(codes);
  });

  it("can resolve each city table name to its own valid ISO code", () => {
    for (const [code, names] of Object.entries(citiesByCountry)) {
      expect(isCountryCode(code)).toBe(true);
      for (const city of names.split(/[|=]/u)) {
        expect(locationCountries(city), city).toEqual([code]);
      }
    }
  });

  it("keeps onsite city choices specific and converts remote ones to countries", () => {
    expect(geographyScore("Porto", { geographies: ["Lisbon"] }, "onsite")).toBe(
      0,
    );
    expect(
      geographyScore("Lisbon, Portugal", { geographies: ["Lisbon"] }, "onsite"),
    ).toBe(2);
    expect(
      geographyScore("Porto", { remote_geographies: ["Lisbon"] }, "remote"),
    ).toBe(2);
    expect(
      geographyScore("Paris, TX", { geographies: ["Paris"] }, "onsite"),
    ).toBe(0);
  });
});

describe.each(["rank", "require"] as const)(
  "geography mode %s",
  (geography_mode) => {
    it.each([
      ["Madrid, Spain", "remote", ["ES"], true],
      ["Madrid, Spain", "hybrid", ["ES"], false],
      ["Madrid, Spain", "onsite", ["ES"], false],
      ["Lisbon", "onsite", [], true],
      ["Lisbon", "hybrid", ["ES"], true],
      ["Lisbon", "remote", ["ES"], false],
      ["Madrid, Spain", "remote", null, false],
      ["Lisbon", "remote", null, true],
      ["Remote - Spain", null, ["ES"], true],
      ["Remote Spain", "hybrid", ["ES"], true],
      ["Madrid (Remote)", null, ["ES"], true],
      ["Remote - Iberia", "remote", ["PT"], true],
      ["Remote; Madrid, Spain", "remote", ["anywhere"], true],
      ["Remote - EMEA", "remote", ["ES"], true],
      ["TBD", "remote", ["anywhere", "ES"], false],
      ["Remote", null, ["anywhere"], true],
      ["Anywhere", null, ["anywhere"], true],
      ["Worldwide", "remote", ["anywhere"], true],
      ["Remote - Worldwide", "remote", ["ES"], false],
      ["Remote - Worldwide", "remote", null, false],
      ["Remote - Worldwide", "remote", [], false],
      ["Madrid, Spain", "remote", [], false],
    ] as const)(
      "matches %s (%s, remote choices %j) = %s",
      (location, work_mode, remote, matches) => {
        const job = { ...baseJob, location, work_mode };
        const preferences: PreferencesConfig = {
          ...defaults,
          work_modes: ["onsite", "hybrid", "remote"],
          geographies: ["PT"],
          remote_geographies: remote && [...remote],
          geography_mode,
          ranking_weights: { geography: 2 },
        };
        const findings = screenJob(job, description, { profile, preferences });
        const passes = matches || geography_mode === "rank";
        expect(findings).toMatchObject([
          passes
            ? { gate: "eligibility", result: "pass" }
            : { gate: "geography", result: "fail" },
        ]);
        expect(rankJob(job, description, preferences, now).score).toBe(
          matches ? 2 : 0,
        );
      },
    );
  },
);

describe("authorization and remote scope", () => {
  // park makes a missing authorization visible as a failed gate.
  const preferences: PreferencesConfig = {
    ...defaults,
    geography_mode: "require",
    remote_geographies: ["ES", "anywhere"],
    screening: { ...defaults.screening, unknown_sponsorship: "park" },
  };
  const portugalOnly = {
    ...profile,
    work_authorization: {
      PT: authorized,
      ES: { authorized: false, requires_sponsorship: true },
    },
  };

  it.each(["rank", "require"] as const)(
    "matches and authorizes mixed segments in %s mode",
    (geography_mode) => {
      const job = {
        ...baseJob,
        location: "Berlin, Germany (Hybrid); Remote",
        work_mode: "remote" as const,
      };
      const mode = {
        ...preferences,
        geography_mode,
        geographies: ["Berlin"],
        remote_geographies: [],
      };
      const germany = { ...profile, work_authorization: { DE: authorized } };
      expect(
        screenJob(job, description, { profile: germany, preferences: mode }),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
      expect(geographyScore(job.location, mode, job.work_mode)).toBe(2);
      expect(
        screenJob(job, description, { profile, preferences: mode }),
      ).toMatchObject([{ gate: "authorization", result: "fail" }]);
      const anywhere = {
        ...mode,
        geographies: ["PT"],
        remote_geographies: ["anywhere"],
      };
      expect(
        screenJob(job, description, { profile, preferences: anywhere }),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
      expect(geographyScore(job.location, anywhere, job.work_mode)).toBe(2);
      const noMatch = {
        ...mode,
        geographies: ["PT"],
        remote_geographies: ["DE"],
      };
      expect(geographyScore(job.location, noMatch, job.work_mode)).toBe(0);
      if (geography_mode === "require") {
        expect(
          screenJob(job, description, {
            profile: germany,
            preferences: noMatch,
          }),
        ).toMatchObject([{ gate: "geography", result: "fail" }]);
      }
      // An unlabeled segment inherits the remote posting's work mode, so
      // Berlin is checked against the remote list rather than as an office.
      const untagged = "Berlin, Germany; Remote";
      expect(geographyScore(untagged, mode, "remote")).toBe(0);
      expect(
        geographyScore(
          untagged,
          { ...mode, remote_geographies: ["DE"] },
          "remote",
        ),
      ).toBe(2);
      expect(geographyScore(untagged, mode, null)).toBe(2);
    },
  );

  it("checks authorization against the matching segment of a mixed scoped posting", () => {
    const job = {
      ...baseJob,
      location: "Berlin, Germany; Remote - Spain",
      work_mode: "hybrid" as const,
    };
    const selected = {
      ...preferences,
      geographies: ["PT"],
      remote_geographies: ["ES"],
    };
    expect(
      screenJob(job, description, {
        profile: { ...profile, work_authorization: { DE: authorized } },
        preferences: selected,
      }),
    ).toMatchObject([{ gate: "authorization", result: "fail" }]);
    expect(
      screenJob(job, description, { profile, preferences: selected }),
    ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
    expect(geographyScore(job.location, selected, job.work_mode)).toBe(2);
  });

  it.each(["Germany or Austria", "Berlin or Vienna"])(
    "matches and authorizes the second remote alternative in %s",
    (location) => {
      const job = { ...baseJob, location: `Remote - ${location}` };
      const selected = { ...preferences, remote_geographies: ["AT"] };
      const austria = { ...profile, work_authorization: { AT: authorized } };
      expect(
        screenJob(job, description, {
          profile: austria,
          preferences: selected,
        }),
      ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
      expect(geographyScore(job.location, selected)).toBe(2);
      expect(
        geographyScore("Remote - Portugal", {
          remote_geographies: ["Spain and Portugal"],
        }),
      ).toBe(2);
    },
  );

  it("checks country authorization independently of remote preferences", () => {
    const job = {
      ...baseJob,
      location: "Madrid, Spain",
      work_mode: "remote" as const,
    };
    expect(
      screenJob(job, description, { profile: portugalOnly, preferences }),
    ).toMatchObject([{ gate: "authorization", result: "fail" }]);
    expect(
      screenJob({ ...job, location: "Remote - Iberia" }, description, {
        profile: portugalOnly,
        preferences,
      }),
    ).toMatchObject([{ gate: "eligibility", result: "pass" }]);
  });

  it("skips location authorization for worldwide work and still checks explicit rules", () => {
    const job = {
      ...baseJob,
      location: "Remote - Worldwide",
      work_mode: "remote" as const,
    };
    const config = { profile: portugalOnly, preferences };
    expect(screenJob(job, description, config)).toMatchObject([
      { gate: "eligibility", result: "pass" },
    ]);
    expect(
      screenJob(job, "You must be authorized to work in Spain.", config),
    ).toMatchObject([{ gate: "authorization", result: "fail" }]);
  });
});
