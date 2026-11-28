import { describe, expect, it } from "vitest";
import { matchOption, selectedButtons } from "../src/browser/choices.js";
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

describe("selectedButtons", () => {
  const plain = (classes: string[], attributes = {}) => ({
    classes,
    attributes,
  });

  it("reads ARIA and data state markers", () => {
    expect(
      selectedButtons([
        plain([], { "aria-pressed": "false" }),
        plain([], { "aria-pressed": "true" }),
      ]),
    ).toEqual([false, true]);
    expect(
      selectedButtons([
        plain([], { "aria-checked": "true" }),
        plain([], { "aria-selected": "false" }),
      ]),
    ).toEqual([true, false]);
    expect(
      selectedButtons([
        plain([], { "data-state": "off" }),
        plain([], { "data-state": "on" }),
      ]),
    ).toEqual([false, true]);
  });

  it("reads selected class tokens, including CSS-module names", () => {
    expect(
      selectedButtons([
        plain(["_option_k3x9_35", "_active_k3x9_51"]),
        plain(["_option_k3x9_35"]),
      ]),
    ).toEqual([true, false]);
    expect(
      selectedButtons([plain(["btn", "is-selected"]), plain(["btn"])]),
    ).toEqual([true, false]);
  });

  it("ignores markers that every button carries", () => {
    expect(
      selectedButtons([
        plain(["btn", "active:bg-blue-700"]),
        plain(["btn", "active:bg-blue-700"]),
      ]),
    ).toEqual([false, false]);
    expect(
      selectedButtons([
        plain(["btn", "active:bg-blue-700", "_active_x1"]),
        plain(["btn", "active:bg-blue-700"]),
      ]),
    ).toEqual([true, false]);
    expect(
      selectedButtons([
        plain(["aria-selected:bg-x"]),
        plain(["aria-selected:bg-x"]),
      ]),
    ).toEqual([false, false]);
    expect(
      selectedButtons([
        plain([], { "data-state": "active" }),
        plain([], { "data-state": "active" }),
      ]),
    ).toEqual([false, false]);
  });

  it("ignores negated, focus, and hover tokens", () => {
    expect(
      selectedButtons([
        plain(["inactive", "unselected", "unchecked"]),
        plain(["inactive", "unselected", "unchecked"]),
      ]),
    ).toEqual([false, false]);
    expect(
      selectedButtons([plain(["btn", "focus-visible"]), plain(["btn"])]),
    ).toEqual([false, false]);
    expect(
      selectedButtons([
        plain(["btn"], { "data-focus-visible-added": "" }),
        plain(["btn"]),
      ]),
    ).toEqual([false, false]);
    expect(
      selectedButtons([
        plain(["btn"], { "data-active": "hover" }),
        plain(["btn"]),
      ]),
    ).toEqual([false, false]);
  });

  it("falls back to the one button whose classes extend the others", () => {
    expect(
      selectedButtons([plain(["opt"]), plain(["opt", "x7Gq"]), plain(["opt"])]),
    ).toEqual([false, true, false]);
    expect(
      selectedButtons([plain(["opt"], { "data-on": "" }), plain(["opt"])]),
    ).toEqual([true, false]);
    // Identical buttons, or differences in both directions, show nothing.
    expect(selectedButtons([plain(["opt"]), plain(["opt"])])).toEqual([
      false,
      false,
    ]);
    expect(selectedButtons([plain(["a"]), plain(["b"])])).toEqual([
      false,
      false,
    ]);
    expect(
      selectedButtons([
        plain(["opt", "x"]),
        plain(["opt", "y"]),
        plain(["opt"]),
      ]),
    ).toEqual([false, false, false]);
  });

  it("is self-contained so it can run inside the page", () => {
    const rebuilt = new Function(`return (${selectedButtons.toString()})`)();
    expect(
      rebuilt([
        { classes: [], attributes: {} },
        { classes: [], attributes: { "aria-pressed": "true" } },
      ]),
    ).toEqual([false, true]);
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
