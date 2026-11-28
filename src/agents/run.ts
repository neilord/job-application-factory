import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { resolveExecutable } from "../browser/executable.js";
import { JafError } from "../errors.js";
import { scrubText } from "../export/privacy.js";

export type AgentKind = "codex" | "claude";
export type AgentPermission = "safe" | "scoped" | "unattended";
export interface RunAgentOptions {
  agent: AgentKind;
  prompt: string;
  cwd: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh";
  logFile?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  permission?: AgentPermission;
  captureOutput?: boolean;
  onSpawn?(pid: number): void;
  extraArgs?: string[];
  /** Directories outside cwd the agent must read, such as the packaged skill. */
  readDirs?: string[];
}
export interface AgentRun {
  pid: number;
  done: Promise<{
    exitCode: number | null;
    exitSignal?: NodeJS.Signals;
    usageLimited: boolean;
    output: string;
    stderrTail?: string;
  }>;
  kill(): void;
}

const windows = process.platform === "win32";
const usageLimits = {
  codex:
    /(?:hit your usage limit|usage[_ -]limit[_ -](?:reached|exceeded)|usage limit.{0,80}try again|out of (?:codex )?credits)/i,
  claude:
    /(?:hit your (?:usage |session |weekly )?limit|(?:usage|session|weekly) limit (?:reached|exceeded)|out of extra usage|credit balance is too low|rate_limit_error)/i,
};
const outputLimit = 5 * 1024 * 1024;
const stderrTailLimit = 64 * 1024;

export function findAgentCli(
  kind: AgentKind,
  env = process.env,
): string | null {
  return resolveExecutable([kind], { env })?.path ?? null;
}

