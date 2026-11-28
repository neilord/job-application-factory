import { existsSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import { type AgentKind, findAgentCli } from "../agents/run.js";
import { findChrome } from "../browser/executable.js";
import { browserStatus } from "../browser/index.js";
import {
  assertRealProfile,
  type ConfigIssue,
  loadConfig,
  loadPreferences,
  loadYamlConfig,
  type PreferencesConfig,
  type ProfileConfig,
  type WorkspacePaths,
  workerAgentSchema,
} from "../config/index.js";
import { cvVariantNames, loadCVSource } from "../cv/index.js";
import type { CanonicalCV } from "../cv/schema.js";
import { JafError } from "../errors.js";
import { locationCountries, placeCountries } from "../geography/index.js";
import { titleExclusionConflicts } from "../matching.js";
import { asJafError } from "./command.js";

interface AgentCheck {
  found: boolean;
  path: string | null;
}

type CheckDetail =
  | string
  | { path: string }
  | { codex: AgentCheck; claude: AgentCheck; required?: AgentKind }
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

export function checkPrerequisites(
  required?: AgentKind,
): Record<"node" | "chrome" | "agents", Check> {
  const version = process.versions.node;
  const supported = Number(version.split(".")[0]) >= 24;
  const { codex, claude, chrome } = findTools();
  const agents = {
    codex: { found: codex !== null, path: codex },
    claude: { found: claude !== null, path: claude },
    ...(required === undefined ? {} : { required }),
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
    agents: (required ? agents[required].found : codex || claude)
      ? { status: "ok", detail: agents }
      : {
          status: "missing",
          detail: agents,
          fix: required
            ? `Install ${required} (configured in workers.agent) and add it to PATH.`
            : "Install Codex or Claude Code and add it to PATH.",
        },
  };
}

export function checkPassed({ status }: Check): boolean {
  return status === "ok" || status === "warn";
}

export function inspect<T>(read: () => T): { value?: T; issue?: string } {
  try {
    return { value: read() };
  } catch (error) {
    return { issue: describeIssue(error) };
  }
}

export function describeIssue(error: unknown): string {
  const { message, details } = asJafError(error);
  const first = Array.isArray(details)
    ? (details[0] as ConfigIssue | undefined)
    : undefined;
  const field = first?.path ? ` (${first.path})` : "";
  const issue = (
    first?.file ? `${basename(first.file)}${field}: ${first.message}` : message
  ).trimEnd();
  return /[!?]$/u.test(issue) ? issue : `${issue.replace(/\.+$/u, "")}.`;
}

const agentOnly = z.object({
  workers: z.object({ agent: workerAgentSchema.optional() }).optional(),
});

export function readConfiguredAgent(workspace: WorkspacePaths) {
  return inspect(() => loadYamlConfig(workspace.preferences, agentOnly)).value
    ?.workers?.agent;
}

export function cvVariantReferences({
  role_families,
  cv_language_variants,
  allow_unmatched_roles,
}: PreferencesConfig) {
  return [
    ...role_families.map(({ cv_variant }, index) => ({
      path: `role_families.${index}.cv_variant`,
      variant: cv_variant,
    })),
    ...Object.entries(cv_language_variants).map(([language, variant]) => ({
      path: `cv_language_variants.${language}`,
      variant,
    })),
    ...(allow_unmatched_roles
      ? [{ path: "allow_unmatched_roles", variant: "default" }]
      : []),
  ];
}

export function validateCVVariants(
  workspace: WorkspacePaths,
  preferences: PreferencesConfig,
  cv: CanonicalCV,
): void {
  const available = cvVariantNames(cv);
  const issues: ConfigIssue[] = [];
  for (const { path, variant } of cvVariantReferences(preferences)) {
    if (available.includes(variant)) continue;
    issues.push({
      file: workspace.preferences,
      path,
      message:
        path === "allow_unmatched_roles"
          ? 'Unmatched roles require a "default" CV variant.'
          : `Unknown CV variant "${variant}". Available variants: ${available.join(", ")}.`,
    });
  }
  if (issues.length) {
    throw new JafError(
      "INVALID_CONFIG",
      "Preferences reference unknown CV variants.",
      issues,
    );
  }
}

/**
 * A warning when park mode would park every posting: a populated
 * authorization map with no authorized country at all, or none among the
 * countries the geographies resolve to.
 */
export function sponsorshipWarning(
  profile: ProfileConfig,
  preferences: PreferencesConfig,
): string | undefined {
  const authorizations = profile.work_authorization;
  if (
    preferences.screening.unknown_sponsorship !== "park" ||
    !Object.keys(authorizations).length
  )
    return undefined;
  const fix = "Use queue to keep postings that do not rule out sponsorship.";
  if (!Object.values(authorizations).some((status) => status.authorized))
    return `screening.unknown_sponsorship is park and the candidate is authorized in no country, so screening will park every posting with a known location. ${fix}`;
  const aliases = preferences.geography_aliases;
  const countries = [
    ...new Set(
      preferences.geographies.flatMap(
        (place) =>
          placeCountries(place, aliases) ?? locationCountries(place, aliases),
      ),
    ),
  ];
  const authorized = (country: string) =>
    (
      authorizations[country] ??
      (country === "GB" ? authorizations.UK : undefined)
    )?.authorized === true;
  if (!countries.length || countries.some(authorized)) return undefined;
  return `screening.unknown_sponsorship is park and the candidate is authorized in none of the geographies, so screening will park every posting located in them. ${fix}`;
}

/**
 * A warning when the agent fit review runs without profile skills, the facts
 * it compares mandatory posting requirements against.
 */
export function fitReviewWarning(
  profile: ProfileConfig,
  preferences: PreferencesConfig,
): string | undefined {
  if (preferences.screening.fit_review !== "agent" || profile.skills.length)
    return undefined;
  return "screening.fit_review is agent but profile.yaml has no skills, so the fit review judges required skills from the headline, about_me, education and experience claims alone. Add the core technologies, domains and credentials the CV evidences as profile skills.";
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
  const hasDatabase = existsSync(workspace.db);
  const agent = hasDatabase
    ? (inspect(() => loadPreferences(workspace)).value?.workers.agent ??
      readConfiguredAgent(workspace))
    : undefined;
  const prerequisites = checkPrerequisites(agent);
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

  let warning: string | undefined;
  let fitWarning: string | undefined;
  let conflicts: string[] | undefined;
  const config = await runCheck(() => {
    const { profile, preferences } = loadConfig(workspace);
    conflicts = titleExclusionConflicts(preferences);
    validateCVVariants(
      workspace,
      preferences,
      loadCVSource(workspace, profile).cv,
    );
    assertRealProfile(workspace, profile);
    warning = sponsorshipWarning(profile, preferences);
    fitWarning = fitReviewWarning(profile, preferences);
    return "Workspace configuration is valid.";
  }, "Correct the reported YAML files and run jaf doctor.");
  const screening: Check | undefined =
    config.status !== "ok"
      ? undefined
      : warning
        ? {
            status: "warn",
            detail: warning,
            fix: "Set screening.unknown_sponsorship to queue or add work_authorization for a geography, with the user's consent.",
          }
        : {
            status: "ok",
            detail: "Screening can pass postings in the geographies.",
          };
  const fitReview: Check | undefined =
    config.status !== "ok"
      ? undefined
      : fitWarning
        ? {
            status: "warn",
            detail: fitWarning,
            fix: "Fill profile.yaml skills from the CV with the user, then run jaf screen.",
          }
        : { status: "ok", detail: "The fit review has the facts it needs." };
  const database: Check = !hasDatabase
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
  // Present only when the configuration is valid.
  const exclusions: Check | undefined =
    conflicts === undefined || config.status !== "ok"
      ? undefined
      : conflicts.length
        ? {
            status: "warn",
            detail: conflicts.join(" "),
            fix: "Narrow the exclusion or drop the role family title if this is not intended.",
          }
        : {
            status: "ok",
            detail: "No title exclusion matches a role family title.",
          };
  return {
    ...prerequisites,
    config,
    ...(screening ? { screening } : {}),
    ...(fitReview ? { fit_review: fitReview } : {}),
    ...(exclusions ? { exclusions } : {}),
    database,
    browser,
  };
}
