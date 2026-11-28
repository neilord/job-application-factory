import { JafError } from "../../errors.js";
import {
  type CommandDefinition,
  humanOutput,
  parseOptions,
} from "../command.js";
import { type Check, checkPassed, checkWorkspace } from "../health.js";

function formatDetail(detail: Check["detail"]): string | undefined {
  if (typeof detail === "string" || detail === undefined) return detail;
  if ("path" in detail) return detail.path;
  if ("codex" in detail) {
    const required = detail.required
      ? ` · workers.agent requires ${detail.required}`
      : "";
    return `codex (${detail.codex.path ?? "missing"}), claude (${detail.claude.path ?? "missing"})${required}`;
  }
  if ("schema_version" in detail) return `schema ${detail.schema_version}`;
  if ("state" in detail) return detail.state;
  const { issues, message } = detail;
  const first = issues[0];
  if (!first) return message;
  const field = first.path ? ` (${first.path})` : "";
  const more =
    issues.length > 1 ? ` · ${issues.length - 1} more (see --json)` : "";
  return `${first.file}${field} · ${first.message}${more}`;
}

export const command: CommandDefinition = {
  summary: "Check Node.js, workspace health, agent CLIs, and Chrome.",
  usage: "jaf doctor [--json]",
  async run(args, { workspace }) {
    parseOptions(args, {});
    const checks = await checkWorkspace(workspace);
    const output = Object.entries(checks)
      .map(([name, { status, detail, fix }]) =>
        [`${name}: ${status}`, formatDetail(detail), fix]
          .filter(Boolean)
          .join(" · "),
      )
      .join("\n");
    const result = { workspace: workspace.root, checks, [humanOutput]: output };
    if (!Object.values(checks).every(checkPassed)) {
      throw new JafError(
        "DOCTOR_FAILED",
        "One or more required checks failed.",
        result,
      );
    }
    return result;
  },
};