export function runAgent(o: RunAgentOptions): AgentRun {
  o.signal?.throwIfAborted();
  const env = { ...process.env, ...o.env };
  if (windows && o.env) {
    for (const key of Object.keys(o.env)) {
      for (const inherited of Object.keys(env)) {
        if (key !== inherited && key.toLowerCase() === inherited.toLowerCase())
          delete env[inherited];
      }
    }
  }
  const binary = resolveExecutable([o.agent], { env });
  if (!binary)
    throw new JafError(
      "NOT_FOUND",
      `Could not find a launchable ${o.agent} on PATH.`,
    );
  const unattended = o.permission === "unattended";
  const scoped = o.permission === "scoped";
  const extra = o.extraArgs ?? [];
  const args =
    o.agent === "codex"
      ? [
          "exec",
          "--skip-git-repo-check",
          "-C",
          o.cwd,
          ...(o.model ? ["-m", o.model] : []),
          ...(o.effort
            ? ["-c", `model_reasoning_effort=${JSON.stringify(o.effort)}`]
            : []),
          ...(scoped
            ? [
                "--sandbox",
                "workspace-write",
                "-c",
                'approval_policy="never"',
                "-c",
                "sandbox_workspace_write.network_access=true",
              ]
            : []),
          ...(unattended ? ["--dangerously-bypass-approvals-and-sandbox"] : []),
          ...extra,
          "-",
        ]
      : [
          "-p",
          ...(o.model ? ["--model", o.model] : []),
          // dontAsk denies reads outside the working directories.
          ...(o.readDirs ?? []).flatMap((dir) => ["--add-dir", dir]),
          ...(scoped
            ? [
                "--permission-mode",
                "dontAsk",
                "--allowedTools",
                "Bash(jaf *)",
                "Edit(./**)",
              ]
            : []),
          ...(unattended ? ["--dangerously-skip-permissions"] : []),
          ...extra,
        ];

  const log =
    o.logFile === undefined ? undefined : openSync(o.logFile, "a", 0o600);
  const child = (() => {
    try {
      return spawn(binary.command, [...binary.args, ...args], {
        cwd: o.cwd,
        env,
        stdio: "pipe",
        detached: !windows,
        windowsHide: true,
      });
    } catch (error) {
      if (log !== undefined) closeSync(log);
      throw error;
    }
  })();
  let stopping = false;
  let finished = false;
  let forceKill: NodeJS.Timeout | undefined;
  const killGroup = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  const kill = () => {
    if (stopping || finished || !child.pid) return;
    stopping = true;
    if (windows) {
      const system = process.env.SystemRoot ?? "C:\\Windows";
      const terminator = spawn(
        resolve(system, "System32", "taskkill.exe"),
        ["/pid", String(child.pid), "/t", "/f"],
        {
          stdio: "ignore",
          windowsHide: true,
        },
      );
      const fallback = () => child.kill();
      terminator.once("error", fallback);
      terminator.once("exit", (code) => {
        if (code !== 0 && !finished) fallback();
      });
    } else {
      killGroup("SIGTERM");
      forceKill = setTimeout(() => killGroup("SIGKILL"), 3_000);
      forceKill.unref();
    }
  };

  const done = new Promise<Awaited<AgentRun["done"]>>((complete, reject) => {
    let failure: Error | undefined;
    let usageLimited = false;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let tail = Buffer.alloc(0);
    let tailTruncated = false;
    function collect(stream: typeof child.stdout, chunks: Buffer[]) {
      let size = 0;
      let recent = "";
      const decoder = new StringDecoder("utf8");
      let line = "";
      let truncated = false;

      function writeLines(decoded: string, flush = false) {
        if (log === undefined || failure) return;
        try {
          const parts = decoded.split("\n");
          for (const [index, part] of parts.entries()) {
            if (!truncated) {
              if (line.length + part.length <= 64 * 1024) line += part;
              else truncated = true;
            }
            const newline = index < parts.length - 1;
            if (!newline && !flush) continue;
            if (newline || truncated || line)
              writeSync(
                log,
                (truncated
                  ? "[oversized transcript line omitted]"
                  : scrubText(line)) + (newline ? "\n" : ""),
              );
            line = "";
            truncated = false;
          }
        } catch (error) {
          failure = error as Error;
          kill();
        }
      }

      stream.once("end", () => writeLines(decoder.end(), true));
      stream.on("data", (chunk: Buffer) => {
        writeLines(decoder.write(chunk));
        recent += chunk.toString();
        usageLimited ||= usageLimits[o.agent].test(recent);
        recent = recent.slice(-256);
        if (o.captureOutput !== false && size < outputLimit) {
          chunks.push(chunk.subarray(0, outputLimit - size));
          size += chunk.length;
        }
        if (o.captureOutput !== false && stream === child.stderr) {
          const buffered = Buffer.concat([tail, chunk]);
          const excess = Math.max(0, buffered.length - stderrTailLimit);
          tailTruncated ||= excess > 0;
          tail = buffered.subarray(excess);
        }
      });
    }
    collect(child.stdout, stdout);
    collect(child.stderr, stderr);
    child.once("error", (error) => {
      failure = error;
    });
    child.stdin.on("error", () => {
      // An agent may exit before reading stdin.
    });
    // Kill lingering tools before waiting on pipes they may still hold open.
    if (!windows) child.once("exit", () => killGroup("SIGKILL"));
    child.once("close", (exitCode, exitSignal) => {
      finished = true;
      if (forceKill) {
        clearTimeout(forceKill);
        // A tool may have survived its parent and closed its inherited pipes.
        killGroup("SIGKILL");
      }
      o.signal?.removeEventListener("abort", kill);
      if (log !== undefined) closeSync(log);
      if (failure) reject(failure);
      else {
        const output = [
          Buffer.concat(stdout).toString(),
          Buffer.concat(stderr).toString(),
        ]
          .filter(Boolean)
          .join("\n");
        const firstLine = tailTruncated ? tail.indexOf(0x0a) + 1 : 0;
        const stderrTail =
          tailTruncated && firstLine === 0
            ? "[Oversized stderr line omitted.]"
            : tail
                .subarray(firstLine)
                .toString()
                .trimEnd()
                .split(/\r?\n/)
                .slice(-20)
                .join("\n");
        complete({
          exitCode,
          ...(exitSignal ? { exitSignal } : {}),
          usageLimited,
          output,
          ...(stderrTail ? { stderrTail } : {}),
        });
      }
    });
    o.signal?.addEventListener("abort", kill, { once: true });
    try {
      if (child.pid) o.onSpawn?.(child.pid);
      child.stdin.end(o.prompt);
    } catch (error) {
      failure = error as Error;
      child.stdin.end();
      kill();
    }
  });

  return { pid: child.pid ?? 0, done, kill };
}
