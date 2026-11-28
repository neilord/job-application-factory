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

// Officially assigned ISO 3166-1 alpha-2 codes from IANA's iso3166.tab.
// https://data.iana.org/time-zones/tzdb/iso3166.tab
const countryCodes = new Set(
  `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI
   BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN
   CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK
   FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM
   HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN
   KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK
   ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP
   NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
   SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF
   TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI
   VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/u),
);

export function countryName(code: string): string | undefined {
  return countryCodes.has(code) ? regions.of(code) : undefined;
}

const countryNames = new Map<string, string>([
  ["united states of america", "US"],
  ["great britain", "GB"],
  ["dr congo", "CD"],
  ["democratic republic of the congo", "CD"],
  ["congo-kinshasa", "CD"],
  ["myanmar", "MM"],
  ["burma", "MM"],
]);
// Keep explicit aliases and break any display-name ties in code order.
for (const code of countryCodes) {
  const name = countryName(code);
  if (!name) continue;
  const normalized = normalizeIdentity(name);
  if (!countryNames.has(normalized)) countryNames.set(normalized, code);
}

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
    (countryCodes.has(value) ? value : undefined)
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
