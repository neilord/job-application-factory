import { execFileSync } from "node:child_process";
import { join } from "node:path";

const windows = process.platform === "win32";
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";

function signal(pid: number, value: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, value);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

export function processIdentity(pid: number): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !signal(pid, 0)) return;
  try {
    if (windows) {
      const script = `$p=Get-Process -Id ${pid} -ErrorAction Stop; $p.StartTime.ToUniversalTime().Ticks`;
      return (
        execFileSync(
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
            timeout: 5_000,
            windowsHide: true,
            stdio: ["ignore", "pipe", "ignore"],
          },
        ).trim() || undefined
      );
    }
    const output = execFileSync(
      "/bin/ps",
      ["-p", String(pid), "-o", "stat=", "-o", "lstart="],
      { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const match = output.match(/^([^\s]+)\s+(.+)$/);
    if (match && !match[1]?.startsWith("Z")) return match[2];
  } catch (error) {
    // ps and Get-Process exit nonzero when the target exits during inspection.
    if ((error as { status?: number }).status === 1 && !signal(pid, 0)) return;
    throw error;
  }
}

export function killOrphan(pid: number, identity: string): void {
  const live = processIdentity(pid);
  if (live && live !== identity) return;
  if (!windows) {
    // A surviving tool can still be in this group after its leader exits.
    signal(-pid, "SIGKILL");
  } else if (live) {
    try {
      execFileSync(
        join(systemRoot, "System32", "taskkill.exe"),
        ["/pid", String(pid), "/t", "/f"],
        { timeout: 5_000, windowsHide: true, stdio: "ignore" },
      );
    } catch (error) {
      if (processIdentity(pid) === identity) throw error;
    }
  }
}
