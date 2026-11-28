import { existsSync, lstatSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  answersSchema,
  assertRealProfile,
  loadYamlConfig,
  type PreferencesConfig,
  type ProfileConfig,
  preferencesSchema,
  profileSchema,
  type WorkspacePaths,
} from "../config/index.js";
import { checkCVVariant, cvVariantNames, loadCVSource } from "../cv/index.js";
import { type CanonicalCV, cvSchema } from "../cv/schema.js";
import type { ClaimCaps } from "../store/types.js";
import {
  checkPassed,
  checkPrerequisites,
  cvVariantReferences,
  describeIssue,
  inspect,
  readConfiguredAgent,
  validateCVVariants,
} from "./health.js";

interface Step {
  id: string;
  status: "done" | "todo" | "optional";
  detail: string;
  command?: string;
  warnings?: string[];
}

const emailOnly = preferencesSchema.pick({ email: true }).strip();
const templates = new URL("../../templates/", import.meta.url);
const templatePath = (name: string) =>
  fileURLToPath(new URL(`${name}.example.yaml`, templates));

// Warn only about the template's fictional candidate facts. Defaults such as
// ranking weights or worker settings are meant to be kept.
const profileFactKeys = [
  "identity",
  "location",
  "links",
  "work_authorization",
  "availability",
  "languages",
  "education",
  "experience_claims",
  "salary",
  "about_me",
];
const preferenceFactKeys = ["geographies"];

function isEmptyExample(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (Array.isArray(value) && value.length === 0) ||
    (isRecord(value) && Object.keys(value).length === 0)
  );
}

