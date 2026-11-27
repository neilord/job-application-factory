import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { loadConfig, type WorkspacePaths } from "../config/index.js";
import { asJafError } from "./command.js";

interface Check {
  status: "ok" | "warning" | "error";
  message: string;
  details?: unknown;
}

function executable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(
      path,
      process.platform === "win32" ? constants.F_OK : constants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}

function findOnPath(names: string[]): string | undefined {
  const directories = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";")
      : [""];
  for (const directory of directories) {
    for (const name of names) {
      for (const extension of extensions) {
        const path = join(
          directory.replace(/^"(.*)"$/, "$1"),
          name + extension,
        );
        if (executable(path)) return path;
      }
    }
  }
}

function findChrome(): string | undefined {
  if (process.platform === "darwin") {
    const bundle = join(
      "Google Chrome.app",
      "Contents",
      "MacOS",
      "Google Chrome",
    );
    const paths = [
      join("/Applications", bundle),
      join(homedir(), "Applications", bundle),
    ];
    return paths.find(executable) ?? findOnPath(["google-chrome", "chromium"]);
  }
  if (process.platform === "win32") {
    const roots = [
      process.env.ProgramW6432,
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.LOCALAPPDATA,
    ];
    const paths = roots
      .filter((root): root is string => Boolean(root))
      .map((root) =>
        join(root, "Google", "Chrome", "Application", "chrome.exe"),
      );
    return paths.find(executable) ?? findOnPath(["chrome", "chromium"]);
  }
  return findOnPath([
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ]);
}

function toolCheck(name: string, path: string | undefined): Check {
  return path
    ? { status: "ok", message: `${name} found.`, details: { path } }
    : { status: "warning", message: `${name} was not found.` };
}

export function checkTools(): Record<"codex" | "claude" | "chrome", Check> {
  return {
    codex: toolCheck("Codex CLI", findOnPath(["codex"])),
    claude: toolCheck("Claude CLI", findOnPath(["claude"])),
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
    loadConfig(workspace);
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
  return { node, config, database, ...checkTools() };
}
