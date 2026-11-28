import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadYamlConfig } from "../src/config/index.js";
import { supersededRenders, templateCVContent } from "../src/cv/index.js";
import { cvSchema } from "../src/cv/schema.js";

const hash = (digit: string) => digit.repeat(64);
const render = (variant: string, digit: string) =>
  `cv-${variant}-${hash(digit)}.pdf`;

describe("superseded CV renders", () => {
  const files = [
    render("default", "a"),
    render("default", "b"),
    render("backend-eu", "c"),
    render("backend-eu", "d"),
    render("engineering", "e"),
    render("engineering", "f"),
    "cv-default-short.pdf",
    "supplied.pdf",
    ".attachments",
    ".build-x",
  ];
  const options = {
    generated: ["default", "backend-eu"],
    current: new Set([render("default", "b"), render("backend-eu", "d")]),
    references: {
      sha256: new Set([hash("e")]),
      paths: new Set([render("backend-eu", "c")]),
    },
  };

  it("removes older renders of rebuilt variants and renders of removed variants", () => {
    expect(
      supersededRenders(files, { ...options, rebuilt: ["default"] }),
    ).toEqual([render("default", "a"), render("engineering", "f")]);
  });

  it("keeps current renders, referenced renders, and files jaf did not render", () => {
    expect(
      supersededRenders(files, {
        ...options,
        rebuilt: ["default", "backend-eu"],
      }),
    ).toEqual([render("default", "a"), render("engineering", "f")]);
    expect(
      supersededRenders(files, {
        ...options,
        rebuilt: ["backend-eu"],
        references: { sha256: new Set(), paths: new Set() },
      }),
    ).toEqual([
      render("backend-eu", "c"),
      render("engineering", "e"),
      render("engineering", "f"),
    ]);
  });
});

describe("shipped example CV content", () => {
  const template = loadYamlConfig(
    fileURLToPath(new URL("../templates/cv.example.yaml", import.meta.url)),
    cvSchema,
  );
  const withVariants = (variants: Record<string, unknown>) =>
    cvSchema.parse({ ...template, variants });

  it("ignores the example when every variant is a supplied PDF", () => {
    expect(
      templateCVContent(
        withVariants({ default: { file: "resumes/mine.pdf" } }),
        template,
      ),
    ).toEqual([]);
    expect(
      templateCVContent(
        withVariants({
          default: { file: "resumes/mine.pdf" },
          german: { file: "resumes/mine-de.pdf" },
        }),
        template,
      ),
    ).toEqual([]);
  });

  it("flags the example that a generated variant would render", () => {
    // Sections without a supplied default generate the full default CV.
    expect(templateCVContent(withVariants({}), template)).toEqual([
      "summary",
      "sections.0.entries.0",
      "sections.0.entries.1",
    ]);
    expect(
      templateCVContent(
        withVariants({
          default: { file: "resumes/mine.pdf" },
          engineering: { include: ["trail-guide"] },
        }),
        template,
      ),
    ).toEqual(["summary", "sections.0.entries.1"]);
  });
});
