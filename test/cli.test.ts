import {
  type ChildProcess,
  execFile,
  execFileSync,
  fork,
  spawnSync,
} from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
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
import { prepareWorkspace } from "../src/config/workspace.js";
import { fetchBoard } from "../src/discovery/adapters.js";
import { confidentLanguage } from "../src/prescreen/language.js";
import { boardUrl } from "../src/registry/schema.js";
import { type JsonValue, Store } from "../src/store/index.js";
import { processIdentity } from "../src/workers/identity.js";
import { fakeAgents } from "./fake-agent.js";
import { postings } from "./fixtures/posting-languages.js";
import {
  migrations,
  seed,
  seedLegacyDatabase,
  temporaryWorkspace,
} from "./workspace.js";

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

describe("compiled jaf CLI", { timeout: 20_000 }, () => {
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

  function run(
    args: string[],
    code = 0,
    env: NodeJS.ProcessEnv = temp.env,
    input?: string,
  ) {
    const result = spawnSync(process.execPath, [cli, "--json", ...args], {
      cwd: temp.workspace.root,
      env,
      encoding: "utf8",
      timeout: 15_000,
      input,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(code);
    return JSON.parse(result.stdout);
  }

  function configureCandidate() {
    const profile = temp.workspace.profile;
    const source = readFileSync(profile, "utf8");
    writeFileSync(
      profile,
      source.replace("alex@example.com", "fixture@example.test"),
    );
    const cv = join(temp.workspace.root, "cv.yaml");
    writeFileSync(
      cv,
      readFileSync(cv, "utf8")
        .replace("I build tools", "Alex Fixture builds tools")
        .replaceAll(/(Community|Neighborhood) /g, "Fixture "),
    );
  }

  // These tests exercise rule screening. The agent fit review has its own
  // tests with fake agents, so screening here never reaches an agent on PATH.
  function disableFitReview() {
    const path = temp.workspace.preferences;
    const source = readFileSync(path, "utf8");
    expect(source).toContain("fit_review: agent");
    writeFileSync(path, source.replace("fit_review: agent", "fit_review: off"));
  }

  function prerequisiteEnv() {
    const fake = fakeAgents(temp.workspace.root);
    const chrome = process.platform === "win32" ? "chrome.exe" : "chromium";
    writeFileSync(join(dirname(fake.cli("codex")), chrome), "fixture", {
      mode: 0o700,
    });
    return { ...temp.env, ...fake.env };
  }

  it("reports the package version and runtime from both spellings", () => {
    const manifest = JSON.parse(
      readFileSync(join(project, "package.json"), "utf8"),
    );
    const expected = {
      ok: true,
      version: manifest.version,
      node: process.version,
      platform: process.platform,
    };
    expect(run(["version"])).toMatchObject(expected);
    expect(run(["--version"])).toMatchObject(expected);
  });

  it("reports pnpm recovery for missing packages but preserves missing-file errors", () => {
    const checkout = join(temp.workspace.root, "stale checkout");
    const entry = join(checkout, "dist", "cli", "index.js");
    cpSync(join(project, "dist"), join(checkout, "dist"), { recursive: true });
    writeFileSync(join(checkout, "package.json"), '{"type":"module"}');
    writeFileSync(
      join(dirname(entry), "commands", "missing-file.js"),
      'import "./missing-local-file.js";',
    );
    const invoke = (...args: string[]) =>
      spawnSync(process.execPath, [entry, ...args], {
        cwd: temp.workspace.root,
        env: temp.env,
        encoding: "utf8",
        timeout: 15_000,
      });
    const instruction = `Dependencies changed; run \`pnpm install\` then \`pnpm build\` in ${realpathSync(checkout)}`;
    const human = invoke("discover");
    expect(human.status).toBe(1);
    expect(human.stderr).toContain(instruction);
    const json = invoke("--json", "--help");
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: false,
      error: { message: instruction },
    });
    const missingFile = invoke("--json", "missing-file");
    expect(missingFile.status).toBe(1);
    expect(JSON.parse(missingFile.stdout)).toMatchObject({
      ok: false,
      error: {
        code: "INTERNAL",
        message: expect.stringMatching(
          /Cannot find module .*missing-local-file\.js/,
        ),
      },
    });
  });

  it.each(["init", "stats"])(
    "reports pending migrations in doctor and applies them with %s",
    (command) => {
      const previousVersion = migrations.length - 1;
      seedLegacyDatabase(temp.workspace.db, previousVersion, () => {});
      prepareWorkspace(temp.workspace);
      configureCandidate();
      const env = prerequisiteEnv();
      expect(
        run(["doctor"], 5, env).error.details.checks.database,
      ).toMatchObject({
        status: "invalid",
        detail:
          "Workspace database has pending migrations. Run `jaf init` to apply them.",
      });
      expect(() => Store.check(temp.workspace)).toThrow(/pending migrations/);
      run([command], 0, env);
      expect(run(["doctor"], 0, env).checks.database).toMatchObject({
        status: "ok",
        detail: { schema_version: migrations.length },
      });
    },
    20_000,
  );

  it("reports prerequisites and one workspace check before init", () => {
    const root = join(temp.workspace.root, "absent");
    const env = { ...temp.env, JAF_HOME: root, PATH: "" };
    const outcome = run(["doctor"], 5, env);
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        code: "DOCTOR_FAILED",
        details: {
          workspace: root,
          checks: {
            node: {
              status: "ok",
              detail: expect.stringContaining(process.versions.node),
            },
            chrome: { status: expect.stringMatching(/^(ok|missing)$/) },
            agents: {
              status: "missing",
              detail: {
                codex: { found: false, path: null },
                claude: { found: false, path: null },
              },
              fix: expect.stringContaining("PATH"),
            },
            workspace: { status: "not_initialized", fix: "jaf init" },
          },
        },
      },
    });
    expect(Object.keys(outcome.error.details.checks)).toEqual([
      "node",
      "chrome",
      "agents",
      "workspace",
    ]);
    const human = spawnSync(process.execPath, [cli, "doctor"], {
      env,
      encoding: "utf8",
    });
    expect(human.status).toBe(5);
    expect(human.stderr).toContain("workspace: not_initialized · jaf init");
    expect(human.stderr).not.toContain("ENOENT");
    expect(existsSync(root)).toBe(false);
  });

  it("reports prerequisites before init without creating the workspace", () => {
    const absent = join(temp.workspace.root, "absent");
    const env = { ...temp.env, JAF_HOME: absent, PATH: "" };
    expect(run(["setup", "status"], 0, env)).toMatchObject({
      ok: true,
      complete: false,
      next: { step: "prerequisites" },
    });
    const human = spawnSync(process.execPath, [cli, "setup", "status"], {
      env,
      encoding: "utf8",
    });
    expect(human.status).toBe(0);
    expect(human.stdout).toMatch(/Next: .*Install Codex or Claude Code/);
    expect(existsSync(absent)).toBe(false);
    expect(run(["setup", "status"], 0, prerequisiteEnv()).next).toEqual({
      step: "workspace",
      detail: "Initialize the workspace.",
      command: "jaf init",
    });
    expect(existsSync(temp.workspace.db)).toBe(false);
  });

  it("names and requires the configured agent in setup status and doctor", () => {
    const env = prerequisiteEnv();
    rmSync(
      join(env.PATH, process.platform === "win32" ? "claude.cmd" : "claude"),
    );
    run(["init"]);
    configureCandidate();
    const { preferences } = temp.workspace;
    const configured = readFileSync(preferences, "utf8");
    writeFileSync(
      preferences,
      configured.replace("agent: codex", "agent: claude"),
    );
    expect(run(["setup", "status"], 0, env).next).toEqual({
      step: "prerequisites",
      detail: expect.stringContaining("Install claude"),
    });
    const doctor = run(["doctor"], 5, env);
    expect(doctor.error.details.checks.agents).toMatchObject({
      status: "missing",
      detail: {
        required: "claude",
        codex: { found: true },
        claude: { found: false },
      },
      fix: expect.stringContaining("Install claude"),
    });
    writeFileSync(preferences, configured);
    expect(run(["doctor"], 0, env).checks.agents).toMatchObject({
      status: "ok",
      detail: { required: "codex" },
    });
    writeFileSync(preferences, "workers: [");
    expect(run(["doctor"], 5, env).error.details.checks.agents).toMatchObject({
      status: "ok",
      detail: { codex: { found: true } },
    });
    expect(run(["setup", "status"], 0, env).steps[0]).toMatchObject({
      id: "prerequisites",
      status: "done",
    });
  }, 20_000);

  it("refuses to doctor, claim, or submit with the fictional profile", () => {
    run(["init"]);
    const store = Store.open(temp.workspace);
    try {
      store.addJob(seed("template-block"));
      const claim = store.claimNext({
        worker: "fixture",
        caps: { per_company: 3 },
      });
      if (!claim) throw new Error("Expected a fixture claim.");
      store.addJob(seed("template-ready", { title: "Software Developer" }));
      expect(run(["doctor"], 5)).toMatchObject({
        error: {
          details: {
            checks: {
              config: {
                status: "invalid",
                detail: { message: expect.stringContaining("fictional") },
              },
            },
          },
        },
      });
      const blocked = {
        error: {
          code: "INVALID_CONFIG",
          message: expect.stringContaining("fictional"),
        },
      };
      expect(run(["next", "--claim", "--worker", "test"], 2)).toMatchObject(
        blocked,
      );
      expect(
        run(
          [
            "form",
            "submit",
            String(claim.attempt_id),
            "--worker",
            "fixture",
            "--claim-token",
            claim.claim_token,
            "--tab",
            "fixture",
            "--url",
            "https://example.com/jobs/template-block",
            "--selector",
            "#submit",
          ],
          2,
        ),
      ).toMatchObject(blocked);
      expect(store.getAttempt(claim.attempt_id)?.click_marker_at).toBeNull();
      expect(run(["queue"]).jobs).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("validates a custom canonical CV source and all requested role variants", () => {
    run(["init"]);
    const env = prerequisiteEnv();
    const { profile, preferences, root } = temp.workspace;
    const cv = join(root, "cv.yaml");
    const custom = join(root, "custom cv.yaml");
    writeFileSync(
      profile,
      readFileSync(profile, "utf8")
        .replace("alex@example.com", "fixture@example.test")
        .replace(
          "canonical_cv_source: cv.yaml",
          "canonical_cv_source: custom cv.yaml",
        ),
    );
    const cvError = (file: string, path: string) =>
      expect(run(["doctor"], 5, env)).toMatchObject({
        error: {
          details: {
            checks: {
              config: {
                status: "invalid",
                detail: {
                  issues: expect.arrayContaining([
                    expect.objectContaining({ file, path }),
                  ]),
                },
              },
            },
          },
        },
      });
    cvError(custom, "");
    writeFileSync(custom, "sections: []");
    cvError(custom, "sections");
    writeFileSync(custom, readFileSync(cv));
    writeFileSync(
      preferences,
      readFileSync(preferences, "utf8").replace(
        "cv_variant: engineering",
        "cv_variant: unknown",
      ),
    );
    cvError(preferences, "role_families.0.cv_variant");
    writeFileSync(
      preferences,
      readFileSync(preferences, "utf8").replace(
        "cv_variant: unknown",
        "cv_variant: default",
      ),
    );
    expect(run(["doctor"], 0, env).checks.config.status).toBe("ok");
    const original = readFileSync(preferences, "utf8");
    writeFileSync(
      preferences,
      original.replace(
        "cv_language_variants: {}",
        "cv_language_variants: { de: german }",
      ),
    );
    cvError(preferences, "cv_language_variants.de");
    writeFileSync(preferences, original);
    writeFileSync(custom, "variants:\n  supplied: { file: supplied.pdf }\n");
    cvError(preferences, "role_families.0.cv_variant");
    writeFileSync(custom, "variants:\n  default: { file: supplied.pdf }\n");
    expect(run(["doctor"], 0, env).checks.config.status).toBe("ok");
  }, 20_000);

  it("starts one detached supervisor, reports workers and logs, and stops cleanly", async () => {
    run(["init"]);
    configureCandidate();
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
      expect(result.status, result.stderr || result.stdout).toBe(code);
      return JSON.parse(result.stdout);
    }

    // Simulate a retained pidfile after the OS has reused its PID.
    writeFileSync(
      join(temp.workspace.logs, "workers.pid"),
      JSON.stringify({
        pid: process.pid,
        identity: "different start time",
        session: "old-supervisor",
        workers: [],
      }),
    );
    expect(workers(["stop"])).toMatchObject({ running: false });

    configureCandidate();
    const store = Store.open(temp.workspace);
    try {
      store.addJob(seed("one", { company: "Example One" }));
      store.addJob(seed("two", { company: "Example Two" }));
    } finally {
      store.close();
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
      await vi.waitFor(
        () => {
          expect(workers(["status"])).toMatchObject({
            running: true,
            pid: started.pid,
            agent: "claude",
            count: 2,
            permission: expect.any(String),
            workers: [
              { name: "w1", pid: expect.any(Number) },
              { name: "w2", pid: expect.any(Number) },
            ],
          });
          expect(
            existsSync(fake.log) && readFileSync(fake.log, "utf8"),
          ).toContain("example model");
          expect(workers(["logs"]).output).toContain("Started w2");
          expect(workers(["logs", "--worker", "w1"]).output).toContain(
            "Started w1",
          );
        },
        { timeout: 10_000, interval: 100 },
      );
      expect(workers(["logs", "--worker", "w1"]).output).not.toContain(
        "example model",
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
  }, 30_000);

  it.each([
    { mode: "detached", flags: [] },
    { mode: "foreground", flags: ["--foreground"] },
  ])(
    "rejects the fictional profile before $mode supervisor startup",
    ({ flags }) => {
      run(["init"]);
      expect(
        run(["workers", "start", ...flags], 2, { ...temp.env, PATH: "" }),
      ).toMatchObject({
        error: {
          code: "INVALID_CONFIG",
          message: expect.stringContaining("fictional profile"),
        },
      });
      expect(existsSync(join(temp.workspace.logs, "workers.pid"))).toBe(false);
    },
  );

  it("rejects the template CV before claiming or starting workers", () => {
    run(["init"]);
    const profile = temp.workspace.profile;
    writeFileSync(
      profile,
      readFileSync(profile, "utf8").replace(
        "alex@example.com",
        "fixture@example.test",
      ),
    );
    const cv = join(temp.workspace.root, "cv.yaml");
    writeFileSync(
      cv,
      readFileSync(cv, "utf8").replace("Community Library", "Fixture Library"),
    );
    const rejected = {
      error: {
        code: "INVALID_CONFIG",
        message: expect.stringContaining("fictional example in cv.yaml"),
        details: [
          expect.objectContaining({ path: "summary" }),
          expect.objectContaining({ path: "sections.0.entries.1" }),
        ],
      },
    };
    expect(run(["next", "--claim", "--worker", "operator"], 2)).toMatchObject(
      rejected,
    );
    expect(
      run(["workers", "start", "--foreground"], 2, { ...temp.env, PATH: "" }),
    ).toMatchObject(rejected);
    expect(existsSync(join(temp.workspace.logs, "workers.pid"))).toBe(false);

    // A supplied PDF renders nothing from cv.yaml, so the example may stay.
    const template = readFileSync(cv, "utf8");
    mkdirSync(join(temp.workspace.root, "resumes"));
    writeFileSync(
      join(temp.workspace.root, "resumes", "mine.pdf"),
      "%PDF-1.7\n",
    );
    writeFileSync(
      cv,
      `${template.slice(0, template.indexOf("variants:"))}variants:\n  default: { file: resumes/mine.pdf }\n`,
    );
    expect(run(["next", "--claim", "--worker", "operator"])).toMatchObject({
      ok: true,
    });
  });

  it.skipIf(process.platform === "win32").each(["SIGHUP", "SIGKILL"] as const)(
    "cleans up registered agents after supervisor %s",
    async (signal) => {
      run(["init"]);
      configureCandidate();
      const store = Store.open(temp.workspace);
      const fake = fakeAgents(temp.workspace.root);
      const env = { ...temp.env, ...fake.env, JAF_TEST_AGENT_MODE: "hold" };
      const entry = fileURLToPath(
        new URL("./fixtures/workers-cli.mjs", import.meta.url),
      );
      const workers = (...args: string[]) => {
        const result = spawnSync(
          process.execPath,
          [entry, "--json", "workers", ...args],
          {
            env,
            cwd: temp.workspace.root,
            encoding: "utf8",
            timeout: 10_000,
          },
        );
        expect(result.status, result.stderr || result.stdout).toBe(0);
        return JSON.parse(result.stdout);
      };
      const registry = join(temp.workspace.logs, "workers.pid");
      let workerPid: number | undefined;
      try {
        store.addJob(seed("orphan"));
        const { pid } = workers("start");
        await vi.waitFor(
          () => {
            expect(existsSync(fake.log)).toBe(true);
          },
          { timeout: 10_000, interval: 50 },
        );
        const state = JSON.parse(readFileSync(registry, "utf8"));
        workerPid = state.workers[0].pid;
        expect(processIdentity(workerPid ?? 0)).toBe(state.workers[0].identity);
        const attempt = store.claimNext({
          worker: "w1",
          caps: { per_company: 3 },
          worker_session: state.session,
        });
        if (!attempt) throw new Error("Expected a claim");
        if (signal === "SIGKILL")
          store.markClick(attempt.attempt_id, undefined, undefined, {
            claim_token: attempt.claim_token,
          });
        process.kill(pid, signal);
        await vi.waitFor(() => expect(processIdentity(pid)).toBeUndefined(), {
          timeout: 10_000,
          interval: 50,
        });
        if (signal === "SIGKILL") {
          expect(existsSync(registry)).toBe(true);
          expect(processIdentity(workerPid ?? 0)).toBeDefined();
          workers("start");
          expect(store.getAttempt(attempt.attempt_id)?.status).toBe(
            "SUBMIT_UNCERTAIN",
          );
        } else {
          expect(existsSync(registry)).toBe(false);
          expect(
            store.getAttempt(attempt.attempt_id)?.released_at,
          ).not.toBeNull();
        }
        expect(processIdentity(workerPid ?? 0)).toBeUndefined();
      } finally {
        try {
          workers("stop");
        } finally {
          if (workerPid && processIdentity(workerPid))
            process.kill(-workerPid, "SIGKILL");
          store.close();
        }
      }
    },
    25_000,
  );

  it("validates manual flags and a whole JSON batch before adding postings", () => {
    run(["init"]);
    disableFitReview();
    const path = join(temp.workspace.root, "posting.txt");
    writeFileSync(path, "  \n");
    const add = [
      "jobs",
      "add",
      "--company",
      "Example Co",
      "--title",
      "Software Engineer",
    ];
    const url = "https://example.test/jobs/1";
    const file = ["--description-file", path];
    for (const flags of [[], [...file, "--description-stdin"]]) {
      expect(run([...add, "--url", url, ...flags], 2).error).toMatchObject({
        code: "USAGE",
      });
    }
    expect(run([...add, "--url", url, ...file], 2).error.code).toBe(
      "INVALID_INPUT",
    );
    writeFileSync(path, postings.en);
    for (const invalid of [
      ["--url", "file:///job"],
      ["--url", "https://fixture:password@example.test/job"],
      ["--url", url, "--apply-url", "https://fixture@example.test/apply"],
      ["--url", url, "--work-mode", "flexible"],
      ["--url", url, "--posted-at", "2026-02-30"],
    ]) {
      expect(run([...add, ...file, ...invalid], 2).error.code).toBe(
        "INVALID_INPUT",
      );
    }

    const input = join(temp.workspace.root, "postings.json");
    const job = {
      company: "Example Co",
      title: "Software Engineer",
      url,
      description: postings.en,
    };
    writeFileSync(input, JSON.stringify([job, { ...job, description: "" }]));
    expect(run(["jobs", "add", "--json", input], 2).error.code).toBe(
      "INVALID_INPUT",
    );
    expect(run(["screen"]).screened).toBe(0);

    writeFileSync(
      input,
      JSON.stringify([job, { ...job, url: "https://example.test/other" }]),
    );
    const added = run(["jobs", "add", "--json", input]).jobs;
    expect(added).toEqual([
      { job_id: expect.any(Number), duplicate: false },
      { job_id: added[0].job_id, duplicate: true },
    ]);
    expect(run(["boards", "validate"])).toMatchObject({
      results: [],
      failures: [],
    });
    expect(run(["discover"])).toMatchObject({
      results: [],
      failures: [],
      skipped: 0,
    });
    expect(run(["setup", "status"]).steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "boards", status: "done" }),
        expect.objectContaining({ id: "postings", status: "done" }),
      ]),
    );
  }, 20_000);

  it("deduplicates manual jobs against discovery and shares company caps across sources", () => {
    run(["init"]);
    disableFitReview();
    configureCandidate();
    const preferences = temp.workspace.preferences;
    writeFileSync(
      preferences,
      readFileSync(preferences, "utf8").replace(
        "per_company: 3",
        "per_company: 1",
      ),
    );
    const spec = {
      ats: "ashby",
      slug: "fixture",
      company: "Example, Inc.",
    } as const;
    const store = Store.open(temp.workspace);
    try {
      const board = store.registerBoard({
        ...spec,
        url: boardUrl(spec),
        added_by: "fixture",
      });
      store.refreshBoard(
        board,
        [
          {
            ats_job_id: "feed-1",
            title: "Software Engineer",
            url: "https://example.test/feed",
            apply_url: null,
            location: null,
            work_mode: null,
            posted_at: null,
            description: postings.en,
          },
        ],
        board.url,
      );
      const base = [
        "jobs",
        "add",
        "--company",
        "Example GmbH",
        "--description-stdin",
      ];
      const discovered = run(
        [
          ...base,
          "--title",
          "Software Engineer",
          "--url",
          "https://example.test/repost",
        ],
        0,
        temp.env,
        postings.en,
      ).jobs;
      expect(discovered).toEqual([{ job_id: 1, duplicate: true }]);
      const description = join(temp.workspace.root, "description.txt");
      writeFileSync(description, postings.de);
      const added = run([
        "jobs",
        "add",
        "--company",
        "Example Ltd",
        "--title",
        "Software Developer",
        "--url",
        "https://example.test/careers",
        "--apply-url",
        "https://example.test/application",
        "--location",
        "Boston, MA, US",
        "--work-mode",
        "remote",
        "--posted-at",
        "2026-01-03",
        "--description-file",
        description,
      ]).jobs;
      const manual = added[0].job_id;
      expect(store.getJob(manual)).toMatchObject({
        ats: "manual",
        company_norm: "example",
        status: "new",
        score: 0,
        apply_url: "https://example.test/application",
        posted_at: "2026-01-03T00:00:00.000Z",
        work_mode: "remote",
      });
      expect(run(["rank"]).ranked).toBe(0);
      expect(run(["screen", "--no-agent"])).toMatchObject({
        screened: 1,
        agent_remaining: 1,
      });
      const fake = fakeAgents(temp.workspace.root);
      expect(
        run(["screen"], 0, {
          ...temp.env,
          ...fake.env,
          JAF_TEST_SCREEN_FINDINGS: "[]",
        }),
      ).toMatchObject({
        screened: 2,
        agent_screened: 1,
      });
      expect(run(["rank"]).ranked).toBe(2);
      const claim = run(["next", "--claim", "--worker", "fixture"]);
      expect(claim).toMatchObject({
        job: { id: manual, score_breakdown: { geography: 2 } },
        snapshot: { language: "de", source: "manual" },
      });
      expect(run(["queue"]).jobs).toEqual([]);
      expect(run(["next", "--claim", "--worker", "other"]).job).toBeNull();
    } finally {
      store.close();
    }
  }, 20_000);

  it("summarizes parked gates and near misses, and trims output with --summary", () => {
    run(["init"]);
    disableFitReview();
    configureCandidate();
    const ids: Record<string, number> = {};
    const file = join(temp.workspace.root, "seed.json");
    for (const [key, title, company] of [
      ["match", "Software Engineer", "Example One"],
      ["berlin", "Solution Engineer - Berlin", "Example Two"],
      ["emea", "Solution Engineer (EMEA)", "Example Three"],
      ["lower", "solution engineer, Remote", "Example Four"],
      ["sales", "Sales Engineer", "Example Five"],
      ["junior", "Junior Solution Engineer", "Example Six"],
      ["excluded", "Solution Engineer | Contractor", "Example Seven"],
    ] as const) {
      writeFileSync(file, JSON.stringify(seed(key, { title, company })));
      ids[key] = run(["jobs", "add", "--json", "seed.json"]).jobs[0].job_id;
    }
    const preferences = temp.workspace.preferences;
    writeFileSync(
      preferences,
      readFileSync(preferences, "utf8").replace(
        "  titles: []",
        "  titles: [Contractor]",
      ),
    );
    const full = run(["screen", "--no-agent"]);
    const gate = "FIT/no_role_family";
    expect(full).toMatchObject({
      parked_count: 6,
      gate_summary: {
        [gate]: { parked: 6, alone: 4 },
        titles: { parked: 1, alone: 0 },
        seniority: { parked: 1, alone: 0 },
      },
      near_misses: [
        {
          title: "Solution Engineer",
          count: 3,
          sample_job_id: ids.berlin,
          relevance: ["engineer"],
        },
        {
          title: "Sales Engineer",
          count: 1,
          sample_job_id: ids.sales,
          relevance: ["engineer"],
        },
      ],
    });
    expect(full.parked).toHaveLength(6);
    expect(Array.isArray(full.flagged)).toBe(true);
    const summary = run(["screen", "--no-agent", "--summary"]);
    expect(summary).not.toHaveProperty("parked");
    expect(summary).not.toHaveProperty("flagged");
    expect(summary).toMatchObject({
      ok: true,
      parked_count: 6,
      gate_summary: full.gate_summary,
      near_misses: full.near_misses,
      warnings: [],
    });
    expect(
      run(["screen", "--no-agent", "--summary", "--near-misses", "1"])
        .near_misses,
    ).toEqual(full.near_misses.slice(0, 1));
    for (const bad of ["0", "201", "abc", "1.5"])
      expect(
        run(["screen", "--no-agent", "--near-misses", bad], 2),
      ).toMatchObject({ error: { code: "USAGE" } });
  }, 20_000);

  it("warns in doctor when a title exclusion matches a role family title", () => {
    run(["init"]);
    configureCandidate();
    const env = prerequisiteEnv();
    expect(run(["doctor"], 0, env).checks.exclusions).toMatchObject({
      status: "ok",
    });
    const preferences = temp.workspace.preferences;
    writeFileSync(
      preferences,
      readFileSync(preferences, "utf8")
        .replace(
          "synonyms: [Software Developer]",
          "synonyms: [Software Developer, Technical Account Manager]",
        )
        .replace("  titles: []", "  titles: [Manager, Contractor]"),
    );
    const doctor = run(["doctor"], 0, env);
    expect(doctor.checks.config.status).toBe("ok");
    expect(doctor.checks.exclusions).toMatchObject({
      status: "warn",
      detail:
        'exclusions.titles "Manager" also excludes role family synonym "Technical Account Manager".',
    });
  });

  it("claims a chosen job with next --job and explains refusals", () => {
    run(["init"]);
    configureCandidate();
    const store = Store.open(temp.workspace);
    let top: number;
    let chosen: number;
    try {
      top = store.addJob(seed("top", { score: 9 })).job.id;
      chosen = store.addJob(
        seed("chosen", { company: "Other Example", score: 1 }),
      ).job.id;
    } finally {
      store.close();
    }
    const job = String(chosen);
    expect(
      run(["next", "--job", job, "--worker", "operator"], 2),
    ).toMatchObject({ ok: false, error: { code: "USAGE" } });
    expect(
      run(["next", "--claim", "--job", "abc", "--worker", "operator"], 2),
    ).toMatchObject({ ok: false, error: { code: "USAGE" } });
    expect(
      run(["next", "--claim", "--job", "999", "--worker", "operator"], 3),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    const claim = run([
      "next",
      "--claim",
      "--job",
      job,
      "--worker",
      "operator",
    ]);
    expect(claim).toMatchObject({
      ok: true,
      job: { id: chosen, status: "claimed" },
      claim_token: expect.any(String),
      resumed: false,
    });
    // The token leads the object so a truncated read still recovers it.
    expect(Object.keys(claim).slice(0, 3)).toEqual([
      "ok",
      "attempt_id",
      "claim_token",
    ]);
    expect(Object.keys(claim).at(-1)).toBe("snapshot");
    // Claiming again recovers the same open attempt and token, with or
    // without --job, and reserves nothing new.
    for (const args of [["--job", job], []])
      expect(
        run(["next", "--claim", ...args, "--worker", "operator"]),
      ).toMatchObject({
        attempt_id: claim.attempt_id,
        claim_token: claim.claim_token,
        resumed: true,
        job: { id: chosen, status: "claimed" },
      });
    expect(run(["stats"]).rows).toEqual([
      { key: null, status: "claimed", count: 1 },
    ]);
    expect(
      run(["next", "--claim", "--job", job, "--worker", "other"], 3),
    ).toMatchObject({
      ok: false,
      error: {
        code: "CONFLICT",
        details: { job_id: chosen, reason: "not_ready", status: "claimed" },
      },
    });
    expect(run(["queue"]).jobs.map((item: { id: number }) => item.id)).toEqual([
      top,
    ]);
  });

  it("disables and enables a board from the CLI", () => {
    run(["init"]);
    const store = Store.open(temp.workspace);
    let job: number;
    try {
      // The fixture job registers its own board, ashby:fixture.
      job = store.addJob(seed("one", { company: "Fixture" })).job.id;
    } finally {
      store.close();
    }
    expect(run(["boards", "disable", "ashby", "Fixture"])).toMatchObject({
      ok: true,
      board: { ats: "ashby", slug: "fixture", status: "disabled" },
      changed: true,
      open_jobs: 1,
    });
    expect(run(["boards", "list"]).boards).toEqual([
      expect.objectContaining({ slug: "fixture", status: "disabled" }),
    ]);
    expect(run(["queue"]).jobs).toEqual([]);
    // Untargeted validation skips the disabled board instead of fetching it.
    expect(run(["boards", "validate"])).toMatchObject({
      results: [],
      failures: [],
    });
    expect(run(["boards", "disable", "ashby", "missing"], 3).error.code).toBe(
      "NOT_FOUND",
    );
    expect(run(["boards", "disable", "ashby"], 2).error.code).toBe("USAGE");
    const enabled = spawnSync(
      process.execPath,
      [cli, "boards", "enable", "ashby", "fixture"],
      { cwd: temp.workspace.root, env: temp.env, encoding: "utf8" },
    );
    expect(enabled.status, enabled.stderr).toBe(0);
    expect(enabled.stdout).toBe(
      "Enabled ashby:fixture. Discovery includes it again; its ranked jobs return to the queue.\n",
    );
    expect(run(["queue"]).jobs.map(({ id }: { id: number }) => id)).toEqual([
      job,
    ]);
  });

  it("names every job a fingerprint dismissal covers and restores their status", () => {
    run(["init"]);
    const store = Store.open(temp.workspace);
    let ids: number[];
    try {
      ids = [
        store.addJob(seed("req-1")).job.id,
        store.addJob(seed("req-2", { ats: "lever" })).job.id,
        store.addJob(seed("req-3", { ats: "workable" })).job.id,
      ];
    } finally {
      store.close();
    }
    const [first, ...others] = ids as [number, ...number[]];
    const human = (args: string[]) => {
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd: temp.workspace.root,
        env: temp.env,
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout;
    };
    expect(human(["jobs", "dismiss", String(first)])).toBe(
      `Dismissed job ${first}.\nAlso dismissed 2 other open job(s) with the same company and title: ${others.join(", ")}.\n`,
    );
    expect(run(["queue"]).jobs).toEqual([]);
    expect(human(["jobs", "restore", String(others[0])])).toBe(
      `Restored job ${others[0]} (ready).\nAlso restored 2 other open job(s) with the same company and title: ${[first, others[1]].join(", ")}.\n`,
    );
    expect(
      run(["queue"]).jobs.map(
        ({ id, status }: { id: number; status: string }) => [id, status],
      ),
    ).toEqual(ids.map((id) => [id, "ready"]));
  });

  it("dismisses across feed refreshes, preserves setup progress, and restores for screening", () => {
    run(["init"]);
    disableFitReview();
    configureCandidate();
    const spec = {
      ats: "ashby",
      slug: "fixture",
      company: "Example Inc.",
    } as const;
    const store = Store.open(temp.workspace);
    try {
      const board = store.registerBoard({
        ...spec,
        url: boardUrl(spec),
        added_by: "fixture",
      });
      const posting = {
        ats_job_id: "feed-1",
        title: "Software Engineer",
        url: "https://example.test/feed",
        apply_url: null,
        location: null,
        work_mode: null,
        posted_at: null,
        description: postings.en,
      };
      store.refreshBoard(board, [posting], board.url);
      run(["screen"]);
      run(["rank"]);
      const { id } = run(["queue"]).jobs[0];
      expect(
        run(["jobs", "dismiss", String(id), "--reason", "Declined in review"]),
      ).toEqual({
        ok: true,
        job_id: id,
        status: "dismissed",
        reason: "Declined in review",
        also_dismissed: [],
      });
      const refreshed = store.getBoard(board.ats, board.slug);
      if (!refreshed) throw new Error("Expected a registered board.");
      store.refreshBoard(
        refreshed,
        [
          {
            ...posting,
            description: `${postings.en} We also maintain an archive.`,
          },
        ],
        board.url,
      );
      const other = { ...spec, ats: "lever", company: "Example GmbH" } as const;
      const mirror = store.registerBoard({
        ...other,
        url: boardUrl(other),
        added_by: "fixture",
      });
      store.refreshBoard(mirror, [posting], mirror.url);
      const db = new DatabaseSync(temp.workspace.db, { readOnly: true });
      const mirrorId = db
        .prepare("SELECT id FROM jobs WHERE board_id = ?")
        .get(mirror.id)?.id;
      db.close();
      expect(run(["screen"]).screened).toBe(0);
      expect(run(["rank"]).ranked).toBe(0);
      expect(run(["queue"])).toEqual({ ok: true, stopped: false, jobs: [] });
      expect(run(["queue", "--include-dismissed"])).toMatchObject({
        jobs: [],
        dismissed: [{ id, status: "dismissed", reason: "Declined in review" }],
      });
      expect(run(["setup", "status"]).steps).toContainEqual(
        expect.objectContaining({
          id: "queue",
          status: "done",
          detail: expect.stringContaining("0 claimable jobs"),
        }),
      );
      expect(run(["next", "--claim", "--worker", "fixture"]).job).toBeNull();
      // The changed posting was reset to new by the refresh, so restore
      // reports that it needs screening and ranking again.
      expect(run(["jobs", "restore", String(id)])).toEqual({
        ok: true,
        job_id: id,
        status: "new",
        also_restored: [mirrorId],
        next_step: "jaf screen && jaf rank",
      });
      expect(run(["queue", "--include-dismissed"])).toMatchObject({
        jobs: [],
        dismissed: [],
      });
      expect(run(["rank"]).ranked).toBe(0);
      expect(run(["screen"]).screened).toBe(2);
      expect(run(["rank"]).ranked).toBe(2);
      const claim = run(["next", "--claim", "--worker", "fixture"]);
      expect(claim.job.id).toBe(id);
      expect(run(["jobs", "dismiss", String(id)], 3).error.message).toContain(
        "worker must skip",
      );
      run([
        "skip",
        String(claim.attempt_id),
        "--worker",
        "fixture",
        "--reason",
        "FIT",
        "--note",
        "Fixture",
      ]);
      expect(run(["jobs", "dismiss", String(id)], 3).error.message).toContain(
        "Job is done",
      );
    } finally {
      store.close();
    }
  }, 30_000);

  it.each([
    {
      name: "low-confidence guess",
      mode: "posting",
      primary: "fr",
      listed: "English",
      text: postings.de,
      language: null,
      guess: "de",
      confidence: confidentLanguage - 0.01,
      answer: "fr",
      variant: "engineering",
    },
    {
      name: "posting language at the inclusive screening threshold",
      mode: "posting",
      primary: "fr",
      listed: "English",
      text: postings.de,
      language: "de",
      confidence: confidentLanguage,
      answer: "de",
      variant: "german",
    },
    {
      name: "posting language",
      mode: "posting",
      primary: "fr",
      listed: "English",
      text: postings.de,
      language: "de",
      answer: "de",
      variant: "german",
    },
    {
      name: "profile override",
      mode: "profile",
      primary: "fr",
      listed: "English",
      text: postings.de,
      language: "de",
      answer: "fr",
      variant: "german",
    },
    {
      name: "primary fallback",
      mode: "posting",
      primary: "fr",
      listed: "English",
      text: "Build a catalog.",
      language: null,
      answer: "fr",
      variant: "engineering",
    },
    {
      name: "legacy profile",
      mode: "profile",
      primary: null,
      listed: "Deutsch",
      text: postings.en,
      language: "en",
      answer: "de",
      variant: "engineering",
    },
    {
      name: "missing language",
      mode: "posting",
      primary: null,
      listed: null,
      text: "Build a catalog.",
      language: null,
      answer: null,
      variant: "engineering",
    },
  ])(
    "resolves answer and CV languages for $name",
    ({
      mode,
      primary,
      listed,
      text,
      language,
      guess,
      confidence,
      answer,
      variant,
    }) => {
      run(["init"]);
      disableFitReview();
      configureCandidate();
      const { profile, preferences, root } = temp.workspace;
      const original = readFileSync(profile, "utf8");
      writeFileSync(
        profile,
        original.replace(
          "languages:\n  - language: English\n    level: fluent",
          (primary ? `primary_language: ${primary}\n` : "") +
            (listed
              ? `languages:\n  - language: ${listed}\n    level: fluent`
              : "languages: []"),
        ),
      );
      writeFileSync(
        preferences,
        readFileSync(preferences, "utf8")
          .replace(
            "cv_language_variants: {}",
            "cv_language_variants: { de: german }",
          )
          .replace("answer_language: posting", `answer_language: ${mode}`)
          .replace("non_english: agent", "non_english: queue"),
      );
      const cv = join(root, "cv.yaml");
      writeFileSync(
        cv,
        `${readFileSync(cv, "utf8")}  german: { include: [library-catalog] }\n`,
      );
      const {
        jobs: [added],
      } = run(
        [
          "jobs",
          "add",
          "--company",
          "Example Co",
          "--title",
          "Software Engineer",
          "--url",
          "https://example.test/job",
          "--description-stdin",
        ],
        0,
        temp.env,
        text,
      );
      if (confidence !== undefined) {
        const store = Store.open(temp.workspace);
        try {
          const snapshot = store.getLatestSnapshot(added.job_id);
          if (!snapshot) throw new Error("Expected a fixture snapshot.");
          store.savePostingLanguage(snapshot.id, "de", confidence);
        } finally {
          store.close();
        }
      }
      run(["screen"]);
      run(["rank"]);
      const claim = run(["next", "--claim", "--worker", "fixture"]);
      expect(claim).toMatchObject({
        snapshot: { language: guess ?? language },
        language,
        answer_language: answer,
        suggested_cv_variant: variant,
      });
      expect(claim.language_guess).toBe(guess);
      expect(run(["next", "--claim", "--worker", "fixture-2"])).toEqual({
        ok: true,
        attempt_id: null,
        claim_token: null,
        job: null,
        snapshot: null,
        language: null,
        answer_language: null,
        suggested_cv_variant: null,
      });
    },
  );

  it("initializes, doctors, seeds, claims, marks, records, and reports stats", () => {
    expect(run(["init"])).toMatchObject({
      ok: true,
      copied: ["answers.yaml", "cv.yaml", "preferences.yaml", "profile.yaml"],
    });
    expect(run(["init"])).toMatchObject({ ok: true, copied: [] });
    disableFitReview();
    configureCandidate();
    expect(run(["doctor"], 5, { ...temp.env, PATH: "" })).toMatchObject({
      error: {
        code: "DOCTOR_FAILED",
        details: {
          checks: {
            agents: { status: "missing" },
            config: { status: "ok" },
            database: { status: "ok" },
          },
        },
      },
    });
    const checks = run(["doctor"], 0, prerequisiteEnv()).checks;
    expect(checks).toMatchObject({
      config: { status: "ok" },
      database: { status: "ok" },
      node: { status: "ok" },
      chrome: { status: "ok", detail: { path: expect.any(String) } },
      agents: {
        status: "ok",
        detail: {
          codex: { found: true, path: expect.any(String) },
          claude: { found: true, path: expect.any(String) },
        },
      },
    });

    writeFileSync(
      join(temp.workspace.root, "seed.json"),
      JSON.stringify(seed("cli")),
    );
    expect(run(["jobs", "add", "--json", "seed.json"])).toMatchObject({
      jobs: [{ job_id: expect.any(Number), duplicate: false }],
    });
    expect(run(["rank"])).toMatchObject({ ranked: 0 });
    expect(run(["screen"])).toMatchObject({ screened: 1 });
    expect(run(["rank"])).toMatchObject({ ranked: 1 });
    const claim = run(["next", "--claim", "--worker", "cli-worker"]);
    expect(claim).toMatchObject({
      ok: true,
      snapshot: { description: "Build a library catalog.", source: "manual" },
      job: { status: "claimed", ats: "manual" },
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
    expect(run(["mark-click", id, "--claim-token", "wrong"], 3)).toMatchObject({
      error: {
        code: "CONFLICT",
        message: expect.stringContaining("claim token"),
      },
    });
    expect(
      run(["mark-click", id, "--claim-token", claim.claim_token]),
    ).toMatchObject({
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
      run(
        [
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
        ],
        0,
        { ...temp.env, JAF_CLAIM_TOKEN: claim.claim_token },
      ),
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
      rows: [{ key: "manual", status: "SUBMITTED", count: 1 }],
      summary: {
        submitted: 1,
        uncertain: 0,
        needs_user_review: 0,
        skipped_by_reason: {},
        blocked: 0,
      },
    });
    expect(run(["next", "--claim", "--worker", "cli-worker"])).toMatchObject({
      ok: true,
      attempt_id: null,
    });
  }, 20_000);

  it("validates supplied PDFs and resolves explicit and implicit defaults", () => {
    run(["init"]);
    const yaml = join(temp.workspace.root, "cv.yaml");
    const template = readFileSync(yaml, "utf8");
    const pdf = join(temp.workspace.root, "supplied.pdf");
    writeFileSync(
      yaml,
      "sections: []\nvariants:\n  supplied: { file: supplied.pdf }\n",
    );
    expect(
      run(["cv", "build", "--variant", "default"], 3).error.details.available,
    ).toEqual(["supplied"]);
    const unusable = (message: RegExp) =>
      expect(run(["cv", "build"], 2).error).toMatchObject({
        code: "INVALID_CONFIG",
        details: [
          {
            file: yaml,
            path: "variants.supplied.file",
            message: expect.stringMatching(message),
          },
        ],
      });
    unusable(/missing/);
    writeFileSync(pdf, "Fictional text file");
    unusable(/%PDF-/);
    writeFileSync(pdf, "%PDF-1.7\nFictional PDF\n");
    truncateSync(pdf, 5 * 1024 * 1024 + 1);
    unusable(/exceeds/);
    writeFileSync(yaml, "variants:\n  supplied: { file: cv }\n");
    unusable(/regular file|EISDIR/);

    writeFileSync(pdf, "%PDF-1.7\nFictional PDF\n");
    writeFileSync(
      yaml,
      `variants:\n  default: { file: ${JSON.stringify(pdf)} }\n`,
    );
    const [supplied] = run(["cv", "build"]).builds;
    expect(supplied).toMatchObject({ path: pdf, variant: "default" });
    expect(readdirSync(temp.workspace.cv)).toEqual([]);
    writeFileSync(yaml, `${template}  default: { file: supplied.pdf }\n`);
    expect(run(["cv", "build"]).builds).toEqual([
      supplied,
      expect.objectContaining({ variant: "engineering" }),
    ]);
    expect(readdirSync(temp.workspace.cv)).toEqual([
      expect.stringMatching(/^cv-engineering-/),
    ]);
    expect(readFileSync(pdf, "utf8")).toBe("%PDF-1.7\nFictional PDF\n");
    writeFileSync(yaml, `${template}  supplied: { file: supplied.pdf }\n`);
    expect(run(["cv", "list"]).variants).toEqual([
      expect.objectContaining({ variant: "engineering" }),
      { ...supplied, variant: "supplied" },
    ]);
    const { builds } = run(["cv", "build"]);
    expect(builds.map(({ variant }: { variant: string }) => variant)).toEqual([
      "default",
      "engineering",
      "supplied",
    ]);
    expect(run(["cv", "list"]).variants).toEqual(builds);
    writeFileSync(
      yaml,
      `${template}  supplied: { file: supplied.pdf, include: [library-catalog] }\n`,
    );
    expect(run(["cv", "build"], 2).error.code).toBe("INVALID_CONFIG");
  }, 20_000);

  it("exports the pinned application, verified staged CV, and company history", async () => {
    run(["init"]);
    writeFileSync(
      temp.workspace.answers,
      `answers:
  - match: ["catalog project"]
    type: text
    answer: Alex Example built a prototype for a community library catalog. It served two teams and cut lookup time by 25%.
    source: profile.experience_claims
    grounding: A fictional catalog project.
`,
    );
    const source = join(temp.workspace.cv, "source.pdf");
    const staged = join(temp.workspace.cv, "staged.pdf");
    const original = Buffer.from("%PDF-1.7\nFictional CV for Alex Example\n");
    const sha256 = createHash("sha256").update(original).digest("hex");
    writeFileSync(source, original);
    writeFileSync(staged, original);
    writeFileSync(
      join(temp.workspace.root, "cv.yaml"),
      "variants:\n  engineering:\n    file: cv/source.pdf\n",
    );
    const [built] = run(["cv", "build"]).builds;
    expect(built).toEqual({ variant: "engineering", path: source, sha256 });
    expect(run(["cv", "list"]).variants).toEqual([built]);
    const store = Store.open(temp.workspace);
    let first: number;
    let second: number;
    let jobId: number;
    let otherJobId: number;
    let submittedAt: string | null;
    try {
      const caps = { per_company: 3 };
      const claim = () => {
        const result = store.claimNext({ worker: "fixture", caps });
        if (!result) throw new Error("No fixture claim.");
        return result.attempt_id;
      };
      const unused = seed("unused", { company: "Fictional Elsewhere" });
      unused.job.status = "new";
      store.addJob(unused);
      const posting = seed("first", { title: "Catalog Engineer" });
      posting.job.url += "?gh_jid=12345&verificationToken=posting-marker";
      posting.job.location = "Example City";
      const { job } = store.addJob(posting);
      jobId = job.id;
      first = claim();
      await store.attachCv(
        job.url,
        built.path,
        async (path) => {
          expect(readFileSync(path)).toEqual(original);
          return {
            attachment: { path: staged, sha256: built.sha256, mode: "input" },
          };
        },
        first,
      );
      store.markClick(first, undefined, undefined, { worker: "fixture" });
      const answer = (question: string, answer: JsonValue) => ({
        question,
        answer,
        field_type: "text",
      });
      submittedAt = (
        await store.record(
          first,
          {
            status: "SUBMITTED",
            evidence:
              "Application received. Security code: 627149\nUse code **792163**.\n419 673 is your login code.\nhttps://example.com/a/evidence-marker",
            confirmation_url: "https://example.com/a/confirmation-marker",
            cv_variant: "engineering",
            answers: [
              answer(
                "Describe your catalog project.",
                "Alex Example built a prototype for a community library catalog. It served two teams and cut lookup time by 25%.",
              ),
              answer("When can you start?", "2027-01-15"),
              answer("What are your salary expectations?", 82000),
              answer("Enter the code sent to your email", 873594),
              answer("Extra fields", {
                certification: "Yes",
                emailSecurityCode: "nested-marker",
                verificationToken: "token-marker",
              }),
              answer(
                "Application notes",
                "Keep the receipt. https://example.com/%76erify/url-marker",
              ),
            ],
          },
          { worker: "fixture" },
        )
      ).submitted_at;

      const board = store.getBoard(posting.board.ats, posting.board.slug);
      if (!board) throw new Error("Missing fixture board.");
      store.refreshBoard(
        board,
        [
          {
            ats_job_id: posting.job.ats_job_id,
            title: job.title,
            url: job.url,
            apply_url: null,
            location: job.location,
            work_mode: null,
            posted_at: null,
            description: "A later description that was not used for the claim.",
          },
        ],
        "fictional refresh",
      );
      expect(store.getLatestSnapshot(jobId)?.description).toContain(
        "later description",
      );

      otherJobId = store.addJob(
        seed("second", {
          ats: "lever",
          company: "Example Company LLC",
          title: "Catalog Engineer!",
        }),
      ).job.id;
      second = claim();
      await store.record(
        second,
        {
          status: "BLOCKED",
          reason: "Application form requires manual intervention.",
          evidence: "Requires manual intervention.",
          cv_variant: "general",
          answers: [
            answer("Preferred start date", "2027-02-01"),
            answer("Desired compensation", 87000),
          ],
        },
        { worker: "fixture" },
      );
    } finally {
      store.close();
    }
    writeFileSync(source, "%PDF-1.7\nEdited later\n");

    const result = run(["export", String(first)]);
    expect(result).toMatchObject({
      index: null,
      warnings: [],
      packs: [{ attempt_id: first, job_id: jobId, cv: { sha256 } }],
    });
    const [pack] = result.packs;
    expect(pack.directory).toBe(
      join(
        temp.workspace.root,
        "exports",
        "example-company",
        "catalog-engineer",
      ),
    );
    expect(readFileSync(pack.cv.path)).toEqual(original);
    const markdown = readFileSync(pack.markdown, "utf8");
    for (const expected of [
      "Catalog Engineer at Example Company",
      "https://example.com/jobs/first?gh_jid=12345",
      "Example City",
      submittedAt,
      "Application received.",
      "Verified staged CV",
      "Build a library catalog.",
      "Portfolio project notes.",
      "A fictional catalog project.",
      "It served two teams and cut lookup time by 25%",
      "BLOCKED (Application form requires manual intervention.) · CV general",
      "start date: this attempt — 2027-01-15",
      "salary expectations: this attempt — 82000",
      "87000",
      "### 6. Application notes",
      "redacted verification data",
    ])
      expect(markdown).toContain(expected);
    expect(markdown).not.toMatch(
      /later description|627149|792163|419 673|873594|(?:posting|evidence|confirmation|nested|token|url)-marker/,
    );
    expect(markdown.indexOf("### 2. When can you start?")).toBeLessThan(
      markdown.indexOf("### 3. What are your salary expectations?"),
    );

    expect(run(["export", String(jobId)]).packs[0].attempt_id).toBe(second);
    expect(run(["export", `job:${jobId}`]).packs[0].attempt_id).toBe(first);
    expect(run(["export", String(otherJobId)]).packs[0].attempt_id).toBe(
      second,
    );
    expect(run(["export", "Fictional Elsewhere"], 3).error.code).toBe(
      "NOT_FOUND",
    );

    const company = run([
      "export",
      "example company, inc.",
      "--out",
      "company-prep",
    ]);
    expect(
      company.packs.map((app: { attempt_id: number }) => app.attempt_id),
    ).toEqual([first, second]);
    expect(
      readdirSync(join(temp.workspace.root, "company-prep")).sort(),
    ).toEqual([
      "catalog-engineer",
      `catalog-engineer--attempt-${second}`,
      "index.md",
    ]);
    expect(readFileSync(company.index, "utf8")).toContain(
      `(catalog-engineer--attempt-${second}/interview-prep.md)`,
    );

    writeFileSync(source, original);
    writeFileSync(staged, "%PDF-1.7\nWrong staged bytes\n");
    const mismatch = run(["export", `attempt:${first}`, "--out", "mismatch"]);
    expect(mismatch.warnings[0]).toContain("SHA-256 does not match");
    expect(mismatch.packs[0].cv).toBeNull();
    expect(readdirSync(join(temp.workspace.root, "mismatch"))).toEqual([
      "interview-prep.md",
    ]);
    expect(readFileSync(mismatch.packs[0].markdown, "utf8")).toContain(
      mismatch.warnings[0].split(". ").slice(1).join(". "),
    );
  }, 20_000);

  it("reports outcome summaries and all requested stats groupings", async () => {
    run(["init"]);
    const store = Store.open(temp.workspace);
    const caps = { per_company: 10 };
    const day = "2026-01-10";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${day}T12:00Z`));
    try {
      for (const [index, status] of (
        [
          "SUBMITTED",
          "SUBMIT_UNCERTAIN",
          "BLOCKED",
          "FIT",
          "FIT",
          "LANGUAGE",
          "MANUAL",
          "NEEDS_USER",
        ] as const
      ).entries()) {
        const ats = index % 2 === 0 ? "ashby" : "lever";
        const company =
          index % 2 === 0 ? "Example Company LLC" : "Example Company, Inc.";
        store.addJob(
          seed(`count-${index}`, {
            ats,
            company,
            title: `Fictional role ${index}`,
          }),
        );
        const claim = store.claimNext({ worker: "fixture", caps });
        if (!claim) throw new Error("No fixture claim.");
        if (status === "FIT" || status === "LANGUAGE")
          store.skip(
            claim.attempt_id,
            {
              reason: status,
              note: "Fictional skip",
            },
            { claim_token: claim.claim_token },
          );
        else
          await store.record(
            claim.attempt_id,
            {
              status,
              reason:
                status === "SUBMITTED" || status === "SUBMIT_UNCERTAIN"
                  ? undefined
                  : "Application form needs manual review.",
              answers: [],
              evidence: "Fictional outcome",
            },
            { claim_token: claim.claim_token },
          );
      }
      store.addJob(seed("reclaim", { title: "Reclaimed role" }));
      store.claimNext({ worker: "fixture", caps });
      vi.setSystemTime(new Date(`${day}T13:01Z`));
      expect(store.reclaimStale(60).requeued).toHaveLength(1);
      store.claimNext({ worker: "fixture", caps });
    } finally {
      vi.useRealTimers();
      store.close();
    }
    const summary = {
      submitted: 1,
      uncertain: 1,
      needs_user_review: 3,
      skipped_by_reason: { FIT: 2, LANGUAGE: 1 },
      blocked: 1,
    };
    for (const [group, key, status, count] of [
      ["status", "SKIPPED", "SKIPPED", 3],
      ["ats", "lever", "SUBMIT_UNCERTAIN", 1],
      ["day", day, "claimed", 1],
      ["reason", "FIT", "SKIPPED", 2],
      ["company", "example company", "SKIPPED", 3],
    ] as const) {
      expect(run(["stats", "--by", group])).toMatchObject({
        by: group,
        summary,
        rows: expect.arrayContaining([{ key, status, count }]),
      });
    }
    expect(run(["stats"])).toMatchObject({
      by: null,
      summary,
      rows: expect.arrayContaining([
        { key: null, status: "claimed", count: 1 },
      ]),
    });
  }, 20_000);

  it("removes superseded CV renders unless an attempt records or may still use them", async () => {
    run(["init"]);
    const source = join(temp.workspace.root, "cv.yaml");
    const yaml = readFileSync(source, "utf8");
    const revise = (headline: string) =>
      writeFileSync(source, yaml.replace("Software Engineer", headline));
    const files = () => readdirSync(temp.workspace.cv).sort();
    const names = (builds: { path: string }[]) =>
      builds.map(({ path }) => basename(path)).sort();
    const [original] = run(["cv", "build", "--variant", "engineering"]).builds;
    const pdf = readFileSync(original.path);
    const [fallback] = run(["cv", "build", "--variant", "default"]).builds;

    const store = Store.open(temp.workspace);
    try {
      store.addJob(seed("fictional-cv", { score: 10 }));
      const owner = { worker: "fixture" };
      const claim = store.claimNext({ ...owner, caps: { per_company: 3 } });
      if (!claim) throw new Error("Expected a fixture claim.");
      revise("Application Developer");
      const inFlight = run(["cv", "build", "--variant", "engineering"]);
      const [revised] = inFlight.builds;
      expect(revised.path).not.toBe(original.path);
      expect(inFlight.removed).toEqual([]);
      expect(readFileSync(original.path)).toEqual(pdf);

      await store.record(
        claim.attempt_id,
        {
          status: "SUBMITTED",
          answers: [],
          evidence: "Fictional confirmation",
          cv_variant: "engineering",
          cv_path: original.path,
        },
        owner,
      );
      revise("Catalog Developer");
      const rebuilt = run(["cv", "build", "--variant", "engineering"]);
      expect(rebuilt.removed).toEqual([revised.path]);
      expect(readFileSync(original.path)).toEqual(pdf);
      expect(files()).toEqual(names([original, fallback, ...rebuilt.builds]));
    } finally {
      store.close();
    }

    writeFileSync(source, yaml.replace(/variants:[\s\S]*/, "variants: {}\n"));
    const { builds, removed } = run(["cv", "build", "--variant", "default"]);
    expect(builds).toEqual([fallback]);
    expect(removed).toEqual([expect.stringMatching(/cv-engineering-/)]);
    expect(files()).toEqual(names([original, fallback]));
    expect(run(["cv", "list"]).variants).toEqual([fallback]);

    writeFileSync(source, yaml);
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

    writeFileSync(source, yaml);
    const occupied = join(
      temp.workspace.cv,
      `cv-default-${"0".repeat(64)}.pdf`,
    );
    mkdirSync(occupied);
    expect(run(["cv", "build", "--variant", "default"]).removed).toEqual([]);
    expect(existsSync(occupied)).toBe(true);
    writeFileSync(temp.workspace.db, "Not a fixture database");
    expect(run(["cv", "build", "--variant", "default"])).toMatchObject({
      builds: [fallback],
      removed: [],
      warnings: [expect.stringContaining("Superseded CV renders were kept")],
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
    disableFitReview();
    configureCandidate();
    const { profile } = temp.workspace;
    writeFileSync(
      profile,
      readFileSync(profile, "utf8").replace(
        "work_authorization:\n",
        "work_authorization:\n  FR:\n    authorized: true\n    requires_sponsorship: false\n",
      ),
    );
    // park turns the missing UK authorization into a parked posting.
    writeFileSync(
      temp.workspace.preferences,
      readFileSync(temp.workspace.preferences, "utf8").replace(
        "unknown_sponsorship: queue",
        "unknown_sponsorship: park",
      ),
    );
    const spec = { ats: "ashby", slug: "example", company: "Example" } as const;
    const { jobs, source } = await fetchBoard(spec, {
      xml: vi.fn(),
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
      const post = {
        ...posting,
        title: "Senior Software Engineer",
        location: "Paris, France",
      };
      const other = { ...post, ats_job_id: "other", title: "Indexer" };
      const overseas = {
        ...post,
        ats_job_id: "overseas",
        location: "Remote - UK",
        work_mode: "remote" as const,
      };
      store.refreshBoard(board, [post, other, overseas], source);

      expect(run(["rank"])).toMatchObject({ ranked: 0 });
      expect(run(["screen"])).toMatchObject({
        screened: 1,
        parked: [
          { findings: [{ gate: "FIT/no_role_family", result: "fail" }] },
          { findings: [{ gate: "authorization", result: "fail" }] },
        ],
      });
      expect(run(["rank"])).toMatchObject({ ranked: 1 });
      expect(run(["queue", "--top", "1"])).toMatchObject({
        jobs: [
          {
            ats_job_id: post.ats_job_id,
            title: post.title,
            company_norm: "example",
            location: "Paris, France",
            url: post.url,
            score: expect.any(Number),
            score_breakdown: {
              role_family: 3,
              matched_role_family: "software-engineering",
            },
          },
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
            title: "Software Developer",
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
        parked: expect.arrayContaining([
          { job_id: 2, findings: [expect.objectContaining({ gate: "years" })] },
        ]),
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
          { gate: "FIT/no_role_family", result: "fail" },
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
    disableFitReview();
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
    configureCandidate();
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
        details: { checks: { config: { status: "invalid" } } },
      },
    });
  }, 20_000);

  it("rehearses without submitting and re-queues drafts when rehearsal ends", () => {
    run(["init"]);
    configureCandidate();
    const store = Store.open(temp.workspace);
    let jobId: number;
    try {
      jobId = store.addJob(seed("rehearsal")).job.id;
    } finally {
      store.close();
    }
    expect(run(["rehearse", "status"])).toEqual({
      ok: true,
      rehearsal: false,
      active_rehearsal_attempts: 0,
    });
    expect(run(["rehearse", "on"])).toEqual({
      ok: true,
      rehearsal: true,
      requeued_jobs: [],
    });
    expect(run(["setup", "status"])).toMatchObject({ rehearsal: true });
    const human = spawnSync(process.execPath, [cli, "setup", "status"], {
      env: temp.env,
      encoding: "utf8",
    });
    expect(human.stdout).toContain("Rehearsal is on");
    expect(run(["workers", "status"])).toMatchObject({
      running: false,
      stopped: false,
      rehearsal: true,
    });
    const claim = run(["next", "--claim", "--worker", "cli-worker"]);
    expect(claim).toMatchObject({ rehearsal: true, job: { id: jobId } });
    const id = String(claim.attempt_id);
    const token = ["--claim-token", claim.claim_token];
    expect(run(["mark-click", id, ...token], 8)).toMatchObject({
      ok: false,
      error: {
        code: "REHEARSAL",
        message: expect.stringContaining("record DRAFTED"),
      },
    });
    // Refused before any browser work, so no Chrome is needed here.
    expect(
      run(
        [
          "form",
          "submit",
          id,
          ...token,
          "--worker",
          "cli-worker",
          "--tab",
          "fixture-tab",
          "--url",
          claim.job.url,
          "--selector",
          "button[type=submit]",
        ],
        8,
      ),
    ).toMatchObject({ error: { code: "REHEARSAL" } });
    writeFileSync(join(temp.workspace.root, "answers.json"), "[]");
    const record = (status: string, code = 0) =>
      run(
        [
          "record",
          id,
          ...token,
          "--status",
          status,
          "--answers",
          "answers.json",
          "--evidence",
          "Form complete before the final submit.",
        ],
        code,
      );
    expect(record("SUBMITTED", 8)).toMatchObject({
      error: { code: "REHEARSAL" },
    });
    expect(record("DRAFTED")).toMatchObject({
      attempt: { status: "DRAFTED", rehearsal: true },
    });
    expect(run(["stats", "--timing", "--mode", "rehearsal"])).toMatchObject({
      timing: {
        mode: "rehearsal",
        attempts: 1,
        by_status: { DRAFTED: { count: 1 } },
      },
    });
    expect(run(["stats", "--timing", "--mode", "live"]).timing.attempts).toBe(
      0,
    );
    expect(run(["stats", "--mode", "live"], 2)).toMatchObject({
      error: { code: "USAGE" },
    });
    expect(run(["rehearse", "maybe"], 2)).toMatchObject({
      error: { code: "USAGE" },
    });

    const registry = join(temp.workspace.logs, "workers.pid");
    writeFileSync(
      registry,
      JSON.stringify({
        pid: process.pid,
        identity: processIdentity(process.pid),
        session: "rehearsal-supervisor",
        agent: "codex",
        permission: "scoped",
        count: 1,
        workers: [],
      }),
    );
    expect(run(["rehearse", "off"], 3)).toMatchObject({
      error: { code: "CONFLICT", message: expect.stringContaining("workers") },
    });
    expect(existsSync(temp.workspace.rehearsal)).toBe(true);
    rmSync(registry);
    expect(run(["rehearse", "off"])).toEqual({
      ok: true,
      rehearsal: false,
      requeued_jobs: [jobId],
    });
    expect(existsSync(temp.workspace.stop)).toBe(false);
    expect(run(["next", "--claim", "--worker", "cli-worker"])).toMatchObject({
      rehearsal: false,
      job: { id: jobId },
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
      run([
        "skip",
        id,
        "--reason",
        "FIT",
        "--note",
        "checked",
        "--worker",
        "cli-worker",
      ]),
    ).toMatchObject({
      attempt: {
        status: "SKIPPED",
        reason: "FIT",
        confirmation_text: "checked",
      },
    });
  }, 20_000);

  it.each(["MANUAL", "NEEDS_USER", "BLOCKED"])(
    "requires and persists a reason for %s",
    (status) => {
      run(["init"]);
      const store = Store.open(temp.workspace);
      store.addJob(seed("reason"));
      const claim = store.claimNext({
        worker: "cli-worker",
        caps: { per_company: 3 },
      });
      store.close();
      if (!claim) throw new Error("Expected a claim");
      writeFileSync(join(temp.workspace.root, "answers.json"), "[]");
      const args = [
        "record",
        String(claim.attempt_id),
        "--status",
        status,
        "--answers",
        "answers.json",
        "--evidence",
        "Inspected the application form.",
        "--worker",
        "cli-worker",
      ];
      for (const reason of [[], ["--reason", " \t"], ["--reason", ""]]) {
        expect(run([...args, ...reason], 2)).toMatchObject({
          ok: false,
          error: {
            code: "USAGE",
            message: expect.stringContaining("--reason"),
          },
        });
      }
      const reason = "Application form requires an account.";
      expect(run([...args, "--reason", `  ${reason}  `])).toMatchObject({
        attempt: { status, reason },
      });
      expect(run(["stats", "--by", "reason"]).rows).toContainEqual({
        key: reason,
        status,
        count: 1,
      });
    },
  );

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
    expect(Store.check(temp.workspace)).toEqual({
      schema_version: migrations.length,
    });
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
