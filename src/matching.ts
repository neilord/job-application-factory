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

// A lowercase word such as "us" or "in" in a location is insufficient to
// identify a country. Country codes match only as uppercase location tokens.
const regions = new Intl.DisplayNames(["en"], {
  type: "region",
  fallback: "none",
});
const regionNames = Array.from({ length: 26 * 26 }, (_, index) => {
  const code = String.fromCharCode(
    65 + Math.floor(index / 26),
    65 + (index % 26),
  );
  return { code, name: regions.of(code) };
}).flatMap(({ code, name }) =>
  name !== undefined && !["UK", "ZZ", "EU", "UN"].includes(code)
    ? [{ code, phrase: ` ${words(name)} ` }]
    : [],
);

export function namedCountries(value: string): string[] {
  const normalized = ` ${words(value)} `;
  const countries = new Set(
    regionNames
      .filter(({ phrase }) => normalized.includes(phrase))
      .map(({ code }) => code),
  );
  if (/\b(?:USA|US|U\.S\.?)(?!\w)/u.test(value)) countries.add("US");
  if (/\b(?:UK|U\.K\.?)(?!\w)/u.test(value)) countries.add("GB");
  return [...countries];
}

export function matchesGeography(location: string, geography: string): boolean {
  if (/^[A-Z]{2}$/u.test(geography)) {
    const codes = location.split(/[^\p{L}\p{N}]+/u);
    const name = regions.of(geography);
    return (
      codes.includes(geography) ||
      (geography === "US" &&
        (codes.includes("USA") || hasPhrase(location, "U.S."))) ||
      (geography === "GB" &&
        (codes.includes("UK") || hasPhrase(location, "U.K."))) ||
      (name !== undefined && hasPhrase(location, name))
    );
  }
  return hasPhrase(location, geography);
}
