import { z } from "zod";

const text = z.string().trim().min(1);
const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(48);
const entry = z.strictObject({
  id: slug,
  title: text,
  detail: text.optional(),
  dates: text.optional(),
  highlights: z.array(text).default([]),
});

export const cvSchema = z
  .strictObject({
    headline: text.optional(),
    summary: text.optional(),
    sections: z
      .array(z.strictObject({ heading: text, entries: z.array(entry).min(1) }))
      .min(1),
    variants: z
      .record(
        slug.refine((name) => name !== "default", "Default is reserved"),
        z.strictObject({
          headline: text.optional(),
          include: z.array(slug).min(1),
        }),
      )
      .default({}),
  })
  .superRefine(({ sections, variants }, context) => {
    const ids = new Set<string>();
    for (const [sectionIndex, section] of sections.entries()) {
      for (const [entryIndex, { id }] of section.entries.entries()) {
        if (ids.has(id)) {
          context.addIssue({
            code: "custom",
            path: ["sections", sectionIndex, "entries", entryIndex, "id"],
            message: "Entry IDs must be unique across the CV.",
          });
        }
        ids.add(id);
      }
    }
    for (const [variant, { include }] of Object.entries(variants)) {
      const selected = new Set<string>();
      for (const [index, id] of include.entries()) {
        if (!ids.has(id) || selected.has(id)) {
          context.addIssue({
            code: "custom",
            path: ["variants", variant, "include", index],
            message: "Expected an existing entry ID used once in this variant.",
          });
        }
        selected.add(id);
      }
    }
  });

export type CanonicalCV = z.output<typeof cvSchema>;
