#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const args = process.argv.slice(2);
const [command, operation] = args.filter((arg) => arg !== "--json");
const origin = process.env.JAF_E2E_ORIGIN;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(process.env.JAF_HOME, process.env.JAF_E2E_WORKSPACE);
assert.ok(
  !["boards", "discover", "email", "scout"].includes(command),
  "External data commands are disabled in fixture workers",
);

if (command === "browser" || command === "form") {
  const urls = args
    .map((arg) => arg.replace(/^--url=/, ""))
    .filter((arg) => /^https?:/i.test(arg));
  if (command === "browser" && operation === "open") assert.ok(urls.length);
  for (const url of urls) {
    assert.equal(new URL(url).origin, origin, "Unexpected application origin");
  }
}

const claim = command === "next" && args.includes("--claim");
const { stdout, status, error } = spawnSync(process.execPath, [cli, ...args], {
  stdio: ["inherit", claim ? "pipe" : "inherit", "inherit"],
  encoding: "utf8",
  maxBuffer: 8 * 1024 * 1024,
});
if (error) throw error;
if (claim && status === 0) {
  const { attempt_id, job, language, answer_language, suggested_cv_variant } =
    JSON.parse(stdout);
  if (job) {
    const evidence = {
      attempt_id,
      job_id: job.id,
      url: job.url,
      language,
      answer_language,
      suggested_cv_variant,
    };
    writeFileSync(
      join(process.env.JAF_HOME, "claims", `${attempt_id}.json`),
      JSON.stringify(evidence),
      { mode: 0o600 },
    );
  }
}
if (stdout) process.stdout.write(stdout);
process.exitCode = status ?? 1;
