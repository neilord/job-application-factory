import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findAgentCli, runAgent } from "../src/agents/run.js";
import { fakeAgents } from "./fake-agent.js";
import { cleanJafEnv, temporaryWorkspace } from "./workspace.js";

let temp: ReturnType<typeof temporaryWorkspace>;
let fake: ReturnType<typeof fakeAgents>;

beforeEach(() => {
  const clean = cleanJafEnv();
  for (const key of Object.keys(process.env))
    if (!(key in clean)) vi.stubEnv(key, undefined);
  temp = temporaryWorkspace();
  fake = fakeAgents(temp.workspace.root);
  vi.stubEnv("PATH", fake.env.PATH);
});

afterEach(() => {
  vi.unstubAllEnvs();
  temp.cleanup();
});

it("finds both agent CLIs and runs Codex with stdin, workspace, model and effort", async () => {
  expect(findAgentCli("codex")).toBe(fake.cli("codex"));
  expect(findAgentCli("claude")).toBe(fake.cli("claude"));
  const logFile = join(temp.workspace.root, "worker log.txt");
  const run = runAgent({
    agent: "codex",
    cwd: temp.workspace.root,
    prompt: "Example prompt with\nnewlines and shell characters: & | $ %.",
    model: "example model",
    effort: "high",
    env: { ...fake.env, JAF_WORKER: "test-worker" },
    logFile,
    extraArgs: ["--ephemeral"],
  });
  expect(run.pid).toBeGreaterThan(0);
  const result = await run.done;
  expect(result).toMatchObject({ exitCode: 0, usageLimited: false });
  expect(JSON.parse(result.output)).toEqual({
    args: [
      "exec",
      "--skip-git-repo-check",
      "-C",
      temp.workspace.root,
      "-m",
      "example model",
      "-c",
      'model_reasoning_effort="high"',
      "--ephemeral",
      "-",
    ],
    prompt: "Example prompt with\nnewlines and shell characters: & | $ %.",
    cwd: realpathSync(temp.workspace.root),
    name: "test-worker",
  });
  expect(readFileSync(logFile, "utf8")).toBe(result.output);
});

it.each([
  ["codex", "--dangerously-bypass-approvals-and-sandbox"],
  ["claude", "--dangerously-skip-permissions"],
] as const)("uses the explicit %s unattended flag", async (agent, flag) => {
  const result = await runAgent({
    agent,
    cwd: temp.workspace.root,
    prompt: "Example",
    model: "example model",
    permission: "unattended",
    env: fake.env,
  }).done;
  const { args } = JSON.parse(result.output);
  expect(args).toContain(flag);
  if (agent === "claude")
    expect(args).toEqual(["-p", "--model", "example model", flag]);
});

it("lets a scoped Claude agent read the given directories", async () => {
  const result = await runAgent({
    agent: "claude",
    cwd: temp.workspace.root,
    prompt: "Example",
    permission: "scoped",
    readDirs: ["/example/skill"],
    env: fake.env,
  }).done;
  const { args } = JSON.parse(result.output);
  expect(args).toEqual([
    "-p",
    "--add-dir",
    "/example/skill",
    "--permission-mode",
    "dontAsk",
    "--allowedTools",
    "Bash(jaf *)",
    "Edit(./**)",
  ]);
});

it.each(["codex", "claude"] as const)(
  "detects %s usage limits from stderr",
  async (agent) => {
    const result = await runAgent({
      agent,
      cwd: temp.workspace.root,
      prompt: "Example",
      env: { ...fake.env, JAF_TEST_AGENT_MODE: "limit" },
    }).done;
    expect(result).toMatchObject({ exitCode: 1, usageLimited: true });
    expect(result.output).toMatch(/hit your/);
  },
);

it("kills an active process on abort and does not launch an already aborted run", async () => {
  const controller = new AbortController();
  const options = {
    agent: "claude" as const,
    cwd: temp.workspace.root,
    prompt: "Example",
    env: { ...fake.env, JAF_TEST_AGENT_MODE: "hold" },
    signal: controller.signal,
  };
  const run = runAgent(options);
  try {
    await vi.waitFor(
      () =>
        expect(
          existsSync(fake.log) && readFileSync(fake.log, "utf8"),
        ).toContain("Example"),
      { timeout: 10_000, interval: 50 },
    );
    controller.abort();
    expect((await run.done).exitCode).not.toBe(0);
    expect(() => runAgent(options)).toThrow(/abort/i);
  } finally {
    run.kill();
    await run.done;
  }
}, 15_000);

it.each(["codex", "claude"] as const)(
  "launches %s with scoped permissions",
  async (agent) => {
    const run = runAgent({
      agent,
      cwd: temp.workspace.root,
      prompt: "Example",
      permission: "scoped",
      env: fake.env,
    });
    const { args } = JSON.parse((await run.done).output);
    expect(args).not.toEqual(
      expect.arrayContaining([expect.stringContaining("--dangerously")]),
    );
    if (agent === "codex")
      expect(args).toEqual(
        expect.arrayContaining([
          "workspace-write",
          'approval_policy="never"',
          "sandbox_workspace_write.network_access=true",
        ]),
      );
    else {
      expect(args).toContain("dontAsk");
      expect(args.slice(args.indexOf("--allowedTools"))).toEqual([
        "--allowedTools",
        "Bash(jaf *)",
        "Edit(./**)",
      ]);
    }
  },
);

it("scrubs transcript lines even when verification secrets cross chunks", async () => {
  const logFile = join(temp.workspace.root, "transcript.log");
  const result = await runAgent({
    agent: "codex",
    cwd: temp.workspace.root,
    prompt: "Example",
    logFile,
    captureOutput: false,
    env: { ...fake.env, JAF_TEST_AGENT_MODE: "secrets" },
  }).done;
  expect(result.output).toBe("");
  const transcript = readFileSync(logFile, "utf8");
  expect(transcript).toContain("redacted verification data");
  expect(transcript).not.toMatch(/123456|secret-example/);
});
