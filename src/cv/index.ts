import { createHash } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import {
  type ConfigIssue,
  loadYamlConfig,
  type ProfileConfig,
  profileSchema,
  type WorkspacePaths,
} from "../config/index.js";
import { JafError } from "../errors.js";
import { renderCV } from "./render.js";
import { type CanonicalCV, cvSchema } from "./schema.js";

export interface CVBuild {
  variant: string;
  path: string;
  sha256: string;
}

const maxPdfBytes = 5 * 1024 * 1024;
const pdfMagic = Buffer.from("%PDF-");

export function loadCVSource(
  workspace: WorkspacePaths,
  profile: ProfileConfig,
) {
  const source = resolve(workspace.root, profile.canonical_cv_source);
  return { source, cv: loadYamlConfig(source, cvSchema) };
}

/**
 * Reads only the CV headline, for the screening fit review. Unlike
 * `loadCVSource` it ignores the rest of the file, so an unrelated schema
 * error in cv.yaml (say, mid-edit) leaves the headline, and therefore every
 * fit-review cache key, unchanged. A file that cannot be read or parsed as
 * YAML returns a warning instead of a headline.
 */
export function loadCVHeadline(
  workspace: WorkspacePaths,
  profile: ProfileConfig,
): { headline?: string; warning?: string } {
  const source = resolve(workspace.root, profile.canonical_cv_source);
  const failed = (reason: string) => ({
    warning: `The CV headline could not be read (${reason}). Fit reviews omit it until ${profile.canonical_cv_source} is fixed, so postings whose cached review included it are reviewed again.`,
  });
  let text: string;
  try {
    text = readFileSync(source, "utf8");
  } catch (error) {
    return failed((error as NodeJS.ErrnoException).code ?? "unreadable");
  }
  const document = parseDocument(text, { prettyErrors: false });
  if (document.errors.length > 0) return failed("invalid YAML");
  let value: unknown;
  try {
    value = document.toJS();
  } catch {
    return failed("invalid YAML");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return failed("not a mapping");
  const headline = (value as { headline?: unknown }).headline;
  if (typeof headline !== "string" || !headline.trim()) return {};
  return { headline: headline.trim() };
}

const templateCV = fileURLToPath(
  new URL("../../templates/cv.example.yaml", import.meta.url),
);

/**
 * Lists the shipped example content that a generated variant would render
 * into the candidate's PDFs. A partial edit still counts as the example, since
 * any leftover fictional entry or summary would be rendered. Supplied PDF
 * variants render nothing from cv.yaml, so a workspace whose variants are all
 * supplied files never reports example content.
 */
export function templateCVContent(
  cv: CanonicalCV,
  template = loadYamlConfig(templateCV, cvSchema),
): string[] {
  const generated = cvVariantNames(cv).flatMap((name) => {
    const variant = cv.variants[name];
    return variant && "file" in variant ? [] : [variant];
  });
  if (!generated.length) return [];
  // The generated default renders every entry; a named variant renders only
  // the entries it includes.
  const rendered = generated.includes(undefined)
    ? undefined
    : new Set(
        generated.flatMap((variant) =>
          variant && "include" in variant ? variant.include : [],
        ),
      );
  const titles = new Set(
    template.sections.flatMap(({ entries }) =>
      entries.map(({ title }) => title),
    ),
  );
  return [
    ...(template.summary !== undefined && cv.summary === template.summary
      ? ["summary"]
      : []),
    ...cv.sections.flatMap(({ entries }, section) =>
      entries.flatMap(({ id, title }, entry) =>
        titles.has(title) && (rendered?.has(id) ?? true)
          ? [`sections.${section}.entries.${entry}`]
          : [],
      ),
    ),
  ];
}

export function assertRealCV(
  workspace: WorkspacePaths,
  profile: ProfileConfig,
): void {
  const { source, cv } = loadCVSource(workspace, profile);
  const example = templateCVContent(cv);
  if (example.length)
    throw new JafError(
      "INVALID_CONFIG",
      "Replace the fictional example in cv.yaml with your own CV, then run jaf cv build.",
      example.map((path) => ({
        file: source,
        path,
        message: "This is the shipped example content.",
      })) satisfies ConfigIssue[],
    );
}

export function cvVariantNames({ sections, variants }: CanonicalCV): string[] {
  const names = Object.keys(variants).filter((name) => name !== "default");
  if (sections.length > 0 || Object.hasOwn(variants, "default"))
    names.unshift("default");
  return names;
}

async function hashPdf(path: string, limit: number): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Expected a regular file.");
    if (info.size > limit) throw new Error(`PDF exceeds ${limit} bytes.`);
    const hash = createHash("sha256");
    let bytes = 0;
    let header = Buffer.alloc(0);
    for await (const chunk of file.createReadStream({
      start: 0,
      end: limit,
      autoClose: false,
    })) {
      if (header.length < pdfMagic.length) {
        header = Buffer.concat([
          header,
          chunk.subarray(0, pdfMagic.length - header.length),
        ]);
        if (header.length === pdfMagic.length && !header.equals(pdfMagic))
          throw new Error("Expected a %PDF- header.");
      }
      bytes += chunk.length;
      hash.update(chunk);
    }
    if (header.length < pdfMagic.length)
      throw new Error("Expected a %PDF- header.");
    if (bytes !== info.size) throw new Error("PDF size changed while reading.");
    return hash.digest("hex");
  } finally {
    await file.close();
  }
}

