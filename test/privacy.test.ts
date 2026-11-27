import { spawnSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { temporaryWorkspace } from "./workspace.js";

it.skipIf(process.platform === "win32")(
  "rejects a denylist match deleted from a reachable branch without printing it",
  () => {
    const temp = temporaryWorkspace();
    const cwd = temp.workspace.root;
    const fixture = join(cwd, "fixture.txt");
    const marker = "private-fixture-" + "metadata";
    const git = (...args: string[]) => {
      const result = spawnSync(
        "git",
        [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.com",
          ...args,
        ],
        { cwd, encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
    };
    const workflow = readFileSync(
      new URL("../.github/workflows/ci.yml", import.meta.url),
      "utf8",
    );
    const steps: { name?: string; run?: string }[] = parse(
      workflow.replace(/\r?\n/g, "\r\n"),
    ).jobs.gitleaks.steps;
    expect(steps.some(({ run }) => run?.includes("git --redact /repo"))).toBe(
      true,
    );
    const script = steps.find(
      ({ name }) => name === "Check private denylist when configured",
    )?.run;
    if (!script) throw new Error("Privacy check is missing from CI.");
    const scan = (patterns: string) =>
      spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], {
        cwd,
        env: { ...process.env, JAF_PRIVACY_DENYLIST: patterns },
        encoding: "utf8",
      });
    try {
      git("init", "-b", "test-main");
      git("commit", "--allow-empty", "-m", "Root");
      git("checkout", "-b", "test-history");
      writeFileSync(fixture, marker);
      git("add", "fixture.txt");
      git("commit", "-m", "Add fixture");
      unlinkSync(fixture);
      git("add", "-u");
      git("commit", "-m", "Remove fixture");
      git("checkout", "test-main");
      const unconfigured = scan("");
      expect(unconfigured.status).toBe(0);
      expect(unconfigured.stdout).toContain("::warning");
      expect(unconfigured.stdout).toContain("JAF_PRIVACY_DENYLIST");
      expect(scan("unrelated-pattern").status).toBe(0);
      const blocked = scan(marker);
      expect(blocked.status).toBe(1);
      expect(blocked.stdout.trim()).toBe(
        "Privacy denylist matched or the scan failed.",
      );
      expect(blocked.stderr).toBe("");
      const invalid = scan(`${marker}[`);
      expect(invalid.status).toBe(1);
      expect(invalid.stdout.trim()).toBe(
        "Privacy denylist matched or the scan failed.",
      );
      expect(invalid.stderr).toBe("");
    } finally {
      temp.cleanup();
    }
  },
);
