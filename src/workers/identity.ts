import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { JafError } from "../errors.js";

const windows = process.platform === "win32";
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const require = createRequire(import.meta.url);

export const unknownIdentity = Symbol("unknown process identity");
type Identity = string | typeof unknownIdentity | undefined;

interface Koffi {
  load(path: string): {
    func<T extends (...args: never[]) => unknown>(declaration: string): T;
  };
}

export function processIdentityError(message: string): JafError {
  const hint = windows
    ? " On Windows, install or repair the optional koffi dependency."
    : "";
  return new JafError("CONFLICT", `${message}${hint}`);
}

function signal(pid: number, value: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, value);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

function possiblyAlive(pid: number): boolean {
  try {
    return signal(pid, 0);
  } catch {
    return true;
  }
}

function loadWindowsProcessApi() {
  try {
    const koffi = require("koffi") as Koffi;
    const kernel = koffi.load(join(systemRoot, "System32", "kernel32.dll"));
    return {
      open: kernel.func<
        (access: number, inherit: number, pid: number) => unknown
      >(
        "void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)",
      ),
      wait: kernel.func<(handle: unknown, timeout: number) => number>(
        "uint32_t __stdcall WaitForSingleObject(void *handle, uint32_t timeout)",
      ),
      times: kernel.func<
        (
          handle: unknown,
          created: Buffer,
          exited: Buffer,
          kernel: Buffer,
          user: Buffer,
        ) => number
      >(
        "int __stdcall GetProcessTimes(void *handle, void *created, void *exited, void *kernel, void *user)",
      ),
      close: kernel.func<(handle: unknown) => number>(
        "int __stdcall CloseHandle(void *handle)",
      ),
    };
  } catch {
    return null;
  }
}

let windowsProcessApi: ReturnType<typeof loadWindowsProcessApi> | undefined;

function powershellIdentity(pid: number, orphanIdentity?: string): Identity {
  const canMatch = orphanIdentity !== undefined && /^\d+$/.test(orphanIdentity);
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$p = Get-Process -Id ${pid}`,
    // Keep the process handle open across verification and taskkill.
    ...(canMatch ? ["$null = $p.Handle"] : []),
    "$identity = $p.StartTime.ToUniversalTime().Ticks.ToString([cultureinfo]::InvariantCulture)",
    ...(canMatch
      ? [
          `if ($identity -ceq '${orphanIdentity}' -and !$p.HasExited) {`,
          `  & (Join-Path ([Environment]::SystemDirectory) 'taskkill.exe') /pid ${pid} /t /f | Out-Null`,
          "  if ($LASTEXITCODE -ne 0 -and !$p.HasExited) { exit 1 }",
          "}",
        ]
      : []),
    "$identity",
  ].join("\n");
  try {
    const output = execFileSync(
      join(
        systemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        encoding: "utf8",
        timeout: 20_000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    if (/^\d+$/.test(output)) return output;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT")
      return unknownIdentity;
  }
  return possiblyAlive(pid) ? unknownIdentity : undefined;
}

function windowsIdentity(pid: number, orphanIdentity?: string): Identity {
  if (!possiblyAlive(pid)) return;
  if (windowsProcessApi === undefined)
    windowsProcessApi = loadWindowsProcessApi();
  const api = windowsProcessApi;
  if (!api) return powershellIdentity(pid, orphanIdentity);

  const processQueryLimitedInformation = 0x1000;
  const synchronize = 0x100000;
  const handle: unknown = api.open(
    processQueryLimitedInformation | synchronize,
    0,
    pid,
  );
  if (!handle) return possiblyAlive(pid) ? unknownIdentity : undefined;
  try {
    const wait = api.wait(handle, 0);
    const waitObject0 = 0;
    const waitTimeout = 258;
    if (wait === waitObject0) return;
    if (wait !== waitTimeout) return unknownIdentity;
    const created = Buffer.alloc(8);
    if (
      !api.times(
        handle,
        created,
        Buffer.alloc(8),
        Buffer.alloc(8),
        Buffer.alloc(8),
      )
    )
      return unknownIdentity;
    // Convert the FILETIME epoch to .NET ticks for existing registry entries.
    const identity = String(
      created.readBigUInt64LE() + 504_911_232_000_000_000n,
    );
    if (identity === orphanIdentity) {
      try {
        // Keep the verified process handle open until taskkill has finished.
        execFileSync(
          join(systemRoot, "System32", "taskkill.exe"),
          ["/pid", String(pid), "/t", "/f"],
          { timeout: 5_000, windowsHide: true, stdio: "ignore" },
        );
      } catch {
        const current = processIdentity(pid);
        if (current === identity || current === unknownIdentity)
          throw processIdentityError(
            `Could not stop orphaned worker PID ${pid}.`,
          );
      }
    }
    return identity;
  } finally {
    api.close(handle);
  }
}

export function processIdentity(pid: number): Identity {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  if (windows) return windowsIdentity(pid);
  if (!possiblyAlive(pid)) return;
  try {
    const output = execFileSync(
      "/bin/ps",
      ["-p", String(pid), "-o", "stat=", "-o", "lstart="],
      { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const match = output.match(/^([^\s]+)\s+(.+)$/);
    if (match) return match[1]?.startsWith("Z") ? undefined : match[2];
  } catch {
    // The process may have exited between the liveness probe and ps.
  }
  return possiblyAlive(pid) ? unknownIdentity : undefined;
}

export function killOrphan(pid: number, identity: string): void {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;

  function requireKnown(live: Identity): void {
    if (live === unknownIdentity)
      throw processIdentityError(
        `Could not verify orphaned worker PID ${pid}.`,
      );
  }

  if (!windows) {
    const live = processIdentity(pid);
    // A surviving tool can still be in this group after its leader exits.
    requireKnown(live);
    if (live === undefined || live === identity) signal(-pid, "SIGKILL");
    return;
  }

  requireKnown(windowsIdentity(pid, identity));
}
