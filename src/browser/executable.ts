import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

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

export function findOnPath(names: string[]): string | undefined {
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

export function findChrome(): string | undefined {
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
