import { normalizeIdentity } from "../store/identity.js";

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

export function isCountryCode(code: string): boolean {
  return countryCodes.has(code);
}

export function countryName(code: string): string | undefined {
  return isCountryCode(code) ? regions.of(code) : undefined;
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
  for (const spelling of [normalized, normalized.replaceAll(" & ", " and ")])
    if (!countryNames.has(spelling)) countryNames.set(spelling, code);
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
