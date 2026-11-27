import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  answersSchema,
  assertRealProfile,
  loadYamlConfig,
  preferencesSchema,
  profileSchema,
  type WorkspacePaths,
} from "../config/index.js";
import { listCVs, loadCVSource } from "../cv/index.js";
import type { ClaimCaps } from "../store/types.js";
import { asJafError } from "./command.js";
import {
  checkPassed,
  checkPrerequisites,
  validateRoleVariants,
} from "./health.js";

interface Step {
  id: string;
  status: "done" | "todo" | "optional";
  detail: string;
  command?: string;
}

const emailOnly = preferencesSchema.pick({ email: true }).strip();
const templatePreferences = fileURLToPath(
  new URL("../../templates/preferences.example.yaml", import.meta.url),
);

function inspect<T>(read: () => T): { value?: T; issue?: string } {
  try {
    return { value: read() };
  } catch (error) {
    const { message, details } = asJafError(error);
    const first = Array.isArray(details) ? details[0] : undefined;
    return { issue: first?.path ? `${first.path}: ${first.message}` : message };
  }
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

export async function setupStatus(workspace: WorkspacePaths) {
  const missingPrerequisites = Object.values(checkPrerequisites()).filter(
    (check) => !checkPassed(check),
  );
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
  const preferences = hasDatabase
    ? inspect(() => loadYamlConfig(workspace.preferences, preferencesSchema))
    : undefined;
  const cvSource = candidate
    ? inspect(() => loadCVSource(workspace, candidate)).value
    : undefined;
  const configured = preferences?.value;
  const preferenceCheck = configured
    ? inspect(() => {
        if (cvSource) validateRoleVariants(workspace, configured, cvSource.cv);
        const template = loadYamlConfig(templatePreferences, preferencesSchema);
        return configured.role_families.some(
          (family) =>
            !template.role_families.some((example) =>
              isDeepStrictEqual(family, example),
            ),
        );
      })
    : undefined;
  const email = hasDatabase
    ? (configured?.email ??
      inspect(() => loadYamlConfig(workspace.preferences, emailOnly)).value
        ?.email)
    : undefined;

  const [progress, builds, browser] = await Promise.all([
    hasDatabase
      ? readProgress(workspace, configured?.caps).catch(() => undefined)
      : undefined,
    candidate && cvSource
      ? listCVs(workspace, candidate, cvSource).catch(() => [])
      : [],
    stat(workspace.browser).catch(() => undefined),
  ]);
  const workspaceStep = step(
    "workspace",
    progress !== undefined,
    "Workspace initialized.",
    hasDatabase ? "Check the workspace database." : "Initialize the workspace.",
    hasDatabase ? "jaf doctor" : "jaf init",
  );
  const steps: Step[] = [
    step(
      "prerequisites",
      missingPrerequisites.length === 0,
      "Node.js, Chrome, and an agent CLI are available.",
      missingPrerequisites.map(({ fix }) => fix).join(" "),
    ),
    workspaceStep,
    step(
      "profile",
      profileCheck?.value === true,
      "Profile is valid and personalized.",
      profileCheck?.issue ??
        profile?.issue ??
        "Edit profile.yaml with your information.",
    ),
    step(
      "answers",
      answers?.value !== undefined,
      "Standing answers are valid.",
      answers?.issue ?? "Review answers.yaml.",
    ),
    step(
      "preferences",
      preferenceCheck?.value === true,
      "Preferences are valid and a role family is customized.",
      preferenceCheck?.issue ??
        preferences?.issue ??
        "Customize at least one role family in preferences.yaml.",
    ),
    step(
      "cv",
      builds.length > 0,
      "A usable PDF CV is available.",
      "Build a current generated CV or configure a supplied PDF.",
      "jaf cv build",
    ),
    optionalStep(
      "browser",
      browser?.isDirectory() === true,
      "The dedicated browser profile exists.",
      "Create a dedicated profile with jaf browser start.",
    ),
    optionalStep(
      "email",
      email !== undefined,
      email?.enabled
        ? "An email provider is configured."
        : "Email integration is disabled.",
      "Configure an email provider if you need email verification.",
    ),
    step(
      "boards",
      progress?.boards === true,
      "A public ATS board is registered.",
      "Find and register a public job board.",
      "jaf scout",
    ),
    step(
      "postings",
      progress?.postings === true,
      "At least one posting has been discovered.",
      "Discover postings on the registered boards.",
      "jaf discover",
    ),
    step(
      "queue",
      progress?.queued === true,
      "A screened and ranked job is claimable.",
      progress?.stopped
        ? "Resume the stopped workspace."
        : "Screen and rank jobs to populate the queue.",
      progress?.stopped ? "jaf resume" : "jaf screen && jaf rank",
    ),
    step(
      "first_application",
      progress?.first_application === true,
      "An application outcome is recorded.",
      "Claim a queued job and record its outcome.",
      "jaf next --claim --worker setup",
    ),
    {
      id: "workers",
      status: "optional",
      detail: "Start a supervisor with jaf workers start if needed.",
    },
  ];
  const pending = hasDatabase
    ? steps.find(({ status }) => status === "todo")
    : workspaceStep;
  return {
    complete: pending === undefined,
    next: pending
      ? {
          step: pending.id,
          detail: pending.detail,
          ...(pending.command === undefined
            ? {}
            : { command: pending.command }),
        }
      : null,
    steps: steps.map(({ id, status, detail }) => ({ id, status, detail })),
  };
}
