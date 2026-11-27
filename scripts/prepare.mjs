import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const compiler = new URL("node_modules/typescript/bin/tsc", root);

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// npm links local directories when installed globally, leaving dependencies
// in the source checkout. Populate a fresh checkout before building that link.
const npm = process.env.npm_execpath;
if (
  !existsSync(compiler) &&
  npm &&
  /(?:^|[/\\])npm-cli\.js$/u.test(npm) &&
  process.env.npm_config_global === "true"
) {
  run(npm, [
    "install",
    "--global=false",
    "--include=dev",
    "--ignore-scripts",
    "--package-lock=false",
  ]);
}

run(fileURLToPath(compiler), ["-p", "tsconfig.build.json"]);
