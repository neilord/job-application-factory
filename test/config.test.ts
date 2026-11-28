import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  answersSchema,
  loadConfig,
  preferencesSchema,
  prepareWorkspace,
  profileSchema,
} from "../src/config/index.js";
import { cvSchema } from "../src/cv/schema.js";
import { temporaryWorkspace } from "./workspace.js";

function fieldPaths(
  schema: z.core.JSONSchema.JSONSchema | boolean,
  prefix = "",
): string[] {
  if (typeof schema === "boolean") return [prefix];
  if (schema.properties)
    return Object.entries(schema.properties).flatMap(([name, field]) =>
      fieldPaths(field, prefix ? `${prefix}.${name}` : name),
    );
  const variants = schema.oneOf ?? schema.anyOf;
  if (variants?.some((variant) => variant.properties))
    return variants.flatMap((variant) => fieldPaths(variant, prefix));
  if (
    typeof schema.items === "object" &&
    !Array.isArray(schema.items) &&
    schema.items.properties
  )
    return fieldPaths(schema.items, `${prefix}[]`);
  if (
    schema.additionalProperties &&
    typeof schema.additionalProperties === "object"
  )
    return fieldPaths(schema.additionalProperties, `${prefix}.<>`);
  return [prefix];
}

it("documents every field in the workspace and CV schemas", () => {
  const markdown = readFileSync(
    new URL("../docs/configuration.md", import.meta.url),
    "utf8",
  );
  const documented = [...markdown.matchAll(/^\| `([^`]+)`\s+\|/gm)].map(
    ([, field]) => field?.replace(/<[^>]+>/g, "<>"),
  );
  const expected = [
    profileSchema,
    answersSchema,
    preferencesSchema,
    cvSchema,
  ].flatMap((schema) => fieldPaths(z.toJSONSchema(schema)));
  expect([...new Set(documented)].sort()).toEqual(
    [...new Set(expected)].sort(),
  );
});

describe("configuration", () => {
  let temp: ReturnType<typeof temporaryWorkspace>;

  beforeEach(() => {
    temp = temporaryWorkspace();
    prepareWorkspace(temp.workspace);
  });

  afterEach(() => temp.cleanup());

  it("loads the three packaged example configurations", () => {
    const { profile, answers, preferences } = loadConfig(temp.workspace);
    expect(profile.identity).toEqual({
      name: "Alex Example",
      email: "alex@example.com",
      phone: "+1 555 0100",
    });
    expect(answers.sensitive).toEqual({
      opt_in: [],
      decline_answer: "Decline to answer",
    });
    expect(preferences.caps).toEqual({ per_company: 3, daily: null });
    expect(preferences.writing).toEqual({ answer_language: "posting" });
    expect(preferences.cv_language_variants).toEqual({});
  });

  it("requires lowercase ISO 639-1 codes for primary and CV languages", () => {
    const { profile, preferences } = loadConfig(temp.workspace);
    expect(
      profileSchema.safeParse({ ...profile, primary_language: "fr" }).success,
    ).toBe(true);
    expect(
      profileSchema.safeParse({ ...profile, primary_language: "zz" }).success,
    ).toBe(false);
    expect(
      preferencesSchema.safeParse({
        ...preferences,
        cv_language_variants: { de: "german" },
      }).success,
    ).toBe(true);
    for (const language of ["DE", "deu", "zz"]) {
      expect(
        preferencesSchema.safeParse({
          ...preferences,
          cv_language_variants: { [language]: "german" },
        }).success,
      ).toBe(false);
    }
    expect(
      preferencesSchema.safeParse({
        ...preferences,
        writing: { answer_language: "english" },
      }).success,
    ).toBe(false);
  });

  it("defaults missing or partial worker preferences in older workspaces", () => {
    const { workers, ...legacy } = loadConfig(temp.workspace).preferences;
    expect(workers).toMatchObject({
      permission: "scoped",
      awaiting_code_max_retries: 2,
      drain_grace_minutes: 10,
      log_transcripts: false,
    });
    expect(preferencesSchema.parse(legacy).workers).toEqual(workers);
    expect(
      preferencesSchema.parse({
        ...legacy,
        workers: { agent: "claude", effort: "max", count: 2 },
      }).workers,
    ).toEqual({ ...workers, agent: "claude", effort: "max", count: 2 });
  });

  it("rejects unknown ranking weights with the invalid key and file path", () => {
    const source = readFileSync(temp.workspace.preferences, "utf8");
    writeFileSync(
      temp.workspace.preferences,
      source.replace("ranking_weights:", "ranking_weights:\n  geograpy: 2"),
    );
    expect(() => loadConfig(temp.workspace)).toThrow(
      expect.objectContaining({
        code: "INVALID_CONFIG",
        details: expect.arrayContaining([
          expect.objectContaining({
            file: temp.workspace.preferences,
            path: "ranking_weights",
            message: expect.stringContaining("geograpy"),
          }),
        ]),
      }),
    );
  });

  it("reports YAML and schema issues for multiple files together", () => {
    writeFileSync(temp.workspace.profile, "identity: [");
    writeFileSync(temp.workspace.preferences, "caps:\n  per_company: -1\n");
    expect(() => loadConfig(temp.workspace)).toThrow(
      expect.objectContaining({
        code: "INVALID_CONFIG",
        details: expect.arrayContaining([
          expect.objectContaining({
            file: temp.workspace.profile,
            message: expect.stringContaining("Invalid YAML"),
          }),
          expect.objectContaining({
            file: temp.workspace.preferences,
            path: "caps.per_company",
          }),
        ]),
      }),
    );
  });

  it("requires opt-in before accepting a sensitive standing answer", () => {
    writeFileSync(
      temp.workspace.answers,
      `
answers:
  - match: [diversity question]
    type: text
    answer: Decline to answer
    source: Example preference
    grounding: Alex Example prefers to decline.
    sensitive_category: diversity
`,
    );
    expect(() => loadConfig(temp.workspace)).toThrow(
      expect.objectContaining({
        code: "INVALID_CONFIG",
        details: expect.arrayContaining([
          expect.objectContaining({
            file: temp.workspace.answers,
            path: "answers.0.sensitive_category",
          }),
        ]),
      }),
    );
  });
});