async function prepareVariant(
  workspace: WorkspacePaths,
  profile: ProfileConfig,
  { source, cv }: ReturnType<typeof loadCVSource>,
  name: string,
): Promise<{ build: CVBuild; pdf?: Buffer }> {
  const { headline, summary, sections, variants } = cv;
  const variant = variants[name];
  if (variant && "file" in variant) {
    const path = resolve(workspace.root, variant.file);
    try {
      return {
        build: {
          variant: name,
          path,
          sha256: await hashPdf(path, maxPdfBytes),
        },
      };
    } catch (error) {
      throw new JafError("INVALID_CONFIG", "CV file variant is unusable.", [
        {
          file: source,
          path: `variants.${name}.file`,
          message:
            (error as NodeJS.ErrnoException).code === "ENOENT"
              ? `PDF file is missing: ${variant.file}.`
              : error instanceof Error
                ? error.message
                : String(error),
        },
      ] satisfies ConfigIssue[]);
    }
  }

  const selected = variant
    ? sections
        .map((section) => ({
          ...section,
          entries: section.entries.filter(({ id }) =>
            variant.include.includes(id),
          ),
        }))
        .filter(({ entries }) => entries.length > 0)
    : sections;
  const pdf = await renderCV(profile, {
    headline: variant?.headline ?? headline,
    summary,
    sections: selected,
  });
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  const path = join(workspace.cv, `cv-${name}-${sha256}.pdf`);
  return { build: { variant: name, path, sha256 }, pdf };
}

export async function checkCVVariant(
  workspace: WorkspacePaths,
  profile: ProfileConfig,
  source: ReturnType<typeof loadCVSource>,
  name: string,
): Promise<{ build: CVBuild } | { issue: string; rebuild?: true }> {
  if (!cvVariantNames(source.cv).includes(name))
    return {
      issue:
        "Unknown variant. Define it in the CV source or update preferences.yaml.",
    };

  const { build, pdf } = await prepareVariant(workspace, profile, source, name);
  if (!pdf) return { build };

  let currentHash: string | undefined;
  try {
    currentHash = await hashPdf(build.path, pdf.length);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && code !== "ENOENT") throw error;
    // An invalid file at the current path can be replaced by a build.
    if (code !== "ENOENT") {
      if ((await lstat(build.path)).isDirectory())
        return {
          issue:
            "A directory occupies the generated PDF path. Move it before building.",
        };
      return { issue: "Generated PDF is stale or invalid.", rebuild: true };
    }
  }
  if (currentHash === build.sha256) return { build };

  const files = await readdir(workspace.cv).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const prefix = `cv-${name}-`;
  const stale =
    currentHash !== undefined ||
    files.some(
      (file) =>
        file.startsWith(prefix) &&
        /^[a-f0-9]{64}\.pdf$/.test(file.slice(prefix.length)),
    );
  return {
    issue: stale
      ? "Generated PDF is stale."
      : "Generated PDF has not been built.",
    rebuild: true,
  };
}

