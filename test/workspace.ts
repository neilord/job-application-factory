import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWorkspace } from "../src/config/index.js";
import type { AddJobInput } from "../src/store/index.js";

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
