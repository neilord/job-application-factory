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
const cityCountries = new Map(
  Object.entries(citiesByCountry).flatMap(([code, cities]) =>
    cities.split("|").map((city) => [placeKey(city), code]),
  ),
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
  return country
    ? [country]
    : (aliases.get(aliasKey(place)) ??
        aliases.get(aliasKey(place.replace(/\s+region$/iu, ""))));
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

function countriesInScope(scope: string, aliases: ResolvedAliases): string[] {
  // Check the complete label before splitting names with commas or parentheses.
  const exact = countryOrAlias(scope, aliases);
  if (exact) return [...exact];
  const city = cityCountries.get(placeKey(scope));
  if (city) return [city];
  if (workModeLabel.test(scope) || worldwide.test(scope)) return [];

  const parts = scope.replace(/\s*\(([^()]*)\)\s*$/u, ", $1").split(/\s*,\s*/u);
  const explicit = parts.map((part) => countryOrAlias(part, aliases));
  // Local aliases fill in a missing country. An explicit country at the
  // end of a qualified location still governs that place.
  const hasLocalAlias = parts.slice(0, -1).some((part) => {
    const key = aliasKey(part);
    return aliases.has(key) && !builtInAliases.has(key) && !countryCode(part);
  });
  if (!hasLocalAlias && explicit.every((codes) => codes !== undefined))
    return explicit.flat();

  const tail = parts.at(-1) ?? "";
  const subdivision = /^(US|CA)-[A-Z]{2}$/u.exec(tail)?.[1];
  if (subdivision) return [subdivision];
  if (parts.length > 1) {
    const firstCity = cityCountries.get(placeKey(parts[0] ?? ""));
    const code = countryCode(tail);
    const province = canadianProvinces.has(tail);
    const state = usStates.has(tail);
    if (province || state) {
      if (!code || (province && firstCity === "CA"))
        return [province ? "CA" : "US"];
      if (state && firstCity === "US") return ["US"];
      // A Canadian province followed by CA is a country-qualified location.
      if (
        !firstCity &&
        !(tail === "CA" && canadianProvinces.has(parts.at(-2) ?? ""))
      )
        return [];
    }
    const atEnd = explicit.at(-1);
    if (atEnd) return [...atEnd];
  }

  const prefix = leadingCountry(scope);
  return prefix ? [prefix.code] : [];
}

function countriesInLocation(
  location: string,
  aliases: ResolvedAliases,
): string[] {
  const exact = countryOrAlias(locationScope(location), aliases);
  return [
    ...new Set(
      exact ??
        location
          .split(/\s*[;|/]\s*/u)
          .flatMap((place) => countriesInScope(locationScope(place), aliases)),
    ),
  ];
}

export function locationCountries(
  location: string,
  aliases: Aliases = {},
): string[] {
  return countriesInLocation(location, configuredAliases(aliases));
}

export function postingGeography(
  job: Pick<Job, "location" | "work_mode">,
  preferences: GeographyPreferences,
) {
  const location = job.location ?? "";
  const aliases = configuredAliases(preferences.geography_aliases);
  const unrestricted = unrestrictedRemote(location, job.work_mode);
  const countries = unrestricted ? [] : countriesInLocation(location, aliases);
  const remote =
    unrestricted || job.work_mode === "remote" || remoteLocation(location);
  const places = remote
    ? (preferences.remote_geographies ?? preferences.geographies)
    : preferences.geographies;
  const normalizedLocation = ` ${placeKey(location)} `;
  const matches = places.some((place) => {
    if (remote && normalizeIdentity(place) === "anywhere") return unrestricted;
    if (unrestricted) return false;
    const named = countryOrAlias(place, aliases);
    if (named) return named.some((code) => countries.includes(code));

    const key = placeKey(place);
    const city = cityCountries.get(key);
    if (remote) return city !== undefined && countries.includes(city);
    // Retain local place preferences, such as a specific city within a country.
    return (
      key !== "" &&
      (city === undefined || countries.includes(city)) &&
      normalizedLocation.includes(` ${key} `)
    );
  });

  return {
    countries,
    unrestricted,
    matches,
    required: remote || places.length > 0,
  };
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
