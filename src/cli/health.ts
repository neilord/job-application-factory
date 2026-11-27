import { resolve } from "node:path";
import { findAgentCli } from "../agents/run.js";
import { findChrome } from "../browser/executable.js";
import { browserStatus } from "../browser/index.js";
import {
  assertRealProfile,
  type ConfigIssue,
  loadConfig,
  loadYamlConfig,
  type WorkspacePaths,
} from "../config/index.js";
import { cvSchema } from "../cv/schema.js";
import { JafError } from "../errors.js";
import { asJafError } from "./command.js";

interface Check {
  status: "ok" | "warning" | "error";
  message: string;
  details?: unknown;
}

function toolCheck(name: string, path: string | null | undefined): Check {
  return path
    ? { status: "ok", message: `${name} found.`, details: { path } }
    : { status: "warning", message: `${name} was not found.` };
}

export function checkTools(): Record<"codex" | "claude" | "chrome", Check> {
  return {
    codex: toolCheck("Codex CLI", findAgentCli("codex")),
    claude: toolCheck("Claude CLI", findAgentCli("claude")),
    chrome: toolCheck("Chrome or Chromium", findChrome()),
  };
}

async function runCheck(run: () => unknown, message: string): Promise<Check> {
  try {
    const details = await run();
    return {
      status: "ok",
      message,
      ...(details === undefined ? {} : { details }),
    };
  } catch (error) {
    const { message, details } = asJafError(error);
    return {
      status: "error",
      message,
      ...(details === undefined ? {} : { details }),
    };
  }
}

export async function checkWorkspace(
  workspace: WorkspacePaths,
): Promise<Record<string, Check>> {
  const supported = Number(process.versions.node.split(".")[0]) >= 24;
  const node: Check = supported
    ? { status: "ok", message: `Node.js ${process.versions.node}.` }
    : {
        status: "error",
        message: `Node.js 24 or newer is required (found ${process.versions.node}).`,
      };
  const config = await runCheck(() => {
    const { profile, preferences } = loadConfig(workspace);
    const source = resolve(workspace.root, profile.canonical_cv_source);
    const { variants } = loadYamlConfig(source, cvSchema);
    const issues: ConfigIssue[] = [];
    for (const [index, { cv_variant }] of preferences.role_families.entries()) {
      if (cv_variant === "default" || Object.hasOwn(variants, cv_variant))
        continue;
      issues.push({
        file: workspace.preferences,
        path: `role_families.${index}.cv_variant`,
        message: `Unknown CV variant "${cv_variant}". Available variants: ${["default", ...Object.keys(variants)].join(", ")}.`,
      });
    }
    if (issues.length) {
      throw new JafError(
        "INVALID_CONFIG",
        "Role families reference unknown CV variants.",
        issues,
      );
    }
    assertRealProfile(workspace, profile);
  }, "Workspace configuration is valid.");
  const database: Check = supported
    ? await runCheck(async () => {
        const { Store } = await import("../store/index.js");
        return Store.check(workspace);
      }, "SQLite database is healthy.")
    : {
        status: "error",
        message: "SQLite check requires Node.js 24 or newer.",
      };
  const dedicated = await browserStatus(workspace);
  const browser: Check = {
    status: dedicated.running ? "ok" : "warning",
    message: dedicated.running
      ? "Dedicated Chrome DevTools is reachable."
      : "Dedicated Chrome is stopped. Run jaf browser start to launch it.",
    details: dedicated,
  };
  return { node, config, database, ...checkTools(), browser };
}
