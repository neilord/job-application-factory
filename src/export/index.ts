import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  answersSchema,
  loadYamlConfig,
  profileSchema,
  type WorkspacePaths,
} from "../config/index.js";
import { JafError } from "../errors.js";
import type {
  ApplicationHistoryRow,
  ApplicationSelector,
  Store,
} from "../store/index.js";
import {
  confirmationEvidence,
  postingUrl,
  scrubAnswer,
  scrubText,
} from "./privacy.js";
import { answerDifferences, answerText, claimsToReview } from "./review.js";

const packFile = "interview-prep.md";
const missing = "Unavailable";

function selectorFor(value: string): ApplicationSelector {
  if (value.startsWith("company:")) return { company: value.slice(8).trim() };
  const match = /^(?:(attempt|job):)?([1-9][0-9]*)$/.exec(value);
  if (!match) {
    if (/^(?:attempt|job):/.test(value))
      throw new JafError(
        "USAGE",
        "Expected a positive integer after attempt: or job:.",
      );
    return { company: value };
  }
  const id = Number(match[2]);
  if (!Number.isSafeInteger(id))
    throw new JafError("USAGE", "Expected a safe integer application ID.");
  return match[1] === "job" ? { jobId: id } : { attemptId: id };
}

function slug(label: string, fallback: string) {
  const normalized = scrubText(label).normalize("NFKC").toLowerCase();
  const slug =
    Array.from(normalized.replace(/[^\p{L}\p{N}]+/gu, "-"))
      .slice(0, 54)
      .join("")
      .replace(/^-|-$/g, "") || fallback;
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug)
    ? `--${slug}`
    : slug;
}

function roleFolders(history: ApplicationHistoryRow[]) {
  const used = new Set<string>();
  return new Map(
    history.map((app) => {
      const base = slug(app.title, "role");
      if (used.has(base) || app.status === "reclaimed")
        return [app.attempt_id, `${base}--attempt-${app.attempt_id}`] as const;
      used.add(base);
      return [app.attempt_id, base] as const;
    }),
  );
}

function companyFolder(company: string) {
  const base = slug(company, "company");
  return company.replaceAll(" ", "-") === base
    ? base
    : `${base}--${createHash("sha256").update(company).digest("hex").slice(0, 12)}`;
}

