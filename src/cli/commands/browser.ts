import {
  browserStatus,
  listPages,
  startBrowser,
  stopBrowser,
  withBrowser,
} from "../../browser/index.js";
import { JafError } from "../../errors.js";
import { type CommandDefinition, parseOptions } from "../command.js";

export const command: CommandDefinition = {
  summary: "Manage the dedicated Chrome profile and its tabs.",
  usage:
    "jaf browser start [--headless] | stop | status | tabs | open <url> [--json]",
  run([operation, ...args], { workspace }) {
    switch (operation) {
      case "start": {
        const { values } = parseOptions(args, {
          headless: { type: "boolean" },
        });
        return startBrowser(workspace, Boolean(values.headless));
      }
      case "stop":
        parseOptions(args, {});
        return stopBrowser(workspace);
      case "status":
        parseOptions(args, {});
        return browserStatus(workspace);
      case "tabs":
        parseOptions(args, {});
        return withBrowser(workspace, async (cdp) => ({
          tabs: await listPages(cdp),
        }));
      case "open": {
        const { positionals } = parseOptions(args, {}, 1);
        const url = URL.parse(positionals[0] ?? "");
        if (
          !url ||
          !["http:", "https:"].includes(url.protocol) ||
          url.username ||
          url.password
        ) {
          throw new JafError(
            "INVALID_INPUT",
            "Expected an HTTP or HTTPS URL without credentials.",
          );
        }
        return withBrowser(workspace, (cdp) =>
          cdp.send<{ targetId: string }>("Target.createTarget", {
            url: url.href,
          }),
        );
      }
      default:
        throw new JafError(
          "USAGE",
          "Expected browser start, stop, status, tabs, or open.",
        );
    }
  },
};
