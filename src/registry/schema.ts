import { z } from "zod";
import { JafError } from "../errors.js";

export const atsSchema = z.enum([
  "ashby",
  "greenhouse",
  "lever",
  "personio",
  "recruitee",
  "teamtailor",
  "workable",
]);
export type Ats = z.output<typeof atsSchema>;

export const boardRegionSchema = z.enum(["eu", "global", "de", "com"]);
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

export const boardSchema = z
  .strictObject({
    ats: atsSchema,
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9_-]{0,98}$/),
    company: z.string().trim().min(1).max(200),
    region: boardRegionSchema.optional(),
  })
  .refine(
    ({ ats, slug }) =>
      !["personio", "recruitee", "teamtailor"].includes(ats) ||
      dnsLabel.test(slug),
    {
      message: "Personio, Recruitee, and Teamtailor slugs must be DNS labels.",
    },
  )
  .refine(
    ({ ats, region }) =>
      region === undefined ||
      (ats === "lever" && (region === "eu" || region === "global")) ||
      (ats === "personio" && (region === "de" || region === "com")),
    {
      message:
        "Region must be eu or global for Lever, or de or com for Personio.",
    },
  );

export type BoardSpec = z.output<typeof boardSchema>;
export type RegistryBoard = {
  ats: Ats;
  slug: string;
  company: string;
  url: string;
  added_by: string;
};

export function boardUrl({ ats, slug, region }: BoardSpec): string {
  switch (ats) {
    case "ashby":
      return `https://jobs.ashbyhq.com/${slug}`;
    case "greenhouse":
      return `https://job-boards.greenhouse.io/${slug}`;
    case "lever":
      return `https://jobs${region === "eu" ? ".eu" : ""}.lever.co/${slug}`;
    case "personio":
      return `https://${slug}.jobs.personio.${region === "com" ? "com" : "de"}/`;
    case "recruitee":
      return `https://${slug}.recruitee.com/`;
    case "teamtailor":
      return `https://${slug}.teamtailor.com/`;
    case "workable":
      return `https://apply.workable.com/${slug}`;
  }
}

/** Recognizes hosted careers, posting, and feed URLs for the XML providers. */
export function boardFromUrl(input: string): Omit<BoardSpec, "company"> | null {
  const url = URL.parse(input);
  if (url?.protocol !== "https:" || url.username || url.password || url.port)
    return null;
  const teamtailor = /^([a-z0-9-]+)\.teamtailor\.com$/u.exec(url.hostname);
  if (teamtailor?.[1] && dnsLabel.test(teamtailor[1]))
    return { ats: "teamtailor", slug: teamtailor[1] };
  const personio = /^([a-z0-9-]+)\.jobs\.personio\.(de|com)$/u.exec(
    url.hostname,
  );
  if (personio?.[1] && dnsLabel.test(personio[1]))
    return {
      ats: "personio",
      slug: personio[1],
      region: personio[2] === "com" ? "com" : "de",
    };
  return null;
}

export function registeredSpec(row: {
  ats: string;
  slug: string;
  company: string;
  url: string;
}): BoardSpec | null {
  const { ats, slug, company, url } = row;
  const region =
    ats === "lever" && url.startsWith("https://jobs.eu.lever.co/")
      ? "eu"
      : ats === "personio" && url === `https://${slug}.jobs.personio.com/`
        ? "com"
        : undefined;
  const parsed = boardSchema.safeParse({
    ats,
    slug,
    company,
    ...(region ? { region } : {}),
  });
  return parsed.success &&
    slug === parsed.data.slug &&
    url === boardUrl(parsed.data)
    ? parsed.data
    : null;
}

export function boardFromRow(
  row: Parameters<typeof registeredSpec>[0],
): BoardSpec {
  const spec = registeredSpec(row);
  if (!spec) {
    throw new JafError(
      "INVALID_INPUT",
      "Board is missing a canonical public ATS URL. Register it with jaf boards add.",
    );
  }
  return spec;
}

export const packSchema = z.strictObject({
  version: z.literal(1),
  boards: z.array(boardSchema).min(1).max(1000),
});
