import {
  mkdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkWorkspace } from "../src/cli/health.js";
import { setupStatus } from "../src/cli/setup.js";
import { prepareWorkspace } from "../src/config/index.js";
import { buildCVs } from "../src/cv/index.js";
import { boardUrl } from "../src/registry/schema.js";
import { Store } from "../src/store/index.js";
import { seed, seedLegacyDatabase, temporaryWorkspace } from "./workspace.js";

vi.mock("../src/agents/run.js", () => ({
  findAgentCli: (agent: string) =>
    agent === "codex" ? "/fixture/codex" : null,
}));
vi.mock("../src/browser/executable.js", () => ({
  findChrome: () => "/fixture/chrome",
}));

describe("setup status", () => {
  let temp: ReturnType<typeof temporaryWorkspace>;
  let store: Store;
  let cvSource: string;

  beforeEach(() => {
    temp = temporaryWorkspace();
    prepareWorkspace(temp.workspace);
    store = Store.open(temp.workspace, { create: true });
    cvSource = join(temp.workspace.root, "cv.yaml");
  });

  afterEach(() => {
    store.close();
    temp.cleanup();
  });

  const status = () => setupStatus(temp.workspace);

  it("puts the language CV approval in the CV step and the mapping in preferences", async () => {
    const setup = readFileSync(
      new URL("../skill/setup/SKILL.md", import.meta.url),
      "utf8",
    );
    const steps = (await status()).steps.map(({ id }) => id);
    const cv = setup.split("\n## cv\n")[1]?.split("\n## ")[0];
    const preferences = setup.split("\n## preferences\n")[1]?.split("\n## ")[0];
    expect(steps.indexOf("cv")).toBeLessThan(steps.indexOf("preferences"));
    expect(cv).toMatch(/ask[^.]+language-specific CVs[^.]+approve/iu);
    expect(cv).not.toContain("`cv_language_variants`");
    expect(preferences).toMatch(/map[^.]+approved[^.]+cv_language_variants/iu);
  });
  function edit(file: string, from: string, to: string) {
    writeFileSync(file, readFileSync(file, "utf8").replace(from, to));
  }
  function personalize() {
    const { profile, answers, preferences } = temp.workspace;
    edit(profile, "alex@example.com", "alex@fictional.example.test");
    writeFileSync(answers, "answers: []\n");
    edit(preferences, "software-engineering", "catalog-engineering");
    edit(cvSource, "Community Library", "Fictional Library");
    edit(cvSource, "Neighborhood Trail", "Fictional Trail");
    edit(cvSource, "I build tools", "Alex Fictional builds tools");
  }
  async function checkStep(id: string) {
    const result = (await status()).steps.find((step) => step.id === id);
    if (!result) throw new Error(`Missing setup step: ${id}`);
    return result;
  }
  function discover(title = "Software Engineer", target = store) {
    const spec = { ats: "ashby", slug: "example", company: "Example" } as const;
    const board =
      target.getBoard(spec.ats, spec.slug) ??
      target.registerBoard({
        ...spec,
        url: boardUrl(spec),
        added_by: "fixture",
      });
    target.refreshBoard(
      board,
      [
        {
          ats_job_id: "fictional-catalog",
          title,
          url: "https://example.test/fictional-catalog",
          apply_url: null,
          location: "US",
          work_mode: "remote",
          posted_at: null,
          description: "Work on a fictional library catalog.",
        },
      ],
      "fixture",
    );
  }
  function rank() {
    store.screenJobs(() => ({
      findings: [{ gate: "fixture", result: "pass", evidence: "Fictional" }],
    }));
    store.rankJobs(() => ({ score: 0, score_breakdown: {} }));
  }
  function claim(atsJobId: string) {
    store.addJob(seed(atsJobId, { title: atsJobId, score: 10 }));
    const owner = { worker: "operator" };
    const claim = store.claimNext({ ...owner, caps: { per_company: 3 } });
    if (!claim) throw new Error("Expected a fixture claim.");
    return { id: claim.attempt_id, owner };
  }

  it("reports the ordered steps and detects the answer template after parsing", async () => {
    const fresh = await status();
    expect(fresh.next).toMatchObject({ step: "profile" });
    expect(fresh.next?.detail).toBe(
      "profile.yaml (identity.email): The example.com address is a placeholder.",
    );
    expect(fresh.steps.map(({ id, status }) => [id, status])).toEqual([
      ["prerequisites", "done"],
      ["workspace", "done"],
      ["profile", "todo"],
      ["answers", "todo"],
      ["cv", "todo"],
      ["preferences", "todo"],
      ["boards", "todo"],
      ["postings", "todo"],
      ["queue", "todo"],
      ["browser", "todo"],
      ["first_application", "todo"],
      ["email", "optional"],
      ["workers", "optional"],
    ]);
    const { profile, answers } = temp.workspace;
    edit(profile, "alex@example.com", "alex@fictional.example.test");
    writeFileSync(answers, `# Same answers\n${readFileSync(answers, "utf8")}`);
    expect((await status()).next).toMatchObject({
      step: "answers",
      detail: expect.stringContaining("shipped example"),
    });
    writeFileSync(answers, "answers: [");
    expect((await status()).next).toMatchObject({
      step: "answers",
      detail: expect.stringMatching(/answers\.yaml.*Invalid YAML \(.+\)\.$/),
    });
    writeFileSync(answers, "answers: []");
    expect((await status()).next).toMatchObject({ step: "cv" });
    expect((await checkStep("answers")).status).toBe("done");
  });

  it("keeps the CV step open while cv.yaml holds any shipped example content", async () => {
    personalize();
    const source = readFileSync(cvSource, "utf8");
    edit(cvSource, "Fictional Trail", "Neighborhood Trail");
    expect((await status()).next).toEqual({
      step: "cv",
      detail:
        "cv.yaml still contains the shipped example (sections.0.entries.1). Replace it with the candidate's CV, then run jaf cv build.",
    });
    writeFileSync(cvSource, source);
    edit(cvSource, "Alex Fictional builds tools", "I build tools");
    expect((await status()).next?.detail).toContain("example (summary)");
    writeFileSync(cvSource, source);
    expect((await status()).next).toMatchObject({
      step: "cv",
      command: "jaf cv build",
    });
  });

  it("accepts the example sections when every variant is a supplied PDF", async () => {
    personalize();
    const { root } = temp.workspace;
    const template = readFileSync(
      new URL("../templates/cv.example.yaml", import.meta.url),
      "utf8",
    );
    const sections = template.slice(0, template.indexOf("variants:"));
    mkdirSync(join(root, "resumes"));
    writeFileSync(join(root, "resumes", "mine.pdf"), "%PDF-1.7\n");
    writeFileSync(
      cvSource,
      `${sections}variants:\n  default: { file: resumes/mine.pdf }\n  engineering: { file: resumes/mine.pdf }\n`,
    );
    expect(await checkStep("cv")).toMatchObject({
      status: "done",
      detail: expect.stringContaining("engineering"),
    });

    // A generated variant would render the example into a PDF.
    writeFileSync(
      cvSource,
      `${sections}variants:\n  default: { file: resumes/mine.pdf }\n  engineering: { include: [trail-guide] }\n`,
    );
    expect(await checkStep("cv")).toMatchObject({
      status: "todo",
      detail: expect.stringContaining(
        "shipped example (summary, sections.0.entries.1)",
      ),
    });
  });

  it("reports unchanged fields and template role families without blocking", async () => {
    personalize();
    const { profile, preferences } = temp.workspace;
    edit(profile, "Alex Example", "Alex Fictional");
    edit(
      preferences,
      "exclusions:",
      "  - name: software-engineering\n    titles: [Software Engineer]\n    synonyms: [Software Developer]\n    cv_variant: engineering\nexclusions:",
    );
    await buildCVs(temp.workspace, "engineering");
    expect(await checkStep("profile")).toMatchObject({
      status: "done",
      warnings: expect.arrayContaining([
        expect.stringContaining("profile.identity.phone "),
        expect.stringContaining("profile.location.city "),
        expect.stringContaining("profile.availability.notice_days "),
        expect.stringContaining("profile.experience_claims "),
      ]),
    });
    const step = await checkStep("preferences");
    expect(step).toMatchObject({
      status: "done",
      warnings: expect.arrayContaining([
        expect.stringContaining("preferences.geographies "),
        expect.stringContaining("preferences.role_families.1 "),
      ]),
    });
    expect(step.warnings).not.toContainEqual(
      expect.stringContaining("preferences.role_families.0 "),
    );
    // Defaults the user is meant to keep never produce template warnings.
    for (const kept of ["ranking_weights", "workers", "caps", "work_modes"])
      expect(step.warnings).not.toContainEqual(
        expect.stringContaining(`preferences.${kept}`),
      );
    const profileWarnings = (await checkStep("profile")).warnings;
    for (const kept of [
      "profile.identity.name",
      "profile.work_authorization",
      "profile.availability.willing_to_relocate",
      "profile.salary",
      "profile.canonical_cv_source",
    ]) {
      expect(profileWarnings).not.toContainEqual(expect.stringContaining(kept));
    }
    expect((await status()).next).toMatchObject({ step: "boards" });
  });

  it("requires the explicitly configured agent even when preferences are invalid", async () => {
    const { preferences } = temp.workspace;
    edit(preferences, "agent: codex", "agent: claude");
    edit(preferences, "max_years_required: 5", "max_years_required: invalid");
    expect((await status()).next).toMatchObject({
      step: "prerequisites",
      detail:
        "Install claude (configured in workers.agent) and add it to PATH.",
    });
    expect(await checkWorkspace(temp.workspace)).toMatchObject({
      agents: { status: "missing", detail: { required: "claude" } },
      config: { status: "invalid" },
    });
  });

  it("warns when the fit review runs without profile skills", async () => {
    personalize();
    const { profile, preferences } = temp.workspace;
    const warning = expect.stringContaining(
      "screening.fit_review is agent but profile.yaml has no skills",
    );
    const doctor = async () =>
      (await checkWorkspace(temp.workspace)).fit_review;
    const profileWarnings = async () => (await checkStep("profile")).warnings;

    // The template ships no skills.
    expect(await doctor()).toMatchObject({ status: "warn", detail: warning });
    expect(await profileWarnings()).toContainEqual(warning);

    edit(profile, "skills: []", "skills: [TypeScript]");
    expect(await doctor()).toMatchObject({ status: "ok" });
    expect(await profileWarnings()).not.toContainEqual(warning);

    edit(profile, "skills: [TypeScript]", "skills: []");
    edit(preferences, "fit_review: agent", "fit_review: off");
    expect(await doctor()).toMatchObject({ status: "ok" });
    expect(await profileWarnings()).not.toContainEqual(warning);
  });

  it("asks for skills from the CV during onboarding", () => {
    const setup = readFileSync(
      new URL("../skill/setup/SKILL.md", import.meta.url),
      "utf8",
    );
    const profile = setup.split("\n## profile\n")[1]?.split("\n## ")[0];
    expect(profile).toMatch(/`skills(?:\[\])?`/u);
    expect(profile).toMatch(/fit review/iu);
  });

  it("warns when park mode would park every posting in the geographies", async () => {
    personalize();
    const { profile, preferences } = temp.workspace;
    const warning = expect.stringContaining(
      "screening.unknown_sponsorship is park",
    );
    const doctor = async () => (await checkWorkspace(temp.workspace)).screening;
    const preferenceWarnings = async () =>
      (await checkStep("preferences")).warnings;

    // The template candidate is authorized in the US geography.
    edit(
      preferences,
      "unknown_sponsorship: queue",
      "unknown_sponsorship: park",
    );
    expect(await doctor()).toMatchObject({ status: "ok" });
    expect(await preferenceWarnings()).not.toContainEqual(warning);

    edit(profile, "authorized: true", "authorized: false");
    edit(profile, "requires_sponsorship: false", "requires_sponsorship: true");
    expect(await doctor()).toMatchObject({ status: "warn", detail: warning });
    expect(await preferenceWarnings()).toContainEqual(warning);

    edit(
      preferences,
      "unknown_sponsorship: park",
      "unknown_sponsorship: queue",
    );
    expect(await doctor()).toMatchObject({ status: "ok" });
    expect(await preferenceWarnings()).not.toContainEqual(warning);
  });

  it("requires a CV source before checking preferences and reports read, parse, and schema reasons", async () => {
    personalize();
    rmSync(cvSource);
    for (const [yaml, reason] of [
      [null, /cv\.yaml: File is missing \(ENOENT\)\.$/],
      ["sections: [", /cv\.yaml: Invalid YAML \(.+\)\.$/],
      [
        "sections: []",
        /cv\.yaml \(sections\): Define at least one section or a file variant\.$/,
      ],
    ] as const) {
      if (yaml) writeFileSync(cvSource, yaml);
      expect((await status()).next).toEqual({
        step: "cv",
        detail: expect.stringMatching(reason),
      });
      expect(await checkStep("preferences")).toMatchObject({
        status: "todo",
        detail: expect.stringMatching(
          new RegExp(
            `^cv\\.yaml must load before CV variants can be checked: ${reason.source}`,
          ),
        ),
      });
    }
    writeFileSync(temp.workspace.profile, "identity: [");
    expect((await status()).next).toMatchObject({
      step: "profile",
      detail: expect.stringMatching(/profile\.yaml.*Invalid YAML \(.+\)/),
    });
  });

  it("checks every referenced CV, explains each failure, and checks all variants when preferences are invalid", async () => {
    personalize();
    const { preferences, root } = temp.workspace;
    const source = readFileSync(cvSource, "utf8");
    writeFileSync(
      cvSource,
      `${source}  missing: { file: missing.pdf }\n  text: { file: text.pdf }\n  large: { file: large.pdf }\n`,
    );
    writeFileSync(join(root, "text.pdf"), "Fictional text");
    const large = join(root, "large.pdf");
    writeFileSync(large, "%PDF-1.7\n");
    truncateSync(large, 5 * 1024 * 1024 + 1);
    const original = readFileSync(preferences, "utf8");
    edit(
      preferences,
      "exclusions:",
      `${["missing", "text", "large"]
        .map(
          (name) =>
            `  - { name: ${name}, titles: [${name}], synonyms: [], cv_variant: ${name} }\n`,
        )
        .join("")}exclusions:`,
    );
    const { next } = await status();
    expect(next).toEqual({ step: "cv", detail: expect.any(String) });
    expect(next?.detail).toMatch(
      /engineering: Generated PDF has not been built/,
    );
    expect(next?.detail).toMatch(
      /missing: .*PDF file is missing.*[^.]\. Supply a readable PDF/,
    );
    expect(next?.detail).toMatch(/text: .*Expected a %PDF- header/);
    expect(next?.detail).toMatch(/large: .*PDF exceeds/);
    await buildCVs(temp.workspace, "engineering");
    writeFileSync(preferences, original);
    expect((await checkStep("cv")).status).toBe("done");
    writeFileSync(preferences, "role_families: [");
    expect((await checkStep("cv")).detail).toContain(
      "default: Generated PDF has not been built",
    );
    expect((await checkStep("cv")).detail).toContain("large:");
    expect((await checkStep("preferences")).detail).toMatch(
      /preferences\.yaml.*Invalid YAML \(.+\)/,
    );
    writeFileSync(
      preferences,
      original.replace("cv_variant: engineering", "cv_variant: unknown"),
    );
    expect((await status()).next).toEqual({
      step: "cv",
      detail: expect.stringContaining("unknown: Unknown variant"),
    });
    expect((await checkStep("preferences")).status).toBe("todo");
  });

  it("validates and checks language CVs even when no role family uses them", async () => {
    personalize();
    const { preferences, root } = temp.workspace;
    edit(
      preferences,
      "cv_language_variants: {}",
      "cv_language_variants: { de: german }",
    );
    await buildCVs(temp.workspace, "engineering");
    expect(await checkStep("preferences")).toMatchObject({
      status: "todo",
      detail: expect.stringContaining("cv_language_variants.de"),
    });
    expect(await checkStep("cv")).toMatchObject({
      status: "todo",
      detail: expect.stringContaining("german: Unknown variant"),
    });
    writeFileSync(
      cvSource,
      `${readFileSync(cvSource, "utf8")}  german: { file: german.pdf }\n`,
    );
    expect((await checkStep("preferences")).status).toBe("done");
    expect(await checkStep("cv")).toMatchObject({
      status: "todo",
      detail: expect.stringContaining("PDF file is missing: german.pdf"),
    });
    writeFileSync(join(root, "german.pdf"), "%PDF-1.7\n");
    expect(await checkStep("cv")).toMatchObject({
      status: "done",
      detail: expect.stringContaining("engineering, german"),
    });
  });

  it("requires an unmatched-role default and offers a build for unbuilt or stale generated PDFs", async () => {
    personalize();
    const { preferences, profile } = temp.workspace;
    expect((await status()).next).toMatchObject({
      step: "cv",
      detail: expect.stringContaining(
        "engineering: Generated PDF has not been built",
      ),
      command: "jaf cv build",
    });
    await buildCVs(temp.workspace, "engineering");
    edit(
      preferences,
      "allow_unmatched_roles: false",
      "allow_unmatched_roles: true",
    );
    expect((await status()).next).toMatchObject({
      step: "cv",
      detail: expect.stringContaining(
        "default: Generated PDF has not been built",
      ),
      command: "jaf cv build",
    });
    await buildCVs(temp.workspace);
    edit(profile, "Alex Example", "Alex Fictional");
    expect((await status()).next).toMatchObject({
      step: "cv",
      detail: expect.stringMatching(
        /engineering: Generated PDF is stale.*default: Generated PDF is stale/,
      ),
      command: "jaf cv build",
    });
  });

  it("advances to queue after importing only a scouted posting", async () => {
    personalize();
    await buildCVs(temp.workspace, "engineering");
    expect((await status()).next).toMatchObject({ step: "boards" });
    store.addScoutedPostings([
      {
        company: "Fictional Library",
        title: "Catalog Engineer",
        url: "https://jobs.example.test/catalog",
        description: "Build a fictional library catalog.",
        identity_keys: [],
        valid_through: null,
      },
    ]);
    expect(await checkStep("boards")).toMatchObject({ status: "done" });
    expect(await checkStep("postings")).toMatchObject({ status: "done" });
    expect((await status()).next).toMatchObject({ step: "queue" });
  });

  it("keeps ranked queue progress through a refresh and reports claimability and the daily cap", async () => {
    personalize();
    await buildCVs(temp.workspace, "engineering");
    expect((await status()).next).toMatchObject({ step: "boards" });
    discover();
    expect((await status()).next).toMatchObject({
      step: "queue",
      command: "jaf discover && jaf screen --summary && jaf rank",
    });
    rank();
    expect(await checkStep("queue")).toMatchObject({
      status: "done",
      detail: "1 claimable job.",
    });
    expect((await status()).next).toMatchObject({
      step: "browser",
      command: "jaf browser start",
    });
    mkdirSync(temp.workspace.browser);
    const { preferences } = temp.workspace;
    edit(preferences, "daily: null", "daily: 1");
    const { id, owner } = claim("fictional-assistant");
    expect(await checkStep("queue")).toMatchObject({
      status: "done",
      detail:
        "0 claimable jobs. The daily cap is reached. Wait for the cap to reset.",
    });
    store.skip(id, { reason: "FIT", note: "Fictional role" }, owner);
    discover("Software Developer");
    expect(await checkStep("queue")).toMatchObject({
      status: "done",
      detail:
        "0 claimable jobs. The queue is empty. Run jaf discover, jaf screen, and jaf rank for more jobs.",
    });
    expect((await status()).next).toMatchObject({
      step: "first_application",
      detail: expect.stringContaining("SKIPPED (FIT). Claim another job."),
      command: "jaf next --claim --worker operator",
    });
  });

  it("offers ranking before mentioning a zero daily cap", async () => {
    personalize();
    await buildCVs(temp.workspace, "engineering");
    const { preferences } = temp.workspace;
    edit(preferences, "daily: null", "daily: 0");
    discover();
    expect((await status()).next).toEqual({
      step: "queue",
      detail:
        "0 claimable jobs. Run jaf discover, jaf screen, and jaf rank to build the queue.",
      command: "jaf discover && jaf screen --summary && jaf rank",
    });
    rank();
    expect(await checkStep("queue")).toMatchObject({
      status: "done",
      detail:
        "0 claimable jobs. The daily cap is zero. Ask the user before changing it.",
    });
    discover("Software Developer");
    expect(await checkStep("queue")).toMatchObject({
      status: "done",
      detail:
        "0 claimable jobs. The queue is empty. Run jaf discover, jaf screen, and jaf rank for more jobs.",
    });
  });

  it("backfills previously ranked queue progress on upgrade", async () => {
    const workspace = {
      ...temp.workspace,
      db: join(temp.workspace.root, "version-five.sqlite"),
    };
    seedLegacyDatabase(workspace.db, 5, (db) =>
      db.exec(`
      INSERT INTO boards (id, ats, slug, company, url, added_by)
        VALUES (1, 'ashby', 'example', 'Example', 'https://jobs.ashbyhq.com/example', 'fixture');
      INSERT INTO jobs (id, board_id, ats, ats_job_id, company_norm, title, title_norm, fingerprint,
          url, first_seen_at, score, score_breakdown, status)
        VALUES (1, 1, 'ashby', 'fictional-catalog', 'example', 'Software Engineer', 'software engineer',
          'fixture', 'https://example.test/fictional-catalog', '2026-01-01T00:00:00.000Z', 3, '{}', 'ready');
      INSERT INTO screens (job_id, gate, result, evidence, at)
        VALUES (1, 'fixture', 'pass', 'Fictional', '2026-01-01T00:00:00.000Z');
    `),
    );
    const queueStep = async () =>
      (await setupStatus(workspace)).steps.find(({ id }) => id === "queue");
    expect((await queueStep())?.status).toBe("done");
    const upgraded = Store.open(workspace);
    try {
      discover("Software Developer", upgraded);
      expect(upgraded.getJob(1)?.status).toBe("new");
      expect((await queueStep())?.status).toBe("done");
    } finally {
      upgraded.close();
    }
    // Migrating a legacy database and reopening it is slow on Windows runners.
  }, 20_000);

  it.each(["MANUAL", "NEEDS_USER", "DRAFTED", "BLOCKED"] as const)(
    "does not count %s as the first application and retains queue progress from a claim",
    async (outcome) => {
      const { id, owner } = claim("fictional-librarian");
      const reason =
        outcome === "DRAFTED" ? undefined : "Application form was blocked.";
      await store.record(
        id,
        { status: outcome, reason, evidence: "Fictional outcome", answers: [] },
        owner,
      );
      expect(await checkStep("first_application")).toMatchObject({
        status: "todo",
        detail: expect.stringContaining(
          `ended as ${outcome}${reason ? ` (${reason})` : ""}. Claim another job.`,
        ),
      });
      expect(await checkStep("queue")).toMatchObject({
        status: "done",
        detail: expect.stringContaining("0 claimable"),
      });
    },
  );

  it.each(["SUBMITTED", "SUBMIT_UNCERTAIN", "ALREADY"] as const)(
    "counts %s, keeping completed setup stable with an empty or stopped queue",
    async (outcome) => {
      personalize();
      await buildCVs(temp.workspace, "engineering");
      discover();
      rank();
      mkdirSync(temp.workspace.browser);
      const { id, owner } = claim("fictional-librarian");
      if (outcome !== "ALREADY")
        store.markClick(id, undefined, undefined, owner);
      await store.record(
        id,
        { status: outcome, evidence: "Fictional outcome", answers: [] },
        owner,
      );
      discover("Software Developer");
      expect(await status()).toMatchObject({
        next: null,
        complete: true,
        steps: expect.arrayContaining([
          expect.objectContaining({ id: "email", status: "optional" }),
          expect.objectContaining({ id: "workers", status: "optional" }),
          expect.objectContaining({
            id: "queue",
            status: "done",
            detail: expect.stringContaining("0 claimable"),
          }),
        ]),
      });
      store.setStopped(true);
      expect(await status()).toMatchObject({ complete: false });
      expect((await status()).next).toEqual({
        step: "stopped",
        detail:
          "The user stopped this workspace with jaf stop. Ask the user before running jaf resume.",
      });
      expect((await checkStep("queue")).status).toBe("done");
    },
  );

  it("reports email and workers as optional until configured", async () => {
    const { preferences, logs } = temp.workspace;
    const initial = readFileSync(preferences, "utf8");
    const log = join(logs, "workers.log");
    writeFileSync(log, "");
    expect((await checkStep("workers")).status).toBe("optional");
    expect((await checkStep("email")).status).toBe("optional");
    writeFileSync(
      preferences,
      initial.replace("enabled: false", "enabled: true"),
    );
    expect((await checkStep("email")).status).toBe("optional");
    edit(preferences, "provider: null", "provider: gmail");
    expect((await checkStep("email")).status).toBe("done");
    edit(preferences, "enabled: true", "enabled: false");
    expect((await checkStep("email")).status).toBe("optional");
    writeFileSync(
      log,
      "2026-06-15T12:00:00.000Z Supervisor 1234 started for 1 codex workers.\n",
    );
    expect((await checkStep("workers")).status).toBe("done");
  });
});
