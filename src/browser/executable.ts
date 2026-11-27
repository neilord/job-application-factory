import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

interface ResolverOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  node?: string | null;
  isExecutable?: (path: string) => boolean;
  readText?: (path: string) => string;
}

interface Executable {
  path: string;
  command: string;
  args: string[];
}

const nativeExtensions = new Set([".exe", ".com"]);
const batchExtensions = new Set([".cmd", ".bat"]);
const nodeExtensions = new Set([".js", ".mjs", ".cjs"]);

function isFile(path: string, mode: number): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, mode);
    return true;
  } catch {
    return false;
  }
}

function windowsEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return (
    env[name] ??
    Object.entries(env).find(
      ([key]) => key.toUpperCase() === name.toUpperCase(),
    )?.[1]
  );
}

function shimRelative(shim: string, target: string): string | null {
  const relative = /^%(?:dp0%|~dp0)[\\/]?([^%"\r\n]+)$/i.exec(target)?.[1];
  return relative ? win32.resolve(win32.dirname(shim), relative) : null;
}

function shimExecutable(shim: string, target: string): string | null {
  return (
    shimRelative(shim, target) ??
    (win32.isAbsolute(target) && !target.includes("%") ? target : null)
  );
}

// Resolve the executable or script directly and pass arguments to it as argv.
// Arbitrary batch scripts need cmd.exe, so only recognize simple forwarding shims.
function resolveBatch(
  path: string,
  source: string,
  node: string | null,
  isExecutable: (path: string) => boolean,
): Executable | undefined {
  const direct = /(?:^|&)\s*@?"([^"\r\n]+)"[ \t]+%\*[ \t]*$/im.exec(
    source,
  )?.[1];
  if (direct) {
    const target = shimExecutable(path, direct);
    if (
      target &&
      nativeExtensions.has(win32.extname(target).toLowerCase()) &&
      isExecutable(target)
    )
      return { path, command: target, args: [] };
  }
  if (!node) return;
  // cmd-shim may try a shim-relative node.exe first and fall back to `node`
  // (IF EXIST ... ELSE ...), so take the first launcher line that resolves.
  for (const [, launcher, entry] of source.matchAll(
    /(?:^|&)\s*@?(node(?:\.exe)?|"[^"\r\n]+")[ \t]+"([^"\r\n]+)"[ \t]+%\*[ \t]*$/gim,
  )) {
    if (!launcher || !entry) continue;
    const script = shimRelative(path, entry);
    if (!script || !nodeExtensions.has(win32.extname(script).toLowerCase()))
      continue;
    let command = node;
    if (!/^(?:node(?:\.exe)?|"%_prog%")$/i.test(launcher)) {
      const target = shimExecutable(path, launcher.slice(1, -1));
      if (!target || win32.basename(target).toLowerCase() !== "node.exe")
        continue;
      if (!isExecutable(target)) continue;
      command = target;
    }
    if (isExecutable(script)) return { path, command, args: [script] };
  }
}

export function resolveExecutable(
  names: string[],
  {
    platform = process.platform,
    env = process.env,
    node = process.execPath,
    isExecutable = (path) =>
      isFile(path, platform === "win32" ? constants.R_OK : constants.X_OK),
    readText = (path) => readFileSync(path, "utf8"),
  }: ResolverOptions = {},
): Executable | undefined {
  const windows = platform === "win32";
  const paths = windows ? win32 : posix;
  const pathValue = windows ? windowsEnv(env, "PATH") : env.PATH;
  const directories = (pathValue ?? "").split(paths.delimiter).filter(Boolean);
  const pathext = (windowsEnv(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
    .toLowerCase()
    .split(";")
    .map((extension) => extension.trim());
  const extensions = windows
    ? [
        ...pathext.filter((extension) => nativeExtensions.has(extension)),
        ...pathext.filter((extension) => batchExtensions.has(extension)),
      ]
    : [""];
  for (const directory of directories) {
    for (const name of names) {
      for (const extension of extensions) {
        const path = paths.resolve(
          directory.replace(/^"(.*)"$/, "$1"),
          name + extension,
        );
        if (!isExecutable(path)) continue;
        if (!batchExtensions.has(extension))
          return { path, command: path, args: [] };
        try {
          const resolved = resolveBatch(
            path,
            readText(path),
            node,
            isExecutable,
          );
          if (resolved) return resolved;
        } catch {
          // Continue if the wrapper cannot be read.
        }
      }
    }
  }
}

export function findChrome(options: ResolverOptions = {}): string | undefined {
  const {
    platform = process.platform,
    env = process.env,
    home = homedir(),
    isExecutable = (path) =>
      isFile(path, platform === "win32" ? constants.R_OK : constants.X_OK),
  } = options;
  const lookup = (names: string[]) =>
    resolveExecutable(names, { ...options, node: null })?.command;
  if (platform === "darwin") {
    const paths = ["Google Chrome", "Chromium"].flatMap((name) => [
      posix.join("/Applications", `${name}.app`, "Contents", "MacOS", name),
      posix.join(
        home,
        "Applications",
        `${name}.app`,
        "Contents",
        "MacOS",
        name,
      ),
    ]);
    return paths.find(isExecutable) ?? lookup(["google-chrome", "chromium"]);
  }
  if (platform === "win32") {
    const paths = [
      "ProgramW6432",
      "ProgramFiles",
      "ProgramFiles(x86)",
      "LOCALAPPDATA",
    ]
      .map((name) => windowsEnv(env, name))
      .filter((root): root is string => Boolean(root))
      .map((root) =>
        win32.join(root, "Google", "Chrome", "Application", "chrome.exe"),
      );
    return paths.find(isExecutable) ?? lookup(["chrome", "chromium"]);
  }
  return lookup([
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ]);
}
