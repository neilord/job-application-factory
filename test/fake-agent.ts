import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentKind } from "../src/agents/run.js";

export function fakeAgents(root: string) {
  const bin = join(root, "fake agents");
  mkdirSync(bin);
  copyFileSync(
    new URL("./fixtures/fake-agent.mjs", import.meta.url),
    join(bin, "fake-agent.mjs"),
  );
  const windows = process.platform === "win32";
  const log = join(root, "fake-agent-invocations.log");
  const cli = (agent: AgentKind) => join(bin, windows ? `${agent}.cmd` : agent);
  const quote = (path: string) => `'${path.replaceAll("'", "'\"'\"'")}'`;
  for (const agent of ["codex", "claude"] as const) {
    const wrapper = windows
      ? `@ECHO OFF\r\n"${process.execPath}" "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(bin, "fake-agent.mjs"))} "$@"\n`;
    writeFileSync(cli(agent), wrapper, { mode: 0o700 });
  }
  return { cli, log, env: { PATH: bin, JAF_TEST_AGENT_LOG: log } };
}
