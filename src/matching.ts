import type { PreferencesConfig } from "./config/index.js";
import { normalizeIdentity } from "./store/types.js";

function words(value: string): string {
  return normalizeIdentity(value)
    .replace(/\.(?=$|[^\p{L}\p{N}])/gu, "")
    .replace(/[^\p{L}\p{N}+#.]+/gu, " ")
    .trim();
}

export function hasPhrase(value: string, phrase: string): boolean {
  const target = words(phrase);
  return target !== "" && ` ${words(value)} `.includes(` ${target} `);
}

const regions = new Intl.DisplayNames(["en"], {
  type: "region",
  fallback: "none",
});

export function countryName(code: string): string | undefined {
  return /^[A-Z]{2}$/u.test(code) && !["UK", "ZZ", "EU", "UN"].includes(code)
    ? regions.of(code)
    : undefined;
}

const countries = Array.from({ length: 26 * 26 }, (_, index) => {
  const code = String.fromCharCode(
    65 + Math.floor(index / 26),
    65 + (index % 26),
  );
  return { code, name: countryName(code) };
}).flatMap(({ code, name }) => (name ? [[name, code] as const] : []));
const countryNames = new Map<string, string>([
  ...countries.map(([name, code]) => [normalizeIdentity(name), code] as const),
  ["united states of america", "US"],
  ["great britain", "GB"],
]);
const countryAliases = new Map([
  ["USA", "US"],
  ["U.S.", "US"],
  ["U.S", "US"],
  ["UK", "GB"],
  ["U.K.", "GB"],
  ["U.K", "GB"],
]);

export function countryCode(value: string): string | undefined {
  return (
    countryAliases.get(value) ??
    countryNames.get(normalizeIdentity(value)) ??
    (countryName(value) ? value : undefined)
  );
}

const namesAtStart = new RegExp(
  `^(?:${[...countryNames.keys()]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^$\x7b\x7d()|[\]\\]/gu, "\\$&"))
    .join("|")})(?![\\p{L}\\p{N}])`,
  "iu",
);

// Parse only a leading country, so unrelated countries elsewhere in the clause
// cannot silently become alternatives.
export function leadingCountry(value: string) {
  const body = value.trimStart().replace(/^the\s+/iu, "");
  const name = namesAtStart.exec(body)?.[0];
  const token =
    name ?? /^(?:U\.[SK]\.?|USA|[A-Z]{2})(?![\p{L}\p{N}-])/u.exec(body)?.[0];
  const code = token && countryCode(token);
  return code && token ? { code, rest: body.slice(token.length) } : null;
}

const usStates = new Set(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  ),
);
const canadianProvinces = new Set(
  "AB BC MB NB NL NS NT NU ON PE QC SK YT".split(" "),
);

const euCountries =
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(
    " ",
  );

function isEuropeanUnion(value: string): boolean {
  return /^(?:eu|european union)$/iu.test(value.trim());
}

export function unrestrictedRemote(
  location: string,
  workMode: string | null,
): boolean {
  const scope = location
    .trim()
    .replace(/^remote(?:\s*[-–—,:()]\s*|\s+)|\s+remote$/iu, "")
    .replace(/\)$/u, "");
  return (
    (workMode === "remote" || /\bremote\b/iu.test(location)) &&
    /^(?:worldwide|global(?:ly)?|anywhere(?: in the world)?|work from anywhere)$/iu.test(
      scope,
    )
  );
}

export function locationCountries(location: string): string[] {
  const matches = new Set<string>();
  for (const value of location.split(/\s*[;|/]\s*/u)) {
    const parts = value
      .trim()
      .replace(
        /^(remote|hybrid|on[- ]?site)\s+(?:(?:[-–—]|in)\s+|(?=\p{L}))/iu,
        "$1, ",
      )
      .replace(/\s*\(([^()]*)\)\s*$/u, ", $1")
      .split(/\s*,\s*/u);
    const places = /^(?:remote|hybrid|on[- ]?site)$/iu.test(parts[0] ?? "")
      ? parts.slice(1)
      : parts;
    for (const place of places) {
      if (isEuropeanUnion(place)) {
        for (const member of euCountries) matches.add(member);
      }
    }
    const explicit = places.map(countryCode);
    if (explicit.every((code) => code !== undefined)) {
      for (const code of explicit) matches.add(code);
      continue;
    }
    const tail = places.at(-1) ?? "";
    const penultimate = places.at(-2) ?? "";
    const subdivision = /^(US|CA)-[A-Z]{2}$/u.exec(tail)?.[1];
    const code =
      subdivision ??
      (places.length > 1 &&
      usStates.has(tail) &&
      !canadianProvinces.has(penultimate)
        ? "US"
        : places.length > 1 && canadianProvinces.has(tail)
          ? "CA"
          : countryCode(tail)) ??
      leadingCountry(places.join(", "))?.code ??
      leadingCountry(value)?.code;
    if (code) matches.add(code);
  }
  return [...matches];
}

export function matchesGeography(location: string, geography: string): boolean {
  if (isEuropeanUnion(geography)) {
    return locationCountries(location).some((code) =>
      euCountries.includes(code),
    );
  }
  const country = countryCode(geography.trim());
  return country
    ? locationCountries(location).includes(country)
    : hasPhrase(location, geography);
}

type RoleFamily = PreferencesConfig["role_families"][number];

export function roleFamily(
  title: string,
  families: readonly RoleFamily[],
): RoleFamily | undefined {
  const normalized = normalizeIdentity(title);
  return (
    families.find((family) =>
      [...family.titles, ...family.synonyms].some(
        (term) => normalizeIdentity(term) === normalized,
      ),
    ) ??
    families.find((family) =>
      [...family.titles, ...family.synonyms].some((term) =>
        hasPhrase(title, term),
      ),
    )
  );
}
