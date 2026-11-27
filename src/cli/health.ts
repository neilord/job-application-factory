import { existsSync } from "node:fs";
import { findAgentCli } from "../agents/run.js";
import { findChrome } from "../browser/executable.js";
import { browserStatus } from "../browser/index.js";
import {
  assertRealProfile,
  type ConfigIssue,
  loadConfig,
  type PreferencesConfig,
  type WorkspacePaths,
} from "../config/index.js";
import { cvVariantNames, loadCVSource } from "../cv/index.js";
import type { CanonicalCV } from "../cv/schema.js";
import { JafError } from "../errors.js";
import { asJafError } from "./command.js";

interface AgentCheck {
  found: boolean;
  path: string | null;
}

type CheckDetail =
  | string
  | { path: string }
  | { codex: AgentCheck; claude: AgentCheck }
  | { schema_version: number }
  | Awaited<ReturnType<typeof browserStatus>>
  | { message: string; issues: ConfigIssue[] };

export interface Check {
  status: "ok" | "warn" | "missing" | "invalid" | "not_initialized";
  detail?: CheckDetail;
  fix?: string;
}

function findTools() {
  return {
    codex: findAgentCli("codex"),
    claude: findAgentCli("claude"),
    chrome: findChrome(),
  };
}

function toolCheck(name: string, path: string | null | undefined) {
  return path
    ? ({ status: "ok", message: `${name} found.`, details: { path } } as const)
    : ({ status: "warning", message: `${name} was not found.` } as const);
}

export function checkTools() {
  const { codex, claude, chrome } = findTools();
  return {
    codex: toolCheck("Codex CLI", codex),
    claude: toolCheck("Claude CLI", claude),
    chrome: toolCheck("Chrome or Chromium", chrome),
  };
}

export function checkPrerequisites(): Record<
  "node" | "chrome" | "agents",
  Check
> {
  const version = process.versions.node;
  const supported = Number(version.split(".")[0]) >= 24;
  const { codex, claude, chrome } = findTools();
  const agents = {
    codex: { found: codex !== null, path: codex },
    claude: { found: claude !== null, path: claude },
  };
  return {
    node: supported
      ? { status: "ok", detail: `Node.js ${version}` }
      : {
          status: "invalid",
          detail: `Found Node.js ${version}`,
          fix: "Install Node.js 24 or newer.",
        },
    chrome: chrome
      ? { status: "ok", detail: { path: chrome } }
      : { status: "missing", fix: "Install Chrome or Chromium." },
    agents:
      codex || claude
        ? { status: "ok", detail: agents }
        : {
            status: "missing",
            detail: agents,
            fix: "Install Codex or Claude Code and add it to PATH.",
          },
  };
}

export function checkPassed({ status }: Check): boolean {
  return status === "ok" || status === "warn";
}

export function validateRoleVariants(
  workspace: WorkspacePaths,
  { role_families }: PreferencesConfig,
  cv: CanonicalCV,
): void {
  const available = cvVariantNames(cv);
  const issues: ConfigIssue[] = [];
  for (const [index, { cv_variant }] of role_families.entries()) {
    if (available.includes(cv_variant)) continue;
    issues.push({
      file: workspace.preferences,
      path: `role_families.${index}.cv_variant`,
      message: `Unknown CV variant "${cv_variant}". Available variants: ${available.join(", ")}.`,
    });
  }
  if (issues.length) {
    throw new JafError(
      "INVALID_CONFIG",
      "Role families reference unknown CV variants.",
      issues,
    );
  }
}

async function runCheck(
  run: () => CheckDetail | Promise<CheckDetail>,
  fix: string,
): Promise<Check> {
  try {
    const detail = await run();
    return { status: "ok", detail };
  } catch (error) {
    const { message, details } = asJafError(error);
    const detail = Array.isArray(details)
      ? { message, issues: details }
      : message;
    return { status: "invalid", detail, fix };
  }
}

export async function checkWorkspace(
  workspace: WorkspacePaths,
): Promise<Record<string, Check>> {
  const prerequisites = checkPrerequisites();
  if (
    ![
      workspace.db,
      workspace.profile,
      workspace.answers,
      workspace.preferences,
    ].some(existsSync)
  ) {
    return {
      ...prerequisites,
      workspace: { status: "not_initialized", fix: "jaf init" },
    };
  }

  const config = await runCheck(() => {
    const { profile, preferences } = loadConfig(workspace);
    validateRoleVariants(
      workspace,
      preferences,
      loadCVSource(workspace, profile).cv,
    );
    assertRealProfile(workspace, profile);
    return "Workspace configuration is valid.";
  }, "Correct the reported YAML files and run jaf doctor.");
  const database: Check = !existsSync(workspace.db)
    ? { status: "missing", fix: "jaf init" }
    : checkPassed(prerequisites.node)
      ? await runCheck(async () => {
          const { Store } = await import("../store/index.js");
          return Store.check(workspace);
        }, "Run jaf init to apply pending database migrations.")
      : {
          status: "invalid",
          detail: "SQLite check requires Node.js 24 or newer.",
          fix: "Install Node.js 24 or newer.",
        };
  const dedicated = await browserStatus(workspace);
  const browser: Check = dedicated.running
    ? { status: "ok", detail: dedicated }
    : { status: "warn", detail: dedicated, fix: "jaf browser start" };
  return { ...prerequisites, config, database, browser };
}
