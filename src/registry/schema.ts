import { z } from "zod";
import { JafError } from "../errors.js";

export const atsSchema = z.enum([
  "ashby",
  "greenhouse",
  "lever",
  "recruitee",
  "workable",
]);
export type Ats = z.output<typeof atsSchema>;

export const boardSchema = z
  .strictObject({
    ats: atsSchema,
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9_-]{0,98}$/),
    company: z.string().trim().min(1).max(200),
    region: z.enum(["eu", "global"]).optional(),
  })
  .refine(
    ({ ats, region, slug }) =>
      ats === "lever" ||
      (region === undefined &&
        (ats !== "recruitee" ||
          /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug))),
    {
      message:
        "Region is only supported for Lever and Recruitee requires a DNS label as the slug.",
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
    case "recruitee":
      return `https://${slug}.recruitee.com/`;
    case "workable":
      return `https://apply.workable.com/${slug}`;
  }
}

export function registeredSpec(row: {
  ats: string;
  slug: string;
  company: string;
  url: string;
}): BoardSpec | null {
  const { ats, slug, company, url } = row;
  const parsed = boardSchema.safeParse({
    ats,
    slug,
    company,
    ...(ats === "lever" && url.startsWith("https://jobs.eu.lever.co/")
      ? { region: "eu" }
      : {}),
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
