import { workerBrowser } from "../../dist/workers/supervisor.js";

workerBrowser.inspect = async () => ({
  pages: 1,
  endpoint: "http://127.0.0.1:58004",
});
workerBrowser.restart = async () => {
  throw new Error("Unexpected fake browser restart");
};

await import("../../dist/cli/index.js");
