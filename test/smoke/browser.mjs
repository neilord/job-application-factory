import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Cdp } from "../../dist/browser/cdp.js";
import {
  listPages,
  stopBrowser,
  withBrowser,
} from "../../dist/browser/index.js";
import { resolveWorkspace } from "../../dist/config/workspace.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const workspace = await mkdtemp(join(tmpdir(), "jaf browser smoke "));
const env = { ...process.env, JAF_HOME: workspace, JAF_WORKER: "smoke" };
const paths = resolveWorkspace(workspace);

async function run(args, expected = 0) {
  let stdout;
  let code = 0;
  let diagnostic;
  try {
    ({ stdout } = await exec(process.execPath, [cli, "--json", ...args], {
      env,
      encoding: "utf8",
      timeout: 30_000,
    }));
  } catch (error) {
    code = error.code;
    stdout = error.stdout;
    diagnostic = [error.message, error.stderr, stdout]
      .filter(Boolean)
      .join("\n");
  }
  assert.equal(code, expected, diagnostic);
  return JSON.parse(stdout);
}

try {
  await run(["init"]);
  const candidate = await readFile(paths.profile, "utf8");
  await writeFile(
    paths.profile,
    candidate.replace("alex@example.com", "fixture@example.test"),
  );
  const agent = process.platform === "win32" ? "codex.exe" : "codex";
  await writeFile(join(workspace, agent), "fixture", { mode: 0o700 });
  const pathKey =
    Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = [workspace, env[pathKey]].filter(Boolean).join(delimiter);
  assert.equal((await run(["browser", "status"])).state, "stopped");

  const browser = await run(["browser", "start", "--headless"]);
  assert.equal(browser.running, true);
  assert.equal(browser.profile, join(workspace, "chrome"));
  const portFile = join(browser.profile, "DevToolsActivePort");
  const endpoint = await readFile(portFile, "utf8");
  assert.match(endpoint, /^\d+\r?\n\/devtools\/browser\//);
  assert.ok(![9222, 9333, 9334].includes(Number(new URL(browser.origin).port)));
  const pid = await withBrowser(
    paths,
    async (cdp) =>
      (await cdp.send("SystemInfo.getProcessInfo")).processInfo.find(
        ({ type }) => type === "browser",
      ).id,
  );
  assert.equal((await run(["browser", "start", "--headless"])).running, true);
  assert.equal(await readFile(portFile, "utf8"), endpoint);
  assert.equal((await run(["browser", "status"])).running, true);
  assert.equal((await run(["doctor"])).checks.browser.status, "ok");
  assert.ok(
    (await withBrowser(paths, listPages)).some(
      (tab) => tab.url === "about:blank",
    ),
  );

  assert.deepEqual((await run(["browser", "tabs"])).tabs, []);

  // Simulate a /json/version timeout without interfering with the live process.
  const stalled = createServer(() => {});
  await once(stalled.listen(0, "127.0.0.1"), "listening");
  const stalledEndpoint = endpoint.replace(
    /^\d+/,
    String(stalled.address().port),
  );
  try {
    await writeFile(portFile, stalledEndpoint);
    assert.equal((await run(["browser", "status"])).state, "unreachable");
    const refused = await run(["browser", "stop"], 7);
    assert.match(refused.error.message, /DevTools is unreachable/);
    assert.equal(process.kill(pid, 0), true);

    await writeFile(portFile, endpoint);
    const send = Cdp.prototype.send;
    Cdp.prototype.send = async function (method, ...args) {
      if (method === "Browser.close") {
        await writeFile(portFile, stalledEndpoint);
        throw new Error("Simulated Browser.close timeout");
      }
      return send.call(this, method, ...args);
    };
    try {
      await assert.rejects(stopBrowser(paths), /process is still running/);
      assert.equal(process.kill(pid, 0), true);
    } finally {
      Cdp.prototype.send = send;
    }
  } finally {
    await writeFile(portFile, endpoint);
    stalled.close();
    stalled.closeAllConnections();
  }

  assert.equal((await run(["browser", "stop"])).state, "stopped");
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal((await run(["browser", "stop"])).state, "stopped");
  assert.equal((await run(["browser", "status"])).running, false);
  console.log("Dedicated Chrome lifecycle and stop timeout checks passed.");
} finally {
  try {
    await run(["browser", "stop"]);
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 10 });
  }
}
