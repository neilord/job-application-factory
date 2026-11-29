import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import type { WorkspacePaths } from "../config/workspace.js";
import { JafError } from "../errors.js";
import type { Store } from "../store/index.js";

export const humanOutput = Symbol("humanOutput");
export type CommandResult = Record<string, unknown> & {
  [humanOutput]?: string;
};

export interface CommandDefinition {
  summary: string;
  usage: string;
  jsonFileArgument?: string;
  run(
    args: string[],
    context: CommandContext,
  ): CommandResult | Promise<CommandResult>;
}

export interface CommandContext {
  workspace: WorkspacePaths;
  withStore<T>(
    run: (store: Store) => T | Promise<T>,
    options?: { create?: boolean },
  ): Promise<T>;
  /** Reports progress of a long command as one JSON line on stderr. */
  progress?(event: Record<string, unknown>): void;
}

export function parseOptions<const T extends ParseArgsOptionsConfig>(
  args: string[],
  options: T,
  positionalCount: number | readonly number[] = 0,
) {
  try {
    const parsed = parseArgs({
      args,
      options,
      allowPositionals: true,
      strict: true,
    });
    const counts =
      typeof positionalCount === "number" ? [positionalCount] : positionalCount;
    if (!counts.includes(parsed.positionals.length)) {
      throw new JafError(
        "USAGE",
        `Expected ${counts.join(" or ")} positional argument(s).`,
      );
    }
    return parsed;
  } catch (error) {
    if (error instanceof JafError) throw error;
    throw new JafError(
      "USAGE",
      error instanceof Error ? error.message : "Invalid command arguments.",
    );
  }
}

export function required(value: string | undefined, name: string): string {
  if (value === undefined || value.trim() === "") {
    throw new JafError("USAGE", `--${name} is required.`);
  }
  return value;
}

export function attemptId(positional: string | undefined): number {
  return positiveId(positional, "attempt");
}

export function positiveId(
  positional: string | undefined,
  label: string,
): number {
  const id = Number(positional);
  if (
    !positional ||
    !/^[1-9][0-9]*$/.test(positional) ||
    !Number.isSafeInteger(id)
  ) {
    throw new JafError("USAGE", `Expected a positive integer ${label} ID.`);
  }
  return id;
}

export function readJson(path: string): unknown {
  const absolute = resolve(path);
  try {
    return JSON.parse(readFileSync(absolute, "utf8"));
  } catch (error) {
    throw new JafError("INVALID_INPUT", "Unable to read a valid JSON file.", {
      path: absolute,
      code:
        error instanceof SyntaxError
          ? "INVALID_JSON"
          : (error as NodeJS.ErrnoException).code,
    });
  }
}

export function asJafError(error: unknown): JafError {
  if (error instanceof JafError) return error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ERR_SQLITE_ERROR") {
    return new JafError(
      "DATABASE",
      error instanceof Error ? error.message : "SQLite operation failed.",
    );
  }
  return new JafError(
    "INTERNAL",
    error instanceof Error ? error.message : "Unexpected failure.",
  );
}
