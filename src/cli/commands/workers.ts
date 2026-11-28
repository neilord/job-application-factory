import { resolve } from "node:path";
import { findAgentCli } from "../../agents/run.js";
import {
  assertRealProfile,
  loadPreferences,
  loadYamlConfig,
  profileSchema,
  workerAgentSchema,
  workerEffortSchema,
} from "../../config/index.js";
import { assertRealCV } from "../../cv/index.js";
import { JafError } from "../../errors.js";
import {
  readWorkerLog,
  requestSupervisorStop,
  runSupervisor,
  startDetached,
  supervisorStatus,
} from "../../workers/process.js";
import {
  asJafError,
  attemptId,
  type CommandDefinition,
  parseOptions,
  required,
} from "../command.js";

export const command: CommandDefinition = {
  summary: "Start, stop, or inspect the application worker supervisor.",
  usage:
    "jaf workers start [-n <count>] [--agent codex|claude] [--model <name>] [--effort low|medium|high|xhigh] [--foreground]\n       jaf workers stop|status\n       jaf workers logs [--worker <name>]",
  async run([action, ...args], { workspace }) {
    switch (action) {
      case "start": {
        const { values } = parseOptions(args, {
          count: { type: "string", short: "n" },
          agent: { type: "string" },
          model: { type: "string" },
          effort: { type: "string" },
          foreground: { type: "boolean" },
        });
        const tellParent = (message: object) => {
          if (process.connected) process.send?.(message, () => {});
        };
        let ready = false;
        try {
          const { caps, workers: settings } = loadPreferences(workspace);
          if (values.count !== undefined) {
            try {
              settings.count = attemptId(values.count);
            } catch {
              throw new JafError(
                "USAGE",
                "Worker count must be a positive integer.",
              );
            }
          }
          if (values.agent !== undefined) {
            const agent = workerAgentSchema.safeParse(values.agent);
            if (!agent.success)
              throw new JafError("USAGE", "Expected --agent codex or claude.");
            settings.agent = agent.data;
          }
          if (values.effort !== undefined) {
            const effort = workerEffortSchema.safeParse(values.effort);
            if (!effort.success)
              throw new JafError(
                "USAGE",
                "Expected --effort low, medium, high, or xhigh.",
              );
            settings.effort = effort.data;
          }
          if (values.model !== undefined)
            settings.model = required(values.model, "model");
          const profile = loadYamlConfig(workspace.profile, profileSchema);
          assertRealProfile(workspace, profile);
          assertRealCV(workspace, profile);
          if (!findAgentCli(settings.agent))
            throw new JafError(
              "NOT_FOUND",
              `Could not find ${settings.agent} on PATH.`,
            );
          if (values.foreground) {
            await runSupervisor(workspace, settings, caps, (pid) => {
              ready = true;
              if (!process.connected && settings.permission === "unattended")
                process.stderr.write(
                  "Warning: unattended workers bypass agent approval and sandbox or permission checks.\n",
                );
              tellParent({ pid });
            });
            return {
              running: false,
              pid: process.pid,
              permission: settings.permission,
            };
          }
          if (settings.permission === "unattended")
            process.stderr.write(
              "Warning: unattended workers bypass agent approval and sandbox or permission checks.\n",
            );
          const entry = resolve(process.argv[1] ?? "");
          const { pid } = await startDetached(workspace, entry, args);
          return { running: true, pid, permission: settings.permission };
        } catch (error) {
          if (!ready && values.foreground) {
            const { code, message } = asJafError(error);
            tellParent({ code, message });
          }
          throw error;
        }
      }
      case "stop":
        parseOptions(args, {});
        return requestSupervisorStop(workspace);
      case "status":
        parseOptions(args, {});
        return supervisorStatus(workspace);
      case "logs": {
        const { values } = parseOptions(args, { worker: { type: "string" } });
        return readWorkerLog(workspace, values.worker);
      }
      default:
        throw new JafError(
          "USAGE",
          "Expected workers start, stop, status, or logs.",
        );
    }
  },
};
