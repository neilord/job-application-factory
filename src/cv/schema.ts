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
      .default([]),
    variants: z
      .record(
        slug,
        z.union([
          z.strictObject({ file: text }),
          z.strictObject({
            headline: text.optional(),
            include: z.array(slug).min(1),
          }),
        ]),
      )
      .default({}),
  })
  .superRefine(({ sections, variants }, context) => {
    if (sections.length === 0 && Object.keys(variants).length === 0) {
      context.addIssue({
        code: "custom",
        path: ["sections"],
        message: "Define at least one section or a file variant.",
      });
    }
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
    for (const [variant, value] of Object.entries(variants)) {
      if ("file" in value) continue;
      if (variant === "default") {
        context.addIssue({
          code: "custom",
          path: ["variants", variant],
          message:
            "The default is the full canonical CV or an explicitly supplied PDF.",
        });
      }
      const selected = new Set<string>();
      for (const [index, id] of value.include.entries()) {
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
