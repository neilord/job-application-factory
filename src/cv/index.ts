import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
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
          message: error instanceof Error ? error.message : String(error),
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
