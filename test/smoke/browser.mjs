import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const workspace = mkdtempSync(join(tmpdir(), "jaf browser smoke "));
const env = { ...process.env, JAF_HOME: workspace };

function run(...args) {
  return JSON.parse(
    execFileSync(process.execPath, [cli, "--json", ...args], {
      env,
      encoding: "utf8",
      timeout: 30_000,
    }),
  );
}

try {
  run("init");
  assert.equal(run("browser", "status").running, false);

  const browser = run("browser", "start", "--headless");
  assert.equal(browser.running, true);
  assert.equal(browser.profile, join(workspace, "chrome"));
  const portFile = join(browser.profile, "DevToolsActivePort");
  const endpoint = readFileSync(portFile, "utf8");
  assert.match(endpoint, /^\d+\r?\n\/devtools\/browser\//);
  assert.equal(run("browser", "start", "--headless").running, true);
  assert.equal(readFileSync(portFile, "utf8"), endpoint);
  assert.equal(run("browser", "status").running, true);
  assert.equal(run("doctor").checks.browser.status, "ok");
  assert.ok(
    run("browser", "tabs").tabs.some((tab) => tab.url === "about:blank"),
  );

  assert.equal(run("browser", "stop").running, false);
  assert.equal(run("browser", "stop").running, false);
  assert.equal(run("browser", "status").running, false);
  console.log("Dedicated Chrome lifecycle passed.");
} finally {
  try {
    run("browser", "stop");
  } finally {
    rmSync(workspace, { recursive: true, force: true, maxRetries: 10 });
  }
}
