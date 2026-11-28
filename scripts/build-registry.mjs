#!/usr/bin/env node
// Rebuilds data/registry/boards.json from the pinned ats-directory dataset.
// Run after `pnpm build`:
//   node scripts/build-registry.mjs [--dataset <dir>] [--out <file>] [--report <file>]
// With --dataset, reads companies.jsonl and blocklist.txt from that directory
// instead of downloading them at the pinned commit.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const repository = "https://github.com/moonie0201/ats-directory";
// Update both together when moving to a newer dataset.
const commit = "055911218e6e359ef8600f2cd875932dfdfbd90b";
const raw = `https://raw.githubusercontent.com/moonie0201/ats-directory/${commit}`;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  options: {
    dataset: { type: "string" },
    out: {
      type: "string",
      default: join(root, "data", "registry", "boards.json"),
    },
    report: { type: "string" },
  },
});

const { PublicHttp } = await import(join(root, "dist/discovery/http.js"));
const { buildRegistry, parseDataset } = await import(
  join(root, "dist/registry/build.js")
);

async function download(file) {
  const response = await fetch(`${raw}/${file}`);
  if (!response.ok)
    throw new Error(`Unable to download ${file} (HTTP ${response.status}).`);
  return response.text();
}

const [jsonl, blocklist] = values.dataset
  ? ["companies.jsonl", "blocklist.txt"].map((file) =>
      readFileSync(join(values.dataset, file), "utf8"),
    )
  : await Promise.all([download("companies.jsonl"), download("blocklist.txt")]);

const { candidates, skipped } = parseDataset(jsonl, blocklist);
process.stderr.write(
  `${JSON.stringify({ event: "dataset", candidates: candidates.length, skipped })}\n`,
);

// A throwaway cache keeps Retry-After holds out of any real workspace.
const http = new PublicHttp(
  fetch,
  1000,
  mkdtempSync(join(tmpdir(), "jaf-registry-")),
);
const started = Date.now();
let last = 0;
const { file, report } = await buildRegistry({
  candidates,
  source: { url: repository, commit, license: "CC0-1.0" },
  http,
  onProgress(progress) {
    if (Date.now() - last < 5000 && progress.done !== progress.total) return;
    last = Date.now();
    process.stderr.write(
      `${JSON.stringify({ event: "progress", ...progress, elapsed_ms: Date.now() - started })}\n`,
    );
  },
});

mkdirSync(dirname(values.out), { recursive: true });
// One board per line keeps rebuild diffs readable.
const { boards, ...head } = file;
writeFileSync(
  values.out,
  `${JSON.stringify({ ...head, boards: [] }, null, 2).replace(
    '"boards": []',
    () =>
      `"boards": [\n${boards.map((board) => `    ${JSON.stringify(board)}`).join(",\n")}\n  ]`,
  )}\n`,
);
const summary = {
  out: values.out,
  elapsed_ms: Date.now() - started,
  skipped,
  ...report,
  failures: undefined,
  failure_count: report.failures.length,
};
if (values.report)
  writeFileSync(values.report, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
