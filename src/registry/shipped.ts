import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { JafError } from "../errors.js";
import { isCountryCode } from "../geography/countries.js";
import { validate } from "../validation.js";
import {
  type BoardSpec,
  boardSchema,
  boardUrl,
  type RegistryBoard,
} from "./schema.js";

export const shippedRegistryPath = fileURLToPath(
  new URL("../../data/registry/boards.json", import.meta.url),
);

const countrySchema = z
  .string()
  .regex(/^[A-Z]{2}$/)
  .refine(isCountryCode, "Expected an ISO 3166-1 alpha-2 country code.");

export const registryEntrySchema = z
  .strictObject({
    ats: z.enum(["ashby", "greenhouse", "lever", "recruitee"]),
    slug: z.string(),
    region: z.literal("eu").optional(),
    company: z.string(),
    postings: z.number().int().min(1),
    countries: z.array(countrySchema).max(10),
    remote: z.boolean(),
  })
  .superRefine((entry, context) => {
    const { postings: _, countries: __, remote: ___, ...spec } = entry;
    const parsed = boardSchema.safeParse(spec);
    if (!parsed.success || parsed.data.slug !== entry.slug)
      context.addIssue({
        code: "custom",
        message: "Expected a canonical board (ATS, lowercase slug, company).",
      });
  });
export type RegistryEntry = z.output<typeof registryEntrySchema>;

export const registryFileSchema = z
  .strictObject({
    version: z.literal(1),
    source: z.strictObject({
      url: z.url(),
      commit: z.string().regex(/^[0-9a-f]{40}$/),
      license: z.literal("CC0-1.0"),
    }),
    builtAt: z.iso.datetime(),
    boards: z.array(registryEntrySchema).min(1).max(20_000),
  })
  .superRefine(({ boards }, context) => {
    const seen = new Set<string>();
    for (const { ats, slug } of boards) {
      const key = `${ats}:${slug}`;
      if (seen.has(key))
        context.addIssue({
          code: "custom",
          message: `Duplicate board ${key}.`,
        });
      seen.add(key);
    }
  });
export type RegistryFile = z.output<typeof registryFileSchema>;

export function loadRegistry(path = shippedRegistryPath): RegistryFile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new JafError("INVALID_INPUT", "Unable to read the board registry.", {
      path,
      code:
        error instanceof SyntaxError
          ? "INVALID_JSON"
          : (error as NodeJS.ErrnoException).code,
    });
  }
  return validate(registryFileSchema, raw, "board registry");
}

export interface RegistryFilter {
  /** ISO codes; keep boards with postings in any of them. */
  countries?: string[];
  /** Keep boards with at least one remote posting. */
  remote?: boolean;
}

/**
 * Boards matching any requested criterion. With no criterion, every board
 * matches.
 */
export function filterRegistry(
  boards: RegistryEntry[],
  { countries = [], remote = false }: RegistryFilter,
): RegistryEntry[] {
  if (!countries.length && !remote) return boards;
  const wanted = new Set(countries);
  return boards.filter(
    (board) =>
      (remote && board.remote) ||
      board.countries.some((code) => wanted.has(code)),
  );
}

export function parseCountryList(value: string): string[] {
  const codes = value
    .split(",")
    .map((code) => code.trim().toUpperCase())
    .filter(Boolean);
  const invalid = codes.filter(
    (code) => !countrySchema.safeParse(code).success,
  );
  if (!codes.length || invalid.length)
    throw new JafError(
      "USAGE",
      "--countries expects comma-separated ISO 3166-1 alpha-2 codes, such as BE,NL.",
      invalid.length ? { invalid } : undefined,
    );
  return [...new Set(codes)];
}

export function registryBoard(entry: RegistryEntry): RegistryBoard {
  const spec: BoardSpec = {
    ats: entry.ats,
    slug: entry.slug,
    company: entry.company,
    ...(entry.region ? { region: entry.region } : {}),
  };
  return {
    ats: spec.ats,
    slug: spec.slug,
    company: spec.company,
    url: boardUrl(spec),
    added_by: "registry",
  };
}