async function saveMarkdown(path: string, markdown: string) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, markdown, { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function copyVerifiedCv(app: ApplicationHistoryRow, directory: string) {
  const path = app.cv_attachment_path ?? app.cv_path;
  if (!path && !app.cv_sha256) return {};
  if (!path || !app.cv_sha256)
    return {
      warning:
        "The CV path or stored SHA-256 is missing. No CV copy was exported.",
    };

  const temp = join(directory, `.cv-${randomUUID()}.tmp`);
  try {
    if (!(await stat(path)).isFile())
      throw new Error("CV is not a regular file");
    const hash = createHash("sha256");
    await pipeline(
      createReadStream(path),
      async function* (source) {
        for await (const chunk of source) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(temp, { flags: "wx", mode: 0o600 }),
    );
    const sha256 = hash.digest("hex");
    if (sha256 !== app.cv_sha256)
      return {
        warning:
          "CV SHA-256 does not match the stored hash. No CV copy was exported.",
      };

    const ext = extname(path).toLowerCase();
    const file = `cv-${sha256}${/^\.(?:pdf|docx?|odt|rtf|txt|pages)$/.test(ext) ? ext : ""}`;
    await rename(temp, join(directory, file));
    return { file, sha256, staged: app.cv_attachment_path !== null };
  } catch {
    return {
      warning:
        "The recorded CV could not be read or copied. No CV copy was exported.",
    };
  } finally {
    await rm(temp, { force: true });
  }
}

function inline(text: string) {
  return scrubText(text)
    .replace(/\s+/g, " ")
    .replace(/[\\`*_{}[\]<>|~]/g, "\\$&");
}

function literal(text: string) {
  let length = 2;
  for (const [run] of text.matchAll(/`+/g))
    length = Math.max(length, run.length);
  const fence = "`".repeat(length + 1);
  return `${fence}text\n${text}\n${fence}`;
}

function show(value: string | null) {
  return value ? inline(value) : missing;
}

function status(app: ApplicationHistoryRow) {
  return `${app.status}${app.reason ? ` (${inline(app.reason)})` : ""}`;
}

function renderPack(
  app: ApplicationHistoryRow,
  history: ApplicationHistoryRow[],
  cv: Awaited<ReturnType<typeof copyVerifiedCv>>,
  claims: ReturnType<typeof claimsToReview>,
) {
  const lines = [
    `# ${inline(app.title)} at ${inline(app.company)}`,
    "",
    `- Attempt ${app.attempt_id} · Job ${app.job_id} · ${status(app)}`,
    `- Posting: ${postingUrl(app.url)}`,
    `- Location: ${show(app.location)}`,
    `- Submitted (UTC): ${show(app.submitted_at)}`,
    `- CV variant: ${show(app.cv_variant)}`,
    `- Recorded CV SHA-256: ${show(app.cv_sha256)}`,
    cv.file
      ? `- Verified ${cv.staged ? "staged CV" : "manually recorded CV"}: [${cv.file}](${cv.file})`
      : `- CV copy: ${cv.warning ?? missing}`,
    "",
    "## Confirmation evidence",
    "",
    app.confirmation_text
      ? literal(confirmationEvidence(app.confirmation_text))
      : missing,
    ...(app.confirmation_url
      ? ["", "The recorded confirmation URL is omitted for privacy."]
      : []),
    "",
    "## Questions and answers",
    "",
  ];
  if (!app.answers.length) lines.push("No answers recorded.", "");
  for (const [index, { question, answer }] of app.answers.entries())
    lines.push(
      `### ${index + 1}. ${inline(question)}`,
      "",
      literal(answerText(answer)),
      "",
    );

  lines.push("## Job description at claim time", "");
  if (app.description !== null)
    lines.push(
      `Snapshot fetched ${app.snapshot_fetched_at} (UTC).`,
      "",
      literal(scrubText(app.description)),
      "",
    );
  else lines.push("No snapshot was pinned to this attempt.", "");

  lines.push("## Claims to be ready to defend", "");
  if (!claims.length)
    lines.push(
      "No experience matches or quantitative statements detected.",
      "",
    );
  for (const { index, experience, grounding, quantitative } of claims) {
    lines.push(`### Answer ${index + 1}`, "");
    for (const { claim, evidence } of experience)
      lines.push(
        `- Profile claim to check: ${inline(claim)}\n  - Evidence: ${inline(evidence)}`,
      );
    for (const entry of grounding)
      lines.push(
        `- Standing answer grounding (${inline(entry.source)}): ${inline(entry.grounding)}`,
      );
    for (const statement of quantitative)
      lines.push(`- Quantitative statement: ${inline(statement)}`);
    lines.push("");
  }

  lines.push("## Other attempts at this company", "");
  const others = history.filter(
    ({ attempt_id }) => attempt_id !== app.attempt_id,
  );
  if (!others.length) lines.push("No other attempts recorded.", "");
  for (const other of others) {
    lines.push(
      `- Attempt ${other.attempt_id} · ${inline(other.title)} · ${status(other)} · CV ${show(other.cv_variant)}`,
    );
    for (const { label, current, other: previous } of answerDifferences(
      app.answers,
      other.answers,
    ))
      lines.push(
        `  - ${inline(label)}: this attempt — ${inline(answerText(current))}. Attempt ${other.attempt_id} — ${inline(answerText(previous))}.`,
      );
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export async function exportApplications(
  store: Store,
  workspace: WorkspacePaths,
  input: string,
  out?: string,
) {
  let selector = selectorFor(input.trim());
  let history = store.applicationHistory(selector);
  if (
    "attemptId" in selector &&
    !history.length &&
    /^\d+$/.test(input.trim())
  ) {
    selector = { jobId: selector.attemptId };
    history = store.applicationHistory(selector);
  }
  const selected = history.filter((app) => {
    if ("attemptId" in selector) return app.attempt_id === selector.attemptId;
    if (app.status === "reclaimed") return false;
    return !("jobId" in selector) || app.job_id === selector.jobId;
  });
  const first = selected[0];
  if (!first)
    throw new JafError(
      "NOT_FOUND",
      "No application attempts matched the selector.",
    );

  for (const app of history) app.answers = app.answers.map(scrubAnswer);

  const warnings: string[] = [];
  function readGrounding<T>(read: () => T, file: string) {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof JafError) || error.code !== "INVALID_CONFIG")
        throw error;
      warnings.push(`Could not load ${file} for claim grounding.`);
    }
  }
  const profile = readGrounding(
    () => loadYamlConfig(workspace.profile, profileSchema),
    "profile.yaml",
  );
  const standing = readGrounding(
    () => loadYamlConfig(workspace.answers, answersSchema),
    "answers.yaml",
  );
  const companyMode = "company" in selector;
  const grouped = companyMode || selected.length > 1;
  const base =
    out === undefined
      ? join(workspace.root, "exports", companyFolder(first.company_norm))
      : resolve(out);
  const folders = roleFolders(history);
  const packs = [];
  const indexEntries: string[] = [];
  for (const app of selected) {
    const folder = folders.get(app.attempt_id) ?? `attempt-${app.attempt_id}`;
    const directory = out !== undefined && !grouped ? base : join(base, folder);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const cv = await copyVerifiedCv(app, directory);
    const markdown = join(directory, packFile);
    const claims = claimsToReview(
      app.answers,
      app.company_norm,
      profile,
      standing,
    );
    await saveMarkdown(markdown, renderPack(app, history, cv, claims));
    if (cv.warning) warnings.push(`Attempt ${app.attempt_id}. ${cv.warning}`);
    packs.push({
      attempt_id: app.attempt_id,
      job_id: app.job_id,
      directory,
      markdown,
      cv: cv.file
        ? { path: join(directory, cv.file), sha256: cv.sha256 }
        : null,
    });
    indexEntries.push(
      `- [${inline(app.title)} · Attempt ${app.attempt_id}](${encodeURIComponent(folder)}/${packFile}) · ${status(app)} · CV ${show(app.cv_variant)}`,
    );
  }

  const index = companyMode ? join(base, "index.md") : null;
  if (index)
    await saveMarkdown(
      index,
      `# ${inline(first.company)} applications\n\n${indexEntries.join("\n")}\n`,
    );
  return { packs, index, warnings };
}
