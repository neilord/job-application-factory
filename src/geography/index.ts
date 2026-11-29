import type { PreferencesConfig } from "../config/schema.js";
import { normalizeIdentity } from "../store/identity.js";
import type { Job } from "../store/types.js";
import { citiesByCountry } from "./cities.js";
import { countryCode, leadingCountry } from "./countries.js";
import { regionAliases } from "./regions.js";

type Aliases = Readonly<Record<string, readonly string[]>>;
type GeographyPreferences = Pick<
  PreferencesConfig,
  "geographies" | "remote_geographies"
> & { geography_aliases: Aliases };

function placeKey(value: string): string {
  return normalizeIdentity(value)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s*&\s*/gu, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const regionNames = new Map(
  regionAliases.flatMap(({ names }) =>
    names.map((name) => [placeKey(name), placeKey(names[0])] as const),
  ),
);
const builtInAliases = new Map(
  regionAliases.map(({ names, countries }) => [placeKey(names[0]), countries]),
);
const cityGroups = Object.entries(citiesByCountry).flatMap(([code, cities]) =>
  cities
    .split("|")
    .map((city) => ({ code, keys: city.split("=").map(placeKey) })),
);
const cityCountries = new Map(
  cityGroups.flatMap(({ code, keys }) => keys.map((key) => [key, code])),
);
// Every name of a city, keyed by each of its alternate names.
const cityNames = new Map(
  cityGroups.flatMap(({ keys }) => keys.map((key) => [key, keys])),
);
const usStates = new Set(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  ),
);
const canadianProvinces = new Set(
  "AB BC MB NB NL NS NT NU ON PE QC SK YT".split(" "),
);

function aliasKey(value: string): string {
  const key = placeKey(value);
  return regionNames.get(key) ?? key;
}

function configuredAliases(aliases: Aliases) {
  return new Map([
    ...builtInAliases,
    ...Object.entries(aliases).map(
      ([name, codes]) => [aliasKey(name), codes] as const,
    ),
  ]);
}

type ResolvedAliases = ReturnType<typeof configuredAliases>;

function countryOrAlias(place: string, aliases: ResolvedAliases) {
  const country = countryCode(place);
  return country ? [country] : namedAlias(place, aliases);
}

function namedAlias(place: string, aliases: ResolvedAliases) {
  return (
    aliases.get(aliasKey(place)) ??
    aliases.get(aliasKey(place.replace(/\s+region$/iu, "")))
  );
}

const workModeLabel = /^(?:remote|hybrid|on[- ]?site)$/iu;
const worldwide =
  /^(?:worldwide|global(?:ly)?|anywhere(?: in the world)?|work from anywhere)$/iu;