function templateWarnings(
  prefix: string,
  values: Record<string, unknown>,
  template: Record<string, unknown>,
  keys?: string[],
): string[] {
  return Object.entries(template).flatMap(([key, example]) => {
    if (
      (keys && !keys.includes(key)) ||
      key.endsWith("_policy") ||
      typeof example === "boolean"
    )
      return [];
    if (isEmptyExample(example)) return [];
    const value = values[key];
    const path = `${prefix}.${key}`;
    if (isRecord(value) && isRecord(example))
      return templateWarnings(path, value, example);
    return isDeepStrictEqual(value, example)
      ? [`${path} still matches the shipped template.`]
      : [];
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function step(
  id: string,
  done: boolean,
  doneDetail: string,
  todoDetail: string,
  command?: string,
): Step {
  return done
    ? { id, status: "done", detail: doneDetail }
    : {
        id,
        status: "todo",
        detail: todoDetail,
        ...(command === undefined ? {} : { command }),
      };
}

function optionalStep(
  id: string,
  done: boolean,
  doneDetail: string,
  optionalDetail: string,
): Step {
  return {
    id,
    status: done ? "done" : "optional",
    detail: done ? doneDetail : optionalDetail,
  };
}

async function readProgress(workspace: WorkspacePaths, caps?: ClaimCaps) {
  const { Store } = await import("../store/index.js");
  const store = Store.openReadOnly(workspace);
  try {
    return store.setupProgress(caps);
  } finally {
    store.close();
  }
}

// Any fictional entry or summary left from the template would be rendered
// into the candidate's PDFs, so a partial edit still counts as the example.
export function templateCVContent(
  cv: CanonicalCV,
  template: CanonicalCV,
): string[] {
  const titles = new Set(
    template.sections.flatMap(({ entries }) =>
      entries.map(({ title }) => title),
    ),
  );
  return [
    ...(template.summary !== undefined && cv.summary === template.summary
      ? ["summary"]
      : []),
    ...cv.sections.flatMap(({ entries }, section) =>
      entries.flatMap(({ title }, entry) =>
        titles.has(title) ? [`sections.${section}.entries.${entry}`] : [],
      ),
    ),
  ];
}

async function cvStep(
  workspace: WorkspacePaths,
  profile: ProfileConfig,
  source: ReturnType<typeof loadCVSource>,
  preferences?: PreferencesConfig,
): Promise<Step> {
  const example = templateCVContent(
    source.cv,
    loadYamlConfig(templatePath("cv"), cvSchema),
  );
  if (example.length)
    return step(
      "cv",
      false,
      "",
      `cv.yaml still contains the shipped example (${example.join(", ")}). Replace it with the candidate's CV, then run jaf cv build.`,
    );
  const available = cvVariantNames(source.cv);
  const required = preferences
    ? [
        ...new Set(
          cvVariantReferences(preferences).map(({ variant }) => variant),
        ),
      ]
    : available;
  const check = async (name: string) => {
    try {
      return await checkCVVariant(workspace, profile, source, name);
    } catch (error) {
      const variant = source.cv.variants[name];
      const fix =
        variant && "file" in variant
          ? " Supply a readable PDF of at most 5 MiB at the configured path or correct the path."
          : "";
      return { issue: `${describeIssue(error)}${fix}` };
    }
  };
  const results = await Promise.all(required.map(check));
  const failures = results.flatMap((result, index) =>
    "issue" in result ? [`${required[index]}: ${result.issue}`] : [],
  );
  if (!failures.length) {
    const detail = required.length
      ? `Current PDF CVs: ${required.join(", ")}.`
      : "No CV variants are referenced by preferences.yaml.";
    return step("cv", true, detail, "");
  }
  const rebuildable = (result: Awaited<ReturnType<typeof check>>) =>
    "build" in result || ("rebuild" in result && result.rebuild === true);
  let canBuild = results.every(rebuildable);
  if (canBuild) {
    // The unqualified build command also checks variants outside setup's scope.
    const others = await Promise.all(
      available.filter((name) => !required.includes(name)).map(check),
    );
    canBuild = others.every(rebuildable);
  }
  if (
    !canBuild &&
    results.some((result) => "rebuild" in result && result.rebuild)
  )
    failures.push(
      "Build the affected generated variants individually with jaf cv build --variant <name>.",
    );
  return step(
    "cv",
    false,
    "",
    `${failures.join(" ")}${canBuild ? " Run jaf cv build." : ""}`,
    canBuild ? "jaf cv build" : undefined,
  );
}

export async function setupStatus(workspace: WorkspacePaths) {
  const hasDatabase = existsSync(workspace.db);
  const profile = hasDatabase
    ? inspect(() => loadYamlConfig(workspace.profile, profileSchema))
    : undefined;
  const candidate = profile?.value;
  const profileCheck = candidate
    ? inspect(() => {
        assertRealProfile(workspace, candidate);
        return true;
      })
    : undefined;
  const answers = hasDatabase
    ? inspect(() => loadYamlConfig(workspace.answers, answersSchema))
    : undefined;
  const templateAnswers =
    answers?.value !== undefined &&
    isDeepStrictEqual(
      answers.value,
      loadYamlConfig(templatePath("answers"), answersSchema),
    );
  const preferences = hasDatabase
    ? inspect(() => loadYamlConfig(workspace.preferences, preferencesSchema))
    : undefined;
  const configured = preferences?.value;
  const agent = hasDatabase
    ? (configured?.workers.agent ?? readConfiguredAgent(workspace))
    : undefined;
  const missingPrerequisites = Object.values(checkPrerequisites(agent)).filter(
    (check) => !checkPassed(check),
  );
  const cv = candidate
    ? inspect(() => loadCVSource(workspace, candidate))
    : undefined;
  const cvSource = cv?.value;
  const template = loadYamlConfig(
    templatePath("preferences"),
    preferencesSchema,
  );
  const isTemplateFamily = (
    family: PreferencesConfig["role_families"][number],
  ) =>
    template.role_families.some((example) =>
      isDeepStrictEqual(family, example),
    );
  const preferenceCheck =
    configured && cvSource
      ? inspect(() => {
          validateCVVariants(workspace, configured, cvSource.cv);
          return configured.role_families.some(
            (family) => !isTemplateFamily(family),
          );
        })
      : undefined;
  const email = hasDatabase
    ? (configured?.email ??
      inspect(() => loadYamlConfig(workspace.preferences, emailOnly)).value
        ?.email)
    : undefined;

  const [progress, checkedCV, browser, supervisorLog] = await Promise.all([
    hasDatabase
      ? readProgress(workspace, configured?.caps).catch(() => undefined)
      : undefined,
    candidate && cvSource
      ? cvStep(workspace, candidate, cvSource, configured)
      : step(
          "cv",
          false,
          "",
          cv?.issue
            ? `Fix the CV source: ${cv.issue}`
            : "Configure profile.yaml so jaf can locate the CV source.",
        ),
    stat(workspace.browser).catch(() => undefined),
    readFile(join(workspace.logs, "workers.log"), "utf8").catch(() => ""),
  ]);
  const last = progress?.lastSupervised;
  const count = progress?.claimable ?? 0;
  const queueDetail = `${count} claimable ${count === 1 ? "job" : "jobs"}.`;
  const queueRemedy = progress?.stopped
    ? "The workspace is stopped."
    : !progress?.queued
      ? "Run jaf discover, jaf screen, and jaf rank to build the queue."
      : progress.dailyCapBlocksClaims
        ? configured?.caps.daily === 0
          ? "The daily cap is zero. Ask the user before changing it."
          : "The daily cap is reached. Wait for the cap to reset."
        : count === 0
          ? "The queue is empty. Run jaf discover, jaf screen, and jaf rank for more jobs."
          : "";
  const queueHealth = [queueDetail, queueRemedy].filter(Boolean).join(" ");
  const workspaceStep = step(
    "workspace",
    progress !== undefined,
    "Workspace initialized.",
    hasDatabase ? "Check the workspace database." : "Initialize the workspace.",
    hasDatabase ? "jaf doctor" : "jaf init",
  );
  const preferencesDetail =
    cv?.value === undefined && hasDatabase
      ? `cv.yaml must load before CV variants can be checked: ${cv?.issue ?? profile?.issue ?? "the CV source path is unavailable."}`
      : (preferenceCheck?.issue ??
        preferences?.issue ??
        "Customize at least one role family in preferences.yaml.");
  const steps: Step[] = [
    step(
      "prerequisites",
      missingPrerequisites.length === 0,
      agent
        ? `Node.js, Chrome, and the configured agent CLI (${agent}) are available.`
        : "Node.js, Chrome, and an agent CLI are available.",
      missingPrerequisites.map(({ fix }) => fix).join(" "),
    ),
    workspaceStep,
    {
      ...step(
        "profile",
        profileCheck?.value === true,
        "Profile is valid and personalized.",
        profileCheck?.issue ??
          profile?.issue ??
          "Edit profile.yaml with your information.",
      ),
      warnings: candidate
        ? templateWarnings(
            "profile",
            candidate,
            loadYamlConfig(templatePath("profile"), profileSchema),
            profileFactKeys,
          )
        : [],
    },
    step(
      "answers",
      answers?.value !== undefined && !templateAnswers,
      "Standing answers are valid and personalized.",
      answers?.issue ??
        "Replace the shipped example in answers.yaml with confirmed answers.",
    ),
    checkedCV,
    {
      ...step(
        "preferences",
        preferenceCheck?.value === true,
        "Preferences are valid and a role family is customized.",
        preferencesDetail,
      ),
      warnings: configured
        ? [
            ...templateWarnings(
              "preferences",
              { ...configured, role_families: undefined },
              template,
              preferenceFactKeys,
            ),
            ...configured.role_families.flatMap((family, index) =>
              isTemplateFamily(family)
                ? [
                    `preferences.role_families.${index} still matches the shipped template.`,
                  ]
                : [],
            ),
          ]
        : [],
    },
    step(
      "boards",
      progress?.boards === true,
      "A public ATS board is registered or a posting was added manually.",
      "Find and register a public job board.",
      "jaf scout",
    ),
    step(
      "postings",
      progress?.postings === true,
      "At least one posting has been discovered or added manually.",
      "Discover postings on the registered boards.",
      "jaf discover",
    ),
    step(
      "queue",
      progress?.queued === true,
      queueHealth,
      queueHealth,
      "jaf discover && jaf screen && jaf rank",
    ),
    step(
      "browser",
      browser?.isDirectory() === true,
      "The dedicated browser profile exists.",
      "Create the dedicated browser profile.",
      "jaf browser start",
    ),
    step(
      "first_application",
      progress?.first_application === true,
      "An application submit outcome is recorded.",
      last
        ? `The last supervised claim ended as ${last.status}${last.reason ? ` (${last.reason})` : ""}. Claim another job.`
        : "Claim a queued job and record a submit outcome.",
      "jaf next --claim --worker operator",
    ),
    optionalStep(
      "email",
      email?.enabled === true && Boolean(email.provider),
      "An email provider is configured.",
      "Configure an email provider if you need email verification.",
    ),
    optionalStep(
      "workers",
      /^\S+ Supervisor \d+ started for \d+ (?:codex|claude) workers\.$/m.test(
        supervisorLog,
      ),
      "A worker supervisor has run.",
      "Start a supervisor with jaf workers start if needed.",
    ),
  ];
  const pending = steps.find(({ status }) => status === "todo");
  const next = lstatSync(workspace.stop, { throwIfNoEntry: false })
    ? {
        step: "stopped",
        detail:
          "The user stopped this workspace with jaf stop. Ask the user before running jaf resume.",
      }
    : pending
      ? {
          step: pending.id,
          detail: pending.detail,
          ...(pending.command === undefined
            ? {}
            : { command: pending.command }),
        }
      : null;
  return {
    complete: next === null,
    next,
    steps: steps.map(({ id, status, detail, warnings }) => ({
      id,
      status,
      detail,
      ...(warnings === undefined ? {} : { warnings }),
    })),
  };
}
