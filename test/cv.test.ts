import { describe, expect, it } from "vitest";
import { supersededRenders } from "../src/cv/index.js";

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
