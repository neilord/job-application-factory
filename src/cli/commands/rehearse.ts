import { JafError } from "../../errors.js";
import { supervisorStatus } from "../../workers/process.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Turn rehearsal on or off: fill forms completely but never submit.",
  usage: "jaf rehearse on|off|status [--json]",
  async run([action, ...args], { workspace, withStore }) {
    parseOptions(args, {});
    switch (action) {
      case "on":
        return withStore((store) => store.setRehearsal(true));
      case "off":
        return withStore((store) =>
          store.setRehearsal(false, () => {
            // Workers approved for a rehearsal must not start submitting for real.
            const supervisor = supervisorStatus(workspace);
            if (supervisor.running || "unverified_pid" in supervisor)
              throw new JafError(
                "CONFLICT",
                "Workers are running. Stop them with jaf workers stop before turning rehearsal off.",
              );
          }),
        );
      case "status":
        return withStore((store) => store.rehearsalStatus());
      default:
        throw new JafError("USAGE", "Expected rehearse on, off, or status.");
    }
  },
};
