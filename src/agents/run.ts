import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { resolveExecutable } from "../browser/executable.js";
import { JafError } from "../errors.js";

export type AgentKind = "codex" | "claude";
export interface RunAgentOptions {
  agent: AgentKind;
  prompt: string;
  cwd: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh";
  logFile?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  permission?: "safe" | "unattended";
  extraArgs?: string[];
}
export interface AgentRun {
  pid: number;
  done: Promise<{
    exitCode: number | null;
    usageLimited: boolean;
    output: string;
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
          ...(unattended ? ["--dangerously-bypass-approvals-and-sandbox"] : []),
          ...extra,
          "-",
        ]
      : [
          "-p",
          ...(o.model ? ["--model", o.model] : []),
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
    function collect(stream: typeof child.stdout, chunks: Buffer[]) {
      let size = 0;
      let recent = "";
      stream.on("data", (chunk: Buffer) => {
        if (log !== undefined && !failure) {
          try {
            writeSync(log, chunk);
          } catch (error) {
            failure = error as Error;
            kill();
          }
        }
        recent += chunk.toString();
        usageLimited ||= usageLimits[o.agent].test(recent);
        recent = recent.slice(-256);
        if (size < outputLimit) {
          chunks.push(chunk.subarray(0, outputLimit - size));
          size += chunk.length;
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
    child.once("close", (exitCode) => {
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
        complete({ exitCode, usageLimited, output });
      }
    });
    o.signal?.addEventListener("abort", kill, { once: true });
    child.stdin.end(o.prompt);
  });

  return { pid: child.pid ?? 0, done, kill };
}
