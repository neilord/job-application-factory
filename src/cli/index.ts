#!/usr/bin/env node
import { readdirSync } from "node:fs";
import { dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveWorkspace } from "../config/workspace.js";
import { exitCodes, JafError } from "../errors.js";
import {
  asJafError,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  humanOutput,
} from "./command.js";

const directory = new URL("./commands/", import.meta.url);
const extension = extname(fileURLToPath(import.meta.url));

async function importCommand(name: string): Promise<CommandDefinition> {
  const { command } = await import(
    new URL(`${name}${extension}`, directory).href
  );
  return command;
}

function commandNames(): string[] {
  return readdirSync(directory)
    .filter(
      (file) =>
        extname(file) === extension &&
        /^[a-z][a-z0-9-]*$/.test(file.slice(0, -extension.length)),
    )
    .map((file) => file.slice(0, -extension.length))
    .sort();
}

function splitArgs(
  raw: string[],
  command: CommandDefinition,
): { args: string[]; json: boolean; help: boolean } {
  const args: string[] = [];
  let json = false;
  let help = false;
  for (const [index, arg] of raw.entries()) {
    if (arg === "--") {
      args.push(...raw.slice(index));
      break;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      const next = raw[index + 1];
      if (
        !(
          raw[0] === command.jsonFileArgument &&
          next !== undefined &&
          !next.startsWith("-")
        )
      )
        continue;
    }
    args.push(arg);
  }
  return { args, json, help };
}

function print(result: unknown, compact: boolean): void {
  console.log(JSON.stringify(result, null, compact ? undefined : 2));
}

async function main(raw: string[]): Promise<void> {
  const terminator = raw.indexOf("--");
  let json = raw
    .slice(0, terminator === -1 ? undefined : terminator)
    .includes("--json");
  const leadingJson = raw[0] === "--json";
  try {
    while (raw[0] === "--json") raw.shift();
    const requested = raw.shift();
    const name = requested === "--version" ? "version" : requested;
    const names = commandNames();
    if (
      name === undefined ||
      name === "--help" ||
      name === "-h" ||
      name === "help"
    ) {
      const commands = await Promise.all(
        names.map(async (name) => ({
          name,
          summary: (await importCommand(name)).summary,
        })),
      );
      if (json)
        print({ ok: true, usage: "jaf <command> [--json]", commands }, true);
      else
        console.log(
          `Usage: jaf <command> [--json]\n\n${commands.map(({ name, summary }) => `  ${name.padEnd(12)}${summary}`).join("\n")}`,
        );
      return;
    }

    if (!names.includes(name))
      throw new JafError("USAGE", `Unknown command "${name}". Run jaf --help.`);
    const command = await importCommand(name);
    const parsed = splitArgs(raw, command);
    json = leadingJson || parsed.json;
    if (parsed.help) {
      if (json)
        print(
          { ok: true, usage: command.usage, summary: command.summary },
          true,
        );
      else console.log(`Usage: ${command.usage}\n\n${command.summary}`);
      return;
    }

    const workspace = resolveWorkspace();
    const context: CommandContext = {
      workspace,
      async withStore(run, options) {
        const { Store } = await import("../store/index.js");
        const store = Store.open(workspace, options);
        try {
          return await run(store);
        } finally {
          store.close();
        }
      },
      progress(event) {
        // Stdout carries only the final result; progress goes to stderr.
        process.stderr.write(`${JSON.stringify({ progress: event })}\n`);
      },
    };
    const result = await command.run(parsed.args, context);
    const human = result[humanOutput];
    if (!json && human !== undefined) console.log(human);
    else print({ ok: true, ...result }, json);
  } catch (error) {
    const failure = asJafError(error);
    const { code, details } = failure;
    let { message } = failure;
    if (
      error instanceof Error &&
      (error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND" &&
      error.message.startsWith("Cannot find package '")
    ) {
      const repo = dirname(
        fileURLToPath(new URL("../../package.json", import.meta.url)),
      );
      message = `Dependencies changed; run \`pnpm install\` then \`pnpm build\` in ${repo}`;
    }
    if (json) {
      print(
        {
          ok: false,
          error: {
            code,
            message,
            ...(details === undefined ? {} : { details }),
          },
        },
        true,
      );
    } else {
      console.error(`jaf [${code}] ${message}`);
      if (details !== undefined) {
        const human = (details as CommandResult | null)?.[humanOutput];
        console.error(human ?? JSON.stringify(details, null, 2));
      }
    }
    process.exitCode = exitCodes[code];
  }
}

await main(process.argv.slice(2));
