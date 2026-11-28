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
const profile = profileSchema.parse({
  ...example("profile"),
  work_authorization: { PT: authorized, ES: authorized },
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
    { ...defaults, ranking_weights: { geography: 2 }, ...preferences },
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
      "PT",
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
      for (const city of names.split("|")) {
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
      ["Remote; Madrid, Spain", "remote", ["anywhere"], false],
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
  const preferences: PreferencesConfig = {
    ...defaults,
    geography_mode: "require",
    remote_geographies: ["ES", "anywhere"],
  };
  const portugalOnly = {
    ...profile,
    work_authorization: {
      PT: authorized,
      ES: { authorized: false, requires_sponsorship: true },
    },
  };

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
