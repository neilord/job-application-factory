export function normalizeIdentity(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
}

const legalSuffixes = new Set([
  "ab",
  "ag",
  "aps",
  "as",
  "bv",
  "co",
  "corp",
  "corporation",
  "gmbh",
  "inc",
  "incorporated",
  "kg",
  "limited",
  "llc",
  "llp",
  "lp",
  "ltd",
  "nv",
  "oy",
  "oyj",
  "plc",
  "pte",
  "pty",
  "sa",
  "sarl",
  "sas",
  "se",
  "spa",
  "srl",
  "ug",
]);

export function normalizeCompany(value: string): string {
  const identity = normalizeIdentity(value);
  const words = identity
    .replace(/\b[a-z](?:\.[a-z])+\b\.?/g, (abbreviation) => {
      const letters = abbreviation.replaceAll(".", "");
      return legalSuffixes.has(letters) ? letters : abbreviation;
    })
    .replace(/[\p{P}\s]+/gu, " ")
    .trim()
    .split(" ");
  while (words.length > 1 && legalSuffixes.has(words[words.length - 1] ?? ""))
    words.pop();
  return words.join(" ") || identity;
}

export function jobFingerprint(company: string, title: string): string {
  return JSON.stringify([company, title]);
}