export async function listCVs(
  workspace: WorkspacePaths,
  profile = loadYamlConfig(workspace.profile, profileSchema),
  source = loadCVSource(workspace, profile),
): Promise<CVBuild[]> {
  const builds: CVBuild[] = [];
  for (const name of cvVariantNames(source.cv)) {
    try {
      const { build, pdf } = await prepareVariant(
        workspace,
        profile,
        source,
        name,
      );
      if (
        !pdf ||
        (await hashPdf(build.path, pdf.length).catch(() => null)) ===
          build.sha256
      )
        builds.push(build);
    } catch (error) {
      if (!(error instanceof JafError && error.code === "INVALID_CONFIG"))
        throw error;
    }
  }
  return builds;
}

export async function buildCVs(
  workspace: WorkspacePaths,
  onlyVariant?: string,
): Promise<CVBuild[]> {
  const profile = loadYamlConfig(workspace.profile, profileSchema);
  const source = loadCVSource(workspace, profile);
  const available = cvVariantNames(source.cv);
  const names = onlyVariant === undefined ? available : [onlyVariant];
  if (onlyVariant !== undefined && !available.includes(onlyVariant)) {
    throw new JafError("NOT_FOUND", "Unknown CV variant.", {
      variant: onlyVariant,
      available,
    });
  }

  const builds: CVBuild[] = [];
  let temporary: string | undefined;
  try {
    for (const name of names) {
      const { build, pdf } = await prepareVariant(
        workspace,
        profile,
        source,
        name,
      );
      if (pdf) {
        if (!temporary) {
          await mkdir(workspace.cv, { recursive: true, mode: 0o700 });
          temporary = await mkdtemp(join(workspace.cv, ".build-"));
        }
        const stagedPath = join(temporary, name);
        await writeFile(stagedPath, pdf, { mode: 0o600 });
        await rename(stagedPath, build.path);
      }
      builds.push(build);
    }
    return builds;
  } finally {
    if (temporary) await rm(temporary, { recursive: true, force: true });
  }
}

export interface CVReferences {
  sha256: ReadonlySet<string>;
  paths: ReadonlySet<string>;
}

const renderFile = /^cv-([a-z0-9]+(?:-[a-z0-9]+)*)-([a-f0-9]{64})\.pdf$/;

/**
 * Picks generated renders that no current input produces: older renders of
 * rebuilt variants and renders of variants the CV source no longer generates.
 * Renders referenced by an attempt stay as evidence of what was submitted.
 */
export function supersededRenders(
  files: string[],
  {
    rebuilt,
    generated,
    current,
    references,
  }: {
    rebuilt: readonly string[];
    generated: readonly string[];
    current: ReadonlySet<string>;
    references: CVReferences;
  },
): string[] {
  return files.filter((file) => {
    const match = renderFile.exec(file);
    if (!match || current.has(file)) return false;
    const [, variant = "", sha256 = ""] = match;
    if (references.sha256.has(sha256) || references.paths.has(file))
      return false;
    return rebuilt.includes(variant) || !generated.includes(variant);
  });
}

/** Removes generated renders that `jaf cv list` can never return. */
export async function pruneCVs(
  workspace: WorkspacePaths,
  builds: CVBuild[],
  references: CVReferences,
  onlyVariant?: string,
): Promise<string[]> {
  const profile = loadYamlConfig(workspace.profile, profileSchema);
  const { cv } = loadCVSource(workspace, profile);
  const generated = cvVariantNames(cv).filter((name) => {
    const variant = cv.variants[name];
    return !(variant && "file" in variant);
  });
  const root = resolve(workspace.cv);
  const local = (path: string) =>
    dirname(resolve(path)) === root
      ? [resolve(path).slice(root.length + 1)]
      : [];
  const supplied = Object.values(cv.variants).flatMap((variant) =>
    "file" in variant ? [resolve(workspace.root, variant.file)] : [],
  );
  const files = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const stale = supersededRenders(files, {
    rebuilt: onlyVariant === undefined ? generated : [onlyVariant],
    generated,
    current: new Set(
      [...builds.map(({ path }) => path), ...supplied].flatMap(local),
    ),
    references: {
      sha256: references.sha256,
      paths: new Set([...references.paths].flatMap(local)),
    },
  });
  const removed: string[] = [];
  for (const file of stale) {
    const path = join(root, file);
    if (!(await lstat(path).catch(() => null))?.isFile()) continue;
    // A viewer may hold an old render open; it can go on the next build.
    if (
      await rm(path).then(
        () => true,
        () => false,
      )
    )
      removed.push(path);
  }
  return removed;
}
