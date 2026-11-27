import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadConfig,
  preferencesSchema,
  prepareWorkspace,
} from "../src/config/index.js";
import { temporaryWorkspace } from "./workspace.js";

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
  });

  it("defaults missing or partial worker preferences in older workspaces", () => {
    const { workers, ...legacy } = loadConfig(temp.workspace).preferences;
    expect(preferencesSchema.parse(legacy).workers).toEqual(workers);
    expect(
      preferencesSchema.parse({
        ...legacy,
        workers: { agent: "claude", effort: "max", count: 2 },
      }).workers,
    ).toEqual({ ...workers, agent: "claude", effort: "max", count: 2 });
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
