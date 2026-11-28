import { readFileSync } from "node:fs";
import { parseDocument } from "yaml";
import type { z } from "zod";
import { JafError } from "../errors.js";
import { answersSchema, preferencesSchema, profileSchema } from "./schema.js";
import type { WorkspacePaths } from "./workspace.js";

export * from "./schema.js";
export * from "./workspace.js";

export interface Config {
  profile: z.output<typeof profileSchema>;
  answers: z.output<typeof answersSchema>;
  preferences: z.output<typeof preferencesSchema>;
}

export interface ConfigIssue {
  file: string;
  path: string;
  message: string;
}

function loadFile<T>(
  file: string,
  schema: z.ZodType<T>,
  issues: ConfigIssue[],
): T | undefined {
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    issues.push({
      file,
      path: "",
      message:
        code === "ENOENT"
          ? "File is missing (ENOENT)."
          : `Unable to read file (${code})`,
    });
    return;
  }
  const document = parseDocument(source, { prettyErrors: false });
  if (document.errors.length > 0) {
    for (const error of document.errors) {
      issues.push({ file, path: "", message: `Invalid YAML (${error.code})` });
    }
    return;
  }

  let value: unknown;
  try {
    value = document.toJS();
  } catch {
    issues.push({
      file,
      path: "",
      message: "Unable to decode YAML within the alias expansion limit.",
    });
    return;
  }
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  for (const issue of result.error.issues) {
    issues.push({ file, path: issue.path.join("."), message: issue.message });
  }
}

export function loadYamlConfig<T>(file: string, schema: z.ZodType<T>): T {
  const issues: ConfigIssue[] = [];
  const value = loadFile(file, schema, issues);
  if (value === undefined) {
    throw new JafError(
      "INVALID_CONFIG",
      "Configuration file is invalid.",
      issues,
    );
  }
  return value;
}

export function loadConfig(workspace: WorkspacePaths): Config {
  const issues: ConfigIssue[] = [];
  const profile = loadFile(workspace.profile, profileSchema, issues);
  const answers = loadFile(workspace.answers, answersSchema, issues);
  const preferences = loadFile(
    workspace.preferences,
    preferencesSchema,
    issues,
  );
  if (!profile || !answers || !preferences) {
    throw new JafError(
      "INVALID_CONFIG",
      "Workspace configuration is invalid.",
      issues,
    );
  }
  return { profile, answers, preferences };
}

export function assertRealProfile(
  workspace: WorkspacePaths,
  profile = loadYamlConfig(workspace.profile, profileSchema),
): void {
  if (profile.identity.email.toLowerCase().endsWith("@example.com")) {
    throw new JafError(
      "INVALID_CONFIG",
      "Replace the fictional profile in profile.yaml with your own information, then run jaf doctor.",
      [
        {
          file: workspace.profile,
          path: "identity.email",
          message: "The example.com address is a placeholder.",
        },
      ] satisfies ConfigIssue[],
    );
  }
}

export function loadPreferences(
  workspace: WorkspacePaths,
): Config["preferences"] {
  const issues: ConfigIssue[] = [];
  const preferences = loadFile(
    workspace.preferences,
    preferencesSchema,
    issues,
  );
  if (!preferences) {
    throw new JafError(
      "INVALID_CONFIG",
      "Workspace preferences are invalid.",
      issues,
    );
  }
  return preferences;
}
