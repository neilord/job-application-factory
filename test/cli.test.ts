import {
  type ChildProcess,
  execFile,
  execFileSync,
  fork,
  spawnSync,
} from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { fetchBoard } from "../src/discovery/adapters.js";
import { boardUrl } from "../src/registry/schema.js";
import { Store } from "../src/store/index.js";
import { fakeAgents } from "./fake-agent.js";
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

  it("starts one detached supervisor, reports workers and logs, and stops cleanly", async () => {
    run(["init"]);
    const fake = fakeAgents(temp.workspace.root);
    const entry = fileURLToPath(
      new URL("./fixtures/workers-cli.mjs", import.meta.url),
    );
    const env = { ...temp.env, ...fake.env, JAF_TEST_AGENT_MODE: "hold" };
    function workers(args: string[], code = 0) {
      const result = spawnSync(
        process.execPath,
        [entry, "--json", "workers", ...args],
        {
          cwd: temp.workspace.root,
          env,
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(code);
      return JSON.parse(result.stdout);
    }

    const started = workers([
      "start",
      "-n",
      "2",
      "--agent",
      "claude",
      "--model",
      "example model",
    ]);
    try {
      expect(started).toMatchObject({ running: true, pid: expect.any(Number) });
      expect(workers(["start"], 3)).toMatchObject({
        error: { code: "CONFLICT" },
      });
      expect(workers(["status"])).toMatchObject({
        running: true,
        pid: started.pid,
        agent: "claude",
        count: 2,
        workers: [
          { name: "w1", pid: expect.any(Number) },
          { name: "w2", pid: expect.any(Number) },
        ],
      });
      expect(workers(["logs"]).output).toContain("Started w2");
      await vi.waitFor(() =>
        expect(workers(["logs", "--worker", "w1"]).output).toContain(
          "example model",
        ),
      );
      expect(workers(["logs", "--worker", "../other"], 2)).toMatchObject({
        error: { code: "USAGE" },
      });
    } finally {
      expect(workers(["stop"])).toMatchObject({ running: false });
    }
    expect(workers(["status"])).toMatchObject({
      running: false,
      stopped: false,
    });
    expect(existsSync(join(temp.workspace.logs, "workers.pid"))).toBe(false);
    run(["stop"]);
    expect(workers(["start"], 4)).toMatchObject({ error: { code: "STOPPED" } });
  }, 15_000);

  it("initializes, doctors, seeds, claims, marks, records, and reports stats", () => {
    expect(run(["init"])).toMatchObject({
      ok: true,
      copied: ["answers.yaml", "cv.yaml", "preferences.yaml", "profile.yaml"],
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
    const cvBuild = run([
      "cv",
      "build",
      "--variant",
      claim.suggested_cv_variant,
    ]);
    const [cv] = cvBuild.builds;
    const pdf = readFileSync(cv.path);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(cv).toMatchObject({
      variant: "engineering",
      sha256: createHash("sha256").update(pdf).digest("hex"),
    });
    expect(run(["cv", "build"]).builds).toEqual([
      {
        variant: "default",
        path: expect.any(String),
        sha256: expect.any(String),
      },
      cv,
    ]);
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
        "--cv-variant",
        cv.variant,
        "--cv-path",
        cv.path,
      ]),
    ).toMatchObject({
      ok: true,
      attempt: {
        status: "SUBMITTED",
        confirmation_text: "Example confirmation",
        cv_variant: cv.variant,
        cv_path: cv.path,
        cv_sha256: cv.sha256,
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

  it("preserves previous CVs across revisions and validates variant selections", () => {
    run(["init"]);
    const [original] = run(["cv", "build", "--variant", "engineering"]).builds;
    const pdf = readFileSync(original.path);
    const source = join(temp.workspace.root, "cv.yaml");
    const yaml = readFileSync(source, "utf8");
    writeFileSync(
      source,
      yaml.replace("Software Engineer", "Application Developer"),
    );
    const [revised] = run(["cv", "build", "--variant", "engineering"]).builds;
    expect(revised.path).not.toBe(original.path);
    expect(readFileSync(original.path)).toEqual(pdf);
    expect(run(["cv", "build", "--variant", "../missing"], 3)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    writeFileSync(
      source,
      yaml.replace("include: [library-catalog]", "include: [missing]"),
    );
    expect(run(["cv", "build"], 2)).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_CONFIG",
        details: [{ path: "variants.engineering.include.0" }],
      },
    });
  }, 20_000);

  it("embeds supported CV characters and rejects missing glyphs", () => {
    run(["init"]);
    const source = join(temp.workspace.root, "cv.yaml");
    const yaml = readFileSync(source, "utf8");
    writeFileSync(
      source,
      yaml.replace("Software Engineer", "Ingénieur Αθήνα Київ"),
    );
    const [cv] = run(["cv", "build", "--variant", "engineering"]).builds;
    expect(readFileSync(cv.path, "latin1")).toContain("/FontFile2");
    writeFileSync(
      source,
      yaml.replace("Software Engineer", "東京").replace("Projects", "項目"),
    );
    expect(run(["cv", "build", "--variant", "engineering"], 2)).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_CONFIG",
        message: expect.stringMatching(
          /東.*U\+6771.*京.*U\+4EAC.*項.*U\+9805.*目.*U\+76EE/,
        ),
      },
    });
  }, 20_000);

  it("screens, ranks, and claims a discovered posting, then invalidates changed inputs", async () => {
    run(["init"]);
    const spec = { ats: "ashby", slug: "example", company: "Example" } as const;
    const { jobs, source } = await fetchBoard(spec, {
      async json() {
        return JSON.parse(
          readFileSync(
            new URL("./fixtures/discovery/ashby.json", import.meta.url),
            "utf8",
          ),
        );
      },
    });
    const posting = jobs[0];
    if (!posting) throw new Error("Expected a posting in the Ashby fixture");
    const store = Store.open(temp.workspace);
    try {
      const board = store.registerBoard({
        ...spec,
        url: boardUrl(spec),
        added_by: "test",
      });
      const post = { ...posting, title: "Senior Software Engineer" };
      const other = { ...post, ats_job_id: "other", title: "Indexer" };
      store.refreshBoard(board, [post, other], source);

      expect(run(["rank"])).toMatchObject({ ranked: 0 });
      expect(run(["screen"])).toMatchObject({ screened: 2, parked: [] });
      expect(run(["rank"])).toMatchObject({ ranked: 2 });
      expect(run(["queue", "--top", "1"])).toMatchObject({
        jobs: [
          { ats_job_id: post.ats_job_id, score_breakdown: { role_family: 3 } },
        ],
      });
      expect(run(["queue", "--top", "0"], 2)).toMatchObject({
        error: { code: "USAGE" },
      });
      const claim = run(["next", "--claim", "--worker", "worker"]);
      expect(claim).toMatchObject({
        job: { ats_job_id: post.ats_job_id },
        suggested_cv_variant: "engineering",
      });

      const latestBoard = store.getBoard(board.ats, board.slug);
      if (!latestBoard) throw new Error("Expected a registered board");
      store.refreshBoard(
        latestBoard,
        [
          { ...post, description: "Must speak fluent German." },
          {
            ...other,
            description:
              "Applicants must have 8+ years of relevant experience.",
          },
        ],
        source,
      );
      expect(run(["rank"])).toMatchObject({ ranked: 0 });
      expect(run(["queue"])).toMatchObject({ jobs: [] });
      expect(store.getSnapshot(claim.snapshot.id)?.description).toBe(
        post.description,
      );
      expect(run(["screen"])).toMatchObject({
        screened: 0,
        parked: [{ findings: [{ gate: "years" }] }],
      });
      const db = new DatabaseSync(temp.workspace.db);
      try {
        expect(
          db
            .prepare(
              "SELECT gate, result FROM screens WHERE job_id = 2 ORDER BY at",
            )
            .all(),
        ).toEqual([
          { gate: "eligibility", result: "pass" },
          { gate: "years", result: "fail" },
        ]);
      } finally {
        db.close();
      }
      run(["stop"]);
      expect(run(["queue"])).toMatchObject({ stopped: true, jobs: [] });
    } finally {
      store.close();
    }
  }, 20_000);

  it("preserves configured company exclusions and favorites after alias normalization", () => {
    run(["init"]);
    const preferences = readFileSync(temp.workspace.preferences, "utf8")
      .replace("companies: []", 'companies: ["Example Labs, Inc."]')
      .replace("favorites: []", 'favorites: ["Other Example Ltd."]')
      .replace("  freshness: 1", "  freshness: 1\n  favorite: 5");
    writeFileSync(temp.workspace.preferences, preferences);
    const store = Store.open(temp.workspace);
    try {
      const excluded = seed("excluded", { company: "Example Labs, Inc." });
      const favorite = seed("favorite", { company: "Other Example Ltd." });
      excluded.job.status = "new";
      favorite.job.status = "new";
      const { job } = store.addJob(excluded);
      store.addJob(favorite);
      const screened = run(["screen"]);
      run(["rank"]);
      expect({
        screened,
        queue: run(["queue"]),
      }).toMatchObject({
        screened: {
          screened: 1,
          parked: [{ job_id: job.id, findings: [{ gate: "companies" }] }],
        },
        queue: {
          jobs: [{ ats_job_id: "favorite", score_breakdown: { favorite: 5 } }],
        },
      });
    } finally {
      store.close();
    }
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
    expect(Store.check(temp.workspace)).toEqual({ schema_version: 4 });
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
