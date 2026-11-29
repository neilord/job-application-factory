import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { PreferencesConfig } from "../config/index.js";
import { scrubText } from "../export/privacy.js";
import { runAgent } from "./run.js";

export async function runStructuredAgent({
  task,
  workers,
  prompt,
  schema,
}: {
  task: "scout" | "scout-postings" | "extract-postings" | "screen";
  workers: PreferencesConfig["workers"];
  prompt: string;
  schema: z.ZodType;
}): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), `jaf-${task}-`));
  try {
    const jsonSchema = JSON.stringify(
      z.toJSONSchema(schema, { target: "draft-7" }),
    );
    const schemaPath = join(cwd, "schema.json");
    const outputPath = join(cwd, "output.json");
    const research = task === "scout" || task === "scout-postings";
    const webTools = task === "scout" ? "WebSearch,WebFetch" : "WebSearch";
    const codex = workers.agent === "codex";
    const extraArgs = codex
      ? [
          "--ignore-user-config",
          "--ephemeral",
          "--sandbox",
          "read-only",
          "--disable",
          "shell_tool",
          "-c",
          `web_search="${research ? "live" : "disabled"}"`,
          ...(workers.effort
            ? ["-c", `model_reasoning_effort=${JSON.stringify(workers.effort)}`]
            : []),
          "--output-schema",
          schemaPath,
          "--output-last-message",
          outputPath,
        ]
      : [
          "--output-format",
          "json",
          "--json-schema",
          jsonSchema,
          "--tools",
          research ? webTools : "",
          ...(research ? ["--allowedTools", webTools] : []),
          "--setting-sources",
          "",
          "--strict-mcp-config",
          "--no-chrome",
          "--no-session-persistence",
          "--permission-mode",
          "dontAsk",
          ...(workers.effort ? ["--effort", workers.effort] : []),
        ];
    if (codex) await writeFile(schemaPath, jsonSchema);
    let result: Awaited<ReturnType<typeof runAgent>["done"]>;
    try {
      result = await runAgent({
        agent: workers.agent,
        cwd,
        prompt,
        ...(workers.model ? { model: workers.model } : {}),
        extraArgs,
        signal: AbortSignal.timeout(20 * 60 * 1000),
      }).done;
    } catch (error) {
      const reason = scrubText(
        error instanceof Error ? error.message : String(error),
      );
      throw new Error(`${workers.agent} ${task} could not run: ${reason}`);
    }
    if (result.exitCode !== 0 || result.usageLimited) {
      const status =
        result.exitCode !== null
          ? `exit status ${result.exitCode}`
          : (result.exitSignal ?? "no exit status");
      const usage = result.usageLimited
        ? " The agent reported a usage limit."
        : "";
      const stdout = result.stderrTail ? "" : stdoutTail(result.output);
      const stderr = result.stderrTail
        ? `\nAgent stderr:\n${scrubText(result.stderrTail)}`
        : stdout
          ? `\nAgent output:\n${stdout}`
          : "";
      throw new Error(
        `${workers.agent} ${task} failed (${status}).${usage}${stderr}`,
      );
    }
    if (codex) return await readFile(outputPath, "utf8").catch(() => "");
    // Claude emits one JSON line on stdout. The runner appends any stderr.
    let envelope: { structured_output?: unknown } | null;
    try {
      envelope = JSON.parse(result.output);
    } catch {
      try {
        envelope = JSON.parse(result.output.trim().split(/\r?\n/u, 1)[0] ?? "");
      } catch {
        return "";
      }
    }
    return JSON.stringify(envelope?.structured_output ?? null);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/**
 * Summarizes stdout for an agent that failed without stderr. Claude reports
 * login and API errors only in its JSON result, so prefer that message.
 */
export function stdoutTail(output: string, maxLines = 10): string {
  const lines = output.trimEnd().split(/\r?\n/u).filter(Boolean);
  const results = lines.flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return value !== null &&
        typeof value === "object" &&
        "result" in value &&
        typeof value.result === "string" &&
        value.result.trim()
        ? [value.result.trim()]
        : [];
    } catch {
      return [];
    }
  });
  return (results.length ? results : lines)
    .slice(-maxLines)
    .map(scrubAndCut)
    .join("\n");
}

const maxLineLength = 500;
const redacted = "[redacted verification data]";
// A quoted value after a secret-looking key that runs to the end of the text,
// i.e. one whose closing quote was cut off.
const unterminatedSecret =
  /((?:token|password|passwd|pwd|secret|api[-_ ]?key|credential|auth\w*|cookie|code|pin|otp)["'`]*[ \t]*(?:[:=]|\bis\b)[ \t]*)(["'`])(?:(?!\2)[^\r\n])*$/iu;

/**
 * Scrubs the whole line before truncating it, so a secret is never cut in a
 * way that hides it from the scrubber. A cut line is scrubbed again, and a
 * trailing quoted value after a secret-looking key is redacted too.
 */
function scrubAndCut(line: string): string {
  const scrubbed = scrubText(line);
  if (scrubbed.length <= maxLineLength) return scrubbed;
  // Never split a redaction marker, or the re-scrub would redact its stub.
  const marker = scrubbed.lastIndexOf(redacted, maxLineLength - 1);
  const end =
    marker !== -1 && marker + redacted.length > maxLineLength
      ? marker + redacted.length
      : maxLineLength;
  const cut = scrubText(scrubbed.slice(0, end)).replace(
    unterminatedSecret,
    (_, label: string, quote: string) => `${label}${quote}${redacted}`,
  );
  return `${cut}…`;
}
