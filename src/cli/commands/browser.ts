import {
  browserStatus,
  startBrowser,
  stopBrowser,
  withBrowser,
} from "../../browser/index.js";
import { runPageAction, screenshotPage } from "../../browser/page.js";
import {
  browserWorker,
  closeWorkerPages,
  openWorkerPage,
  requireBrowserActive,
  requireWebUrl,
  webUrl,
  workerPages,
} from "../../browser/tabs.js";
import { JafError } from "../../errors.js";
import { workspaceRehearsal } from "../../workers/supervisor.js";
import { type CommandDefinition, parseOptions, required } from "../command.js";

const owner = { worker: { type: "string" } } as const;
const target = { ...owner, tab: { type: "string" } } as const;

export const command: CommandDefinition = {
  summary: "Manage the dedicated Chrome profile and worker-owned tabs.",
  usage: `jaf browser start [--headless] [--no-sandbox] | stop | status
jaf browser open <url> | tabs | close-tabs [--worker <name>]
jaf browser text | click (--selector <css> | --text <label>) [--url <current-url>] | screenshot --out <png> [--tab <id>] [--worker <name>]
Tab operations use JAF_WORKER if --worker is omitted.`,
  run([operation, ...args], { workspace }) {
    switch (operation) {
      case "start": {
        const { values } = parseOptions(args, {
          headless: { type: "boolean" },
          "no-sandbox": { type: "boolean" },
        });
        return startBrowser(
          workspace,
          Boolean(values.headless),
          Boolean(values["no-sandbox"]),
        );
      }
      case "stop":
        parseOptions(args, {});
        return stopBrowser(workspace);
      case "status":
        parseOptions(args, {});
        return browserStatus(workspace);
      case "tabs": {
        const { values } = parseOptions(args, owner);
        const worker = browserWorker(values.worker);
        requireBrowserActive(workspace);
        return withBrowser(workspace, async (cdp) => ({
          tabs: (await workerPages(cdp, workspace, worker))
            .filter(({ url }) => webUrl(url))
            .map(({ targetId, url, title }) => ({ targetId, url, title })),
        }));
      }
      case "open": {
        const {
          values,
          positionals: [input],
        } = parseOptions(args, owner, 1);
        const worker = browserWorker(values.worker);
        const url = requireWebUrl(input ?? "").href;
        requireBrowserActive(workspace);
        return withBrowser(workspace, (cdp) =>
          openWorkerPage(cdp, workspace, worker, url),
        );
      }
      case "close-tabs": {
        const { values } = parseOptions(args, owner);
        const worker = browserWorker(values.worker);
        const checkStop = () => requireBrowserActive(workspace);
        checkStop();
        return withBrowser(workspace, (cdp) =>
          closeWorkerPages(cdp, workspace, worker, checkStop),
        );
      }
      case "text": {
        const { values } = parseOptions(args, target);
        return runPageAction(
          workspace,
          browserWorker(values.worker),
          values.tab,
          { kind: "text" },
        );
      }
      case "click": {
        const { values } = parseOptions(args, {
          ...target,
          selector: { type: "string" },
          text: { type: "string" },
          url: { type: "string" },
        });
        if ((values.selector === undefined) === (values.text === undefined))
          throw new JafError(
            "USAGE",
            "Pass exactly one of --selector or --text.",
          );
        const action =
          values.selector === undefined
            ? ({
                kind: "text-click",
                value: required(values.text, "text"),
                rehearsal: workspaceRehearsal(workspace),
              } as const)
            : ({
                kind: "selector",
                value: required(values.selector, "selector"),
                rehearsal: workspaceRehearsal(workspace),
              } as const);
        return runPageAction(
          workspace,
          browserWorker(values.worker),
          values.tab,
          action,
          values.url,
        );
      }
      case "screenshot": {
        const { values } = parseOptions(args, {
          ...target,
          out: { type: "string" },
        });
        return screenshotPage(
          workspace,
          browserWorker(values.worker),
          values.tab,
          required(values.out, "out"),
        );
      }
      default:
        throw new JafError(
          "USAGE",
          "Expected browser start, stop, status, tabs, open, close-tabs, text, click, or screenshot.",
        );
    }
  },
};
