import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  loadYamlConfig,
  profileSchema,
  type WorkspacePaths,
} from "../config/index.js";
import { JafError } from "../errors.js";
import { renderCV } from "./render.js";
import { cvSchema } from "./schema.js";

export interface CVBuild {
  variant: string;
  path: string;
  sha256: string;
}

export async function buildCVs(
  workspace: WorkspacePaths,
  onlyVariant?: string,
): Promise<CVBuild[]> {
  const profile = loadYamlConfig(workspace.profile, profileSchema);
  const source = resolve(workspace.root, profile.canonical_cv_source);
  const { headline, summary, sections, variants } = loadYamlConfig(
    source,
    cvSchema,
  );
  const variantsByName = new Map(Object.entries(variants));
  const names =
    onlyVariant === undefined
      ? ["default", ...variantsByName.keys()]
      : [onlyVariant];
  const missing = names.find(
    (name) => name !== "default" && !variantsByName.has(name),
  );
  if (missing !== undefined) {
    throw new JafError("NOT_FOUND", "Unknown CV variant.", {
      variant: missing,
      available: ["default", ...variantsByName.keys()],
    });
  }

  await mkdir(workspace.cv, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(workspace.cv, ".build-"));
  const builds: CVBuild[] = [];
  try {
    for (const name of names) {
      const variant = variantsByName.get(name);
      const selected =
        variant === undefined
          ? sections
          : sections
              .map((section) => ({
                ...section,
                entries: section.entries.filter(({ id }) =>
                  variant.include.includes(id),
                ),
              }))
              .filter(({ entries }) => entries.length > 0);
      const pdf = await renderCV(profile, {
        headline: variant?.headline ?? headline,
        summary,
        sections: selected,
      });
      const sha256 = createHash("sha256").update(pdf).digest("hex");
      const filename = `cv-${name}-${sha256}.pdf`;
      const stagedPath = join(temporary, filename);
      const path = join(workspace.cv, filename);
      await writeFile(stagedPath, pdf, { mode: 0o600 });
      await rename(stagedPath, path);
      builds.push({ variant: name, path, sha256 });
    }
    return builds;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