function locationScope(location: string): string {
  return location
    .trim()
    .replace(
      /^(?:remote|hybrid|on[- ]?site)(?:\s*[-–—,:]\s*|\s+(?:in\s+)?|(?=\())/iu,
      "",
    )
    .replace(
      /\s*(?:[-–—,]\s*|\(\s*|\s+)(?:remote|hybrid|on[- ]?site)\)?$/iu,
      "",
    )
    .replace(/^\(\s*(.*)\s*\)$/u, "$1")
    .trim();
}

function remoteLocation(location: string): boolean {
  return /\bremote\b/iu.test(location);
}

export function unrestrictedRemote(
  location: string,
  workMode: Job["work_mode"],
): boolean {
  if (/^remote$/iu.test(location.trim())) return true;
  const scope = locationScope(location);
  return (
    worldwide.test(scope) &&
    (workMode === "remote" ||
      remoteLocation(location) ||
      (workMode === null && scope === location.trim()))
  );
}

function scopeParts(scope: string) {
  return scope.replace(/\s*\(([^()]*)\)\s*$/u, ", $1").split(/\s*,\s*/u);
}

const subdivisionCode = /^(US|CA)-[A-Z]{2}$/u;

function qualifiedAlias(parts: string[], aliases: ResolvedAliases) {
  const tail = parts.at(-1) ?? "";
  if (
    parts.length > 1 &&
    (countryCode(tail) ||
      usStates.has(tail) ||
      canadianProvinces.has(tail) ||
      subdivisionCode.test(tail))
  )
    return (
      namedAlias(parts.slice(0, -1).join(", "), aliases) ??
      namedAlias(parts[0] ?? "", aliases)
    );
}

function exactCountries(scope: string, aliases: ResolvedAliases) {
  const named = countryOrAlias(scope, aliases);
  if (named) return named;
  const city = cityCountries.get(placeKey(scope));
  return city ? [city] : undefined;
}

const georgiaState = /^(?:Georgia|GA)$/iu;

function georgiaCountries(parts: string[]) {
  const mentionsUS = parts.some((part) => countryCode(part) === "US");
  return parts.map((part, index) => {
    if (georgiaState.test(part)) {
      const city = cityCountries.get(placeKey(parts[index - 1] ?? ""));
      if (city === "GE") return "GE";
      if (city === "US" || mentionsUS) return "US";
    } else {
      const match = /^(.*?)\s+(?:Georgia|GA)$/iu.exec(part);
      const city = match && cityCountries.get(placeKey(match[1] ?? ""));
      if (city === "GE" || city === "US") return city;
    }
    return undefined;
  });
}

function countriesInScope(scope: string, aliases: ResolvedAliases): string[] {
  const exact = exactCountries(scope, aliases);
  if (exact) return [...exact];
  if (workModeLabel.test(scope) || worldwide.test(scope)) return [];

  const parts = scopeParts(scope);
  const alias = qualifiedAlias(parts, aliases);
  if (alias) return [...alias];
  const georgia = georgiaCountries(parts);
  const explicit = parts.map((part, index) => {
    const code = georgia[index];
    return code ? [code] : countryOrAlias(part, aliases);
  });
  if (georgia.some(Boolean)) return explicit.flatMap((codes) => codes ?? []);
  if (explicit.every((codes) => codes !== undefined)) return explicit.flat();

  const tail = parts.at(-1) ?? "";
  const subdivision = subdivisionCode.exec(tail)?.[1];
  if (subdivision) return [subdivision];
  if (parts.length > 1) {
    const code = countryCode(tail);
    const city = cityCountries.get(placeKey(parts[0] ?? ""));
    if (tail === "CA" && canadianProvinces.has(parts.at(-2) ?? ""))
      return ["CA"];
    if (canadianProvinces.has(tail))
      return [code && city === code ? code : "CA"];
    if (usStates.has(tail)) return [code && city === code ? code : "US"];
    if (code) return [code];
  }

  const prefix = leadingCountry(scope);
  return prefix ? [prefix.code] : [];
}

function locationSegments(location: string): string[] {
  const segments = location
    .split(";")
    .map((segment) => segment.trim())
    .filter(Boolean);
  return segments.length ? segments : [""];
}

function alternatives(scope: string, aliases: ResolvedAliases): string[] {
  if (exactCountries(scope, aliases)) return [scope];
  return scope.split(/\s*[|/]\s*/u).flatMap((section) => {
    // Accept a serial comma before the conjunction ("US, Canada, or Mexico").
    const parts = section.split(/(,?\s+(?:or|and)\s+)/iu);
    const places = [];
    for (let start = 0; start < parts.length; ) {
      // Keep conjunctions inside recognized names such as Trinidad and Tobago.
      let end = parts.length;
      let place = parts.slice(start, end).join("");
      while (end > start + 1 && !exactCountries(place, aliases)) {
        const [name, qualifier, extra] = scopeParts(place);
        if (
          name &&
          qualifier &&
          !extra &&
          countryCode(qualifier) &&
          exactCountries(name, aliases)
        )
          break;
        end -= 2;
        place = parts.slice(start, end).join("");
      }
      places.push(place);
      start = end + 1;
    }
    return places;
  });
}

function segmentPlaces(location: string, aliases: ResolvedAliases) {
  return alternatives(locationScope(location), aliases).map((alternative) => {
    const scope = locationScope(alternative);
    return { scope, countries: countriesInScope(scope, aliases) };
  });
}

export function locationCountries(
  location: string,
  aliases: Aliases = {},
): string[] {
  const resolved = configuredAliases(aliases);
  return [
    ...new Set(
      locationSegments(location).flatMap((segment) =>
        segmentPlaces(segment, resolved).flatMap(({ countries }) => countries),
      ),
    ),
  ];
}

// The preference's own spelling may appear anywhere in the location, but an
// alternate name must be a whole comma part, so "Frankfurt am Main" does not
// match "Frankfurt (Oder)".
function namesPlace(scope: string, key: string, names: readonly string[]) {
  const parts = scope.split(/\s*,\s*/u).map(placeKey);
  return (
    ` ${placeKey(scope)} `.includes(` ${key} `) ||
    names.some((name) => parts.includes(name))
  );
}

// The work mode a location label states for itself, such as "London (Hybrid)".
function segmentMode(location: string): Job["work_mode"] {
  const modes = new Set<NonNullable<Job["work_mode"]>>();
  if (/\bremote\b/iu.test(location)) modes.add("remote");
  if (/\bhybrid\b/iu.test(location)) modes.add("hybrid");
  if (/\bon[- ]?site\b/iu.test(location)) modes.add("onsite");
  return modes.size === 1 ? ([...modes][0] ?? null) : null;
}

// A place that names only a country, such as "Portugal" in "Portugal; Spain".
function countryOnly(scope: string, code: string): boolean {
  return countryCode(scope) === code;
}

function taggedMode(location: string): boolean {
  return (
    workModeLabel.test(location) ||
    worldwide.test(location) ||
    remoteLocation(location) ||
    locationScope(location) !== location
  );
}

function matchSegment(
  location: string,
  workMode: Job["work_mode"],
  preferences: GeographyPreferences,
  aliases: ResolvedAliases,
  residence: string | undefined,
) {
  const unrestricted = unrestrictedRemote(location, workMode);
  const locations = segmentPlaces(location, aliases);
  const countries = locations.flatMap(({ countries }) => countries);
  const remote =
    unrestricted || workMode === "remote" || remoteLocation(location);
  // Neither the posting nor this label says remote, hybrid, or onsite.
  const unknownMode = workMode === null && segmentMode(location) === null;
  const places = remote
    ? (preferences.remote_geographies ?? preferences.geographies)
    : preferences.geographies;
  const matches = places.some((preference) =>
    alternatives(preference.trim(), aliases).some((place) => {
      if (remote && normalizeIdentity(place) === "anywhere")
        return unrestricted;
      if (unrestricted) return false;
      const named =
        countryOrAlias(place, aliases) ??
        qualifiedAlias(scopeParts(place), aliases);
      if (named) return named.some((code) => countries.includes(code));

      const key = placeKey(place);
      const city = cityCountries.get(key);
      if (remote) return city !== undefined && countries.includes(city);
      // Retain local place preferences, such as a specific city within a country.
      const names = cityNames.get(key) ?? [key];
      if (
        key !== "" &&
        locations.some(
          ({ scope, countries }) =>
            (city === undefined || countries.includes(city)) &&
            namesPlace(scope, key, names),
        )
      )
        return true;
      // With no stated work mode, a label that names only the city's country
      // ("Portugal") may include that city. A city elsewhere never matches.
      if (
        unknownMode &&
        city !== undefined &&
        locations.some(({ scope }) => countryOnly(scope, city))
      )
        return true;
      // A city qualified by its country ("Lisbon, Portugal" or "Lisboa, PT").
      const head = placeKey(scopeParts(place)[0] ?? "");
      const headNames = cityNames.get(head);
      const headCountry = cityCountries.get(head);
      const qualifier = countriesInScope(place, aliases);
      return (
        headNames !== undefined &&
        headCountry !== undefined &&
        qualifier.includes(headCountry) &&
        locations.some(
          ({ scope, countries }) =>
            (unknownMode && countryOnly(scope, headCountry)) ||
            (countries.includes(headCountry) &&
              namesPlace(scope, head, headNames)),
        )
      );
    }),
  );

  // A remote role scoped to specific places hires people who live there, so
  // the candidate's residence must be inside the scope. The candidate then
  // works from home, so authorization is checked for that country only.
  const scoped =
    remote && !unrestricted && residence !== undefined && countries.length > 0;
  const resident = scoped && countries.includes(residence);
  return {
    countries,
    authorization: resident ? [residence] : countries,
    unrestricted,
    matches: matches && (!scoped || resident),
    required: remote || places.length > 0,
  };
}

/**
 * The candidate, for remote roles scoped to specific places. `country` is
 * where the candidate lives (`profile.location.country`). The residence rule
 * applies only when it is known and the candidate is not willing to relocate.
 */
export type Candidate = {
  country?: string | undefined;
  willing_to_relocate?: boolean | undefined;
};

function residenceCountry(candidate: Candidate | undefined) {
  const country = candidate?.country?.trim();
  if (!country || candidate?.willing_to_relocate) return undefined;
  return countryCode(country) ?? country;
}

export function postingGeography(
  job: Pick<Job, "location" | "work_mode">,
  preferences: GeographyPreferences,
  candidate?: Candidate,
) {
  const aliases = configuredAliases(preferences.geography_aliases);
  const residence = residenceCountry(candidate);
  const locations = locationSegments(job.location ?? "");
  const mixed = locations.length > 1 && locations.some(taggedMode);
  // In a mixed list, a tagged segment keeps its own label and an untagged one
  // inherits the posting's work mode, so "UK (Remote); EMEA" reads EMEA as
  // remote when the posting is remote.
  const segments = locations.map((location) =>
    matchSegment(
      location,
      mixed && taggedMode(location) ? null : job.work_mode,
      preferences,
      aliases,
      residence,
    ),
  );
  const matching = segments.filter(
    ({ matches, required }) => matches || !required,
  );
  // When geography is only a ranking signal and no segment matches, the
  // candidate still needs authorization for one of the posting's locations.
  const authorization = matching.length ? matching : segments;
  const unrestricted = authorization.some((segment) => segment.unrestricted);
  return {
    countries: unrestricted
      ? []
      : [
          ...new Set(
            authorization.flatMap(({ authorization }) => authorization),
          ),
        ],
    unrestricted,
    matches: segments.some((segment) => segment.matches),
    required: segments.every((segment) => segment.required),
  };
}

/**
 * The countries a whole place name stands for: a country, a region alias such
 * as "EU" or "EMEA", or a known city. Undefined when the name is not a place.
 */
export function placeCountries(
  place: string,
  aliases: Aliases = {},
): string[] | undefined {
  const exact = exactCountries(place.trim(), configuredAliases(aliases));
  return exact ? [...exact] : undefined;
}

export function matchesGeography(
  location: string,
  geography: string,
  geography_aliases: Aliases = {},
): boolean {
  return postingGeography(
    { location, work_mode: null },
    { geographies: [geography], geography_aliases, remote_geographies: null },
  ).matches;
}
