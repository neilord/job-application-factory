import { constants, copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface WorkspacePaths {
  root: string;
  db: string;
  stop: string;
  rehearsal: string;
  profile: string;
  answers: string;
  preferences: string;
  cv: string;
  logs: string;
  screenshots: string;
  browser: string;
}

export function resolveWorkspace(
  root = process.env.JAF_HOME || join(homedir(), ".jaf"),
): WorkspacePaths {
  root = resolve(root);
  return {
    root,
    db: join(root, "jaf.db"),
    stop: join(root, "STOP"),
    rehearsal: join(root, "REHEARSAL"),
    profile: join(root, "profile.yaml"),
    answers: join(root, "answers.yaml"),
    preferences: join(root, "preferences.yaml"),
    cv: join(root, "cv"),
    logs: join(root, "logs"),
    screenshots: join(root, "screenshots"),
    browser: join(root, "chrome"),
  };
}

const templates = new URL("../../templates/", import.meta.url);

export function prepareWorkspace(workspace: WorkspacePaths): string[] {
  for (const directory of [
    workspace.root,
    workspace.cv,
    workspace.logs,
    workspace.screenshots,
  ]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  const copied: string[] = [];
  for (const name of readdirSync(templates).sort()) {
    if (!name.endsWith(".example.yaml")) continue;
    const target = name.replace(".example.yaml", ".yaml");
    try {
      copyFileSync(
        new URL(name, templates),
        join(workspace.root, target),
        constants.COPYFILE_EXCL,
      );
      copied.push(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  return copied;
}
