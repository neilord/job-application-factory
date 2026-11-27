import {
  type ChildProcess,
  execFile,
  execFileSync,
  fork,
  spawnSync,
} from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/index.js";
import { seed, temporaryWorkspace } from "./workspace.js";

const project = fileURLToPath(new URL("../", import.meta.url));
const cli = join(project, "dist", "cli", "index.js");
const fixture = new URL("./fixtures/claim-worker.mjs", import.meta.url);

function receive(child: ChildProcess): Promise<unknown> {
  return new Promise((resolve, reject) => {
    function onExit(code: number | null) {
      child.off("message", onMessage);
      reject(new Error(`Claim worker exited early with code ${code}`));
    }
    function onMessage(message: unknown) {
      child.off("exit", onExit);
      resolve(message);
    }
    child.once("exit", onExit);
    child.once("message", onMessage);
  });
}

describe("compiled jaf CLI", () => {
  let temp: ReturnType<typeof temporaryWorkspace>;

  beforeAll(() => {
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
    execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
      cwd: project,
      timeout: 30_000,
    });
  }, 35_000);

  beforeEach(() => {
    temp = temporaryWorkspace();
  });

  afterEach(() => temp.cleanup());

  function run(args: string[], code = 0, env: NodeJS.ProcessEnv = temp.env) {
    const result = spawnSync(process.execPath, [cli, "--json", ...args], {
      cwd: temp.workspace.root,
      env,
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(code);
    return JSON.parse(result.stdout);
  }

  it("initializes, doctors, seeds, claims, marks, records, and reports stats", () => {
    expect(run(["init"])).toMatchObject({
      ok: true,
      copied: ["answers.yaml", "preferences.yaml", "profile.yaml"],
    });
    expect(run(["init"])).toMatchObject({ ok: true, copied: [] });
    const checks = run(["doctor"], 0, { ...temp.env, PATH: "" }).checks;
    expect(checks).toMatchObject({
      config: { status: "ok" },
      database: { status: "ok" },
      node: { status: "ok" },
      codex: { status: "warning" },
      claude: { status: "warning" },
    });

    writeFileSync(
      join(temp.workspace.root, "seed.json"),
      JSON.stringify(seed("cli")),
    );
    expect(run(["jobs", "add", "--json", "seed.json"])).toMatchObject({
      job: { status: "ready" },
    });
    const claim = run(["next", "--claim", "--worker", "cli-worker"]);
    expect(claim).toMatchObject({
      ok: true,
      snapshot: { description: "Build a library catalog." },
      job: { status: "claimed" },
      attempt_id: expect.any(Number),
      suggested_cv_variant: "engineering",
    });
    const id = String(claim.attempt_id);
    expect(run(["mark-click", id])).toMatchObject({
      attempt: { click_marker_at: expect.any(String) },
    });

    writeFileSync(
      join(temp.workspace.root, "answers.json"),
      JSON.stringify([
        {
          question: "Preferred name?",
          answer: "Alex Example",
          field_type: "text",
        },
      ]),
    );
    expect(
      run([
        "record",
        id,
        "--status",
        "SUBMITTED",
        "--answers",
        "answers.json",
        "--evidence",
        "Example confirmation",
      ]),
    ).toMatchObject({
      ok: true,
      attempt: {
        status: "SUBMITTED",
        confirmation_text: "Example confirmation",
      },
    });
    expect(run(["stats", "--by", "ats"])).toEqual({
      ok: true,
      by: "ats",
      rows: [{ key: "ashby", status: "SUBMITTED", count: 1 }],
    });
    expect(run(["next", "--claim", "--worker", "cli-worker"])).toMatchObject({
      ok: true,
      attempt_id: null,
    });
  }, 20_000);

  it("reports errors and preserves the STOP marker and edited configuration across init", () => {
    expect(run(["stats"], 1)).toMatchObject({
      ok: false,
      error: { code: "DATABASE" },
    });
    run(["init"]);
    run(["stop"]);
    const edited = readFileSync(temp.workspace.profile, "utf8").replace(
      "Example City",
      "Sample City",
    );
    writeFileSync(temp.workspace.profile, edited);
    run(["init"]);
    expect(existsSync(temp.workspace.stop)).toBe(true);
    expect(readFileSync(temp.workspace.profile, "utf8")).toBe(edited);
    expect(run(["next", "--claim", "--worker", "worker"], 4)).toMatchObject({
      ok: false,
      error: { code: "STOPPED" },
    });
    expect(run(["resume"])).toEqual({ ok: true, stopped: false });
    expect(existsSync(temp.workspace.stop)).toBe(false);
    writeFileSync(temp.workspace.profile, "identity: [");
    expect(run(["doctor"], 5)).toMatchObject({
      ok: false,
      error: {
        code: "DOCTOR_FAILED",
        details: { checks: { config: { status: "error" } } },
      },
    });
  }, 20_000);

  it("rejects unknown statuses and reasons and accepts a valid skip", () => {
    run(["init"]);
    const store = Store.open(temp.workspace);
    store.addJob(seed("cli"));
    const claim = store.claimNext({
      worker: "cli-worker",
      caps: { per_company: 3 },
    });
    store.close();
    const id = String(claim?.attempt_id);
    writeFileSync(join(temp.workspace.root, "answers.json"), "[]");
    expect(
      run(
        [
          "record",
          id,
          "--status",
          "SUCCESS",
          "--answers",
          "answers.json",
          "--evidence",
          "checked",
        ],
        2,
      ),
    ).toMatchObject({ error: { code: "INVALID_INPUT" } });
    expect(
      run(["skip", id, "--reason", "UNKNOWN", "--note", "checked"], 2),
    ).toMatchObject({ error: { code: "INVALID_INPUT" } });
    expect(
      run(["skip", id, "--reason", "FIT", "--note", "checked"]),
    ).toMatchObject({
      attempt: {
        status: "SKIPPED",
        reason: "FIT",
        confirmation_text: "checked",
      },
    });
  }, 20_000);

  it("allows concurrent init processes to open a fresh workspace", async () => {
    const runInit = promisify(execFile);
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        runInit(process.execPath, [cli, "init", "--json"], {
          env: temp.env,
          timeout: 15_000,
        }),
      ),
    );
    expect(results.map(({ stdout }) => JSON.parse(stdout).ok)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(Store.check(temp.workspace)).toEqual({ schema_version: 1 });
  }, 20_000);

  it("allows only one of two independent processes racing to claim a job", async () => {
    const store = Store.open(temp.workspace, { create: true });
    store.addJob(seed("race"));
    store.close();
    const workers = ["racer-a", "racer-b"].map((name) =>
      fork(fixture, [name], { env: temp.env, execArgv: [] }),
    );
    try {
      const exits = workers.map((child) => once(child, "exit"));
      const ready = await Promise.all(workers.map(receive));
      expect(ready).toEqual([{ ready: true }, { ready: true }]);
      const messages = workers.map(receive);
      for (const child of workers) child.send("claim");
      const results = await Promise.all(messages);
      expect(results).toEqual(
        expect.arrayContaining([
          { claim: null },
          {
            claim: expect.objectContaining({ attempt_id: expect.any(Number) }),
          },
        ]),
      );
      expect(await Promise.all(exits)).toEqual([
        [0, null],
        [0, null],
      ]);
      expect(run(["stats"])).toMatchObject({
        rows: [{ key: null, status: "claimed", count: 1 }],
      });
    } finally {
      for (const child of workers) if (child.exitCode === null) child.kill();
    }
  }, 20_000);
});
