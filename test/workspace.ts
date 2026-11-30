import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveWorkspace } from "../src/config/index.js";
import { jobFingerprint, normalizeCompany } from "../src/store/identity.js";
import type { AddJobInput } from "../src/store/index.js";

export const migrations = readdirSync(
  new URL("../migrations/", import.meta.url),
)
  .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/u.test(name))
  .sort();

export function seedLegacyDatabase(
  path: string,
  version: number,
  seed: (db: DatabaseSync) => void,
): void {
  const db = new DatabaseSync(path);
  try {
    db.function("normalize_company", (value) =>
      normalizeCompany(String(value)),
    );
    db.function("job_fingerprint", (company, title) =>
      jobFingerprint(String(company), String(title)),
    );
    // One transaction, as the store applies migrations. Committing each
    // statement separately syncs a rollback journal per statement, which
    // takes seconds on Windows runners.
    db.exec("BEGIN");
    for (const migration of migrations.slice(0, version))
      db.exec(
        readFileSync(
          new URL(`../migrations/${migration}`, import.meta.url),
          "utf8",
        ),
      );
    db.exec(`PRAGMA user_version = ${version}`);
    seed(db);
    db.exec("COMMIT");
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

export function cleanJafEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.toUpperCase().startsWith("JAF_"),
    ),
  );
}

export function temporaryWorkspace() {
  const workspace = resolveWorkspace(mkdtempSync(join(tmpdir(), "jaf test ")));
  return {
    workspace,
    env: { ...cleanJafEnv(), JAF_HOME: workspace.root },
    cleanup: () =>
      rmSync(workspace.root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      }),
  };
}

export function seed(
  atsJobId: string,
  options: {
    ats?: string;
    company?: string;
    title?: string;
    score?: number;
  } = {},
): AddJobInput {
  const {
    ats = "ashby",
    company = "Example Company",
    title = "Software Engineer",
    score = 1,
  } = options;
  return {
    board: {
      ats,
      slug: company.trim().toLowerCase().replace(/\s+/g, "-"),
      company,
      url: "https://example.com/board",
    },
    job: {
      ats_job_id: atsJobId,
      title,
      score,
      url: `https://example.com/jobs/${atsJobId}`,
      score_breakdown: { relevance: score },
    },
    snapshot: {
      description: "Build a library catalog.",
      source: "test",
    },
  };
}
