import { describe, expect, it } from "vitest";
import { matchOption } from "../src/browser/choices.js";
import { parseEdits } from "../src/cli/commands/form.js";

describe("matchOption", () => {
  const cities = [
    "Springfield, Exampleland",
    "Shelbyville,  Exampleland",
    "Springfield Heights, Fictionland",
    "springfield, exampleland (campus)",
  ];

  it("prefers an exact label after normalizing whitespace", () => {
    expect(matchOption(cities, "  Springfield,   Exampleland ")).toEqual({
      index: 0,
    });
    expect(matchOption(cities, "Shelbyville, Exampleland")).toEqual({
      index: 1,
    });
  });

  it("falls back to case-insensitive equality, then a unique substring", () => {
    expect(matchOption(["Yes", "No"], "yes")).toEqual({ index: 0 });
    expect(matchOption(cities, "fictionland")).toEqual({ index: 2 });
  });

  it("reports ambiguous and missing options", () => {
    expect(matchOption(cities, "Springfield")).toEqual({
      error: "ambiguous",
      candidates: [0, 2, 3],
    });
    expect(matchOption(["Yes", "YES"], "yes")).toEqual({
      error: "ambiguous",
      candidates: [0, 1],
    });
    expect(matchOption(cities, "South Office")).toEqual({
      error: "none",
      candidates: [],
    });
    expect(matchOption(cities, "   ")).toEqual({
      error: "none",
      candidates: [],
    });
  });

  it("is self-contained so it can run inside the page", () => {
    const rebuilt = new Function(`return (${matchOption.toString()})`)();
    expect(rebuilt(["Yes", "No"], "no")).toEqual({ index: 1 });
  });
});

describe("form edits", () => {
  it("accepts value edits and choice edits by selector or label", () => {
    expect(
      parseEdits([
        { selector: "#name", value: "Alex Example" },
        {
          label: " Where are you currently located? ",
          choose: "Springfield, Exampleland",
          search: "Spring",
        },
        { selector: "#work", choose: "Yes" },
        { label: "Which languages do you speak?", choose: ["English"] },
        { label: "I consent", choose: false },
      ]),
    ).toEqual([
      { selector: "#name", value: "Alex Example" },
      {
        label: "Where are you currently located?",
        choose: "Springfield, Exampleland",
        search: "Spring",
      },
      { selector: "#work", choose: "Yes" },
      { label: "Which languages do you speak?", choose: ["English"] },
      { label: "I consent", choose: false },
    ]);
  });

  it.each([
    [{ label: "Name", value: "Alex Example" }],
    [{ selector: "#work", label: "Work", choose: "Yes" }],
    [{ choose: "Yes" }],
    [{ selector: "#work", value: true, choose: "Yes" }],
    [{ label: "Work", choose: "" }],
    [{ label: "Work", choose: "Yes", search: "" }],
    [{ selector: "#name", value: "Alex Example", search: "Alex" }],
    [
      { label: "Work", choose: "Yes" },
      { label: "Work", choose: "No" },
    ],
    [
      { selector: "#work", value: true },
      { selector: "#work", choose: "Yes" },
    ],
  ])("rejects %j", (...edits) => {
    expect(() => parseEdits(edits)).toThrow(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
  });
});
