import { describe, expect, it } from "vitest";
import {
  committedComboboxValue,
  dateKit,
  matchOption,
  requiredMarker,
  selectedButtons,
} from "../src/browser/choices.js";
import { parseEdits } from "../src/cli/commands/form.js";

describe("committedComboboxValue", () => {
  it("uses the highest-priority evidence with a nonempty label", () => {
    expect(
      committedComboboxValue([[""], ["  Example   City "], ["city-1"]], false),
    ).toBe("Example City");
    expect(committedComboboxValue([[], ["  "], [""]], false)).toBe("");
  });

  it("keeps multiple committed labels and a single chip as arrays", () => {
    expect(
      committedComboboxValue([["East Office", "West Office"]], true),
    ).toEqual(["East Office", "West Office"]);
    expect(
      committedComboboxValue([["West Office"], ["west-id"]], true),
    ).toEqual(["West Office"]);
  });
});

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

  it("lets ARIA decide whenever a button carries it", () => {
    // aria-pressed="false" everywhere means nothing is selected, whatever
    // the resting classes say.
    expect(
      selectedButtons([
        plain(["btn", "btn-primary"], { "aria-pressed": "false" }),
        plain(["btn"], { "aria-pressed": "false" }),
      ]),
    ).toEqual([false, false]);
    expect(
      selectedButtons(
        [
          plain(["btn", "btn-primary", "on"], { "aria-pressed": "false" }),
          plain(["btn"], { "aria-pressed": "false" }),
        ],
        {
          states: [
            plain(["btn", "btn-primary"], { "aria-pressed": "false" }),
            plain(["btn"], { "aria-pressed": "false" }),
          ],
          clicked: 0,
        },
      ),
    ).toEqual([false, false]);
  });

  it("ignores tokens that negate a marker", () => {
    expect(
      selectedButtons([
        plain(["opt", "selected"]),
        plain(["opt", "not-selected"]),
      ]),
    ).toEqual([true, false]);
    expect(
      selectedButtons([
        plain(["opt", "is-active"]),
        plain(["opt", "is-not-active"]),
        plain(["opt", "non-active"]),
        plain(["opt", "un_selected"]),
      ]),
    ).toEqual([true, false, false, false]);
  });

  it("never reads resting styling as a selection", () => {
    expect(
      selectedButtons([plain(["opt"]), plain(["opt", "x7Gq"]), plain(["opt"])]),
    ).toEqual([false, false, false]);
    expect(
      selectedButtons([plain(["btn", "btn-primary"]), plain(["btn"])]),
    ).toEqual([false, false]);
    expect(
      selectedButtons([plain(["opt"], { "data-on": "" }), plain(["opt"])]),
    ).toEqual([false, false]);
  });

  it("reads styling that a click changed on the clicked button", () => {
    const resting = [plain(["opt", "opt-first"]), plain(["opt"])];
    // Nothing changed after the click: no selection.
    expect(selectedButtons(resting, { states: resting, clicked: 0 })).toEqual([
      false,
      false,
    ]);
    // Only the clicked button gained a token, even though the other one
    // carries a resting class.
    expect(
      selectedButtons(
        [plain(["opt", "opt-first"]), plain(["opt"], { "data-picked": "" })],
        { states: resting, clicked: 1 },
      ),
    ).toEqual([false, true]);
    expect(
      selectedButtons([plain(["opt", "opt-first", "x7Gq"]), plain(["opt"])], {
        states: resting,
        clicked: 0,
      }),
    ).toEqual([true, false]);
    // The previous answer lost its token and the clicked one gained it.
    expect(
      selectedButtons([plain(["opt"]), plain(["opt", "x7Gq"])], {
        states: [plain(["opt", "x7Gq"]), plain(["opt"])],
        clicked: 1,
      }),
    ).toEqual([false, true]);
    // The clicked button now strictly extends the others after they lost
    // their resting tokens.
    expect(
      selectedButtons([plain(["opt", "big"]), plain(["opt"])], {
        states: [plain(["opt", "big"]), plain(["opt", "dim"])],
        clicked: 0,
      }),
    ).toEqual([true, false]);
    // Another button gained a token too, or only another button changed:
    // the click cannot be verified.
    expect(
      selectedButtons([plain(["opt", "x"]), plain(["opt", "y"])], {
        states: [plain(["opt"]), plain(["opt"])],
        clicked: 0,
      }),
    ).toEqual([false, false]);
    expect(
      selectedButtons([plain(["opt"]), plain(["opt", "x7Gq"])], {
        states: [plain(["opt"]), plain(["opt"])],
        clicked: 0,
      }),
    ).toEqual([false, false]);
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

describe("requiredMarker", () => {
  it("reads Ashby's CSS-module required class and trailing asterisks", () => {
    expect(
      requiredMarker(
        [
          "_heading_f7cvd_52",
          "_required_f7cvd_91",
          "ashby-application-form-question-title",
        ],
        "Will you require sponsorship?",
      ),
    ).toBe(true);
    expect(requiredMarker(["is-required"], "Email")).toBe(true);
    expect(requiredMarker([], "Email *")).toBe(true);
    expect(requiredMarker([], "Email*\n")).toBe(true);
    expect(requiredMarker([], "Email (required)")).toBe(true);
  });

  it("ignores negated tokens, longer words, and inner asterisks", () => {
    expect(requiredMarker(["not-required", "notRequired"], "Email")).toBe(
      false,
    );
    expect(requiredMarker(["requiredness"], "Email")).toBe(false);
    expect(requiredMarker([], "Rate us * if you like")).toBe(false);
    expect(requiredMarker(["_heading_f7cvd_52"], "Pronouns")).toBe(false);
  });
});

describe("dateKit", () => {
  const dates = dateKit();

  it("parses only real ISO dates", () => {
    expect(dates.parse("2026-12-15")).toEqual({
      year: 2026,
      month: 12,
      day: 15,
    });
    expect(dates.parse("2026-02-30")).toBeNull();
    expect(dates.parse("12/15/2026")).toBeNull();
    expect(dates.parse("2026-1-5")).toBeNull();
  });

  it("formats and reads display formats", () => {
    const date = { year: 2026, month: 3, day: 4 };
    expect(dates.format(date, "MM/dd/yyyy")).toBe("03/04/2026");
    expect(dates.format(date, "dd.MM.yyyy")).toBe("04.03.2026");
    expect(dates.format(date, "M/d/yyyy")).toBe("3/4/2026");
    expect(dates.read("04.03.2026", "dd.MM.yyyy")).toEqual(date);
    expect(dates.read("13/31/2026", "MM/dd/yyyy")).toBeNull();
    expect(dates.read("2026-03-04", "yyyy-MM-dd")).toEqual(date);
  });

  it("lists every reading of displayed text", () => {
    expect(dates.readings("12/15/2026")).toEqual(["2026-12-15"]);
    expect(dates.readings("03/04/2026")).toEqual(["2026-03-04", "2026-04-03"]);
    expect(dates.readings("2026-03-04")).toEqual(["2026-03-04"]);
    expect(dates.readings("soon")).toEqual([]);
  });

  it("derives a format from a placeholder that spells one", () => {
    expect(dates.placeholderFormat("MM/DD/YYYY")).toBe("MM/dd/yyyy");
    expect(dates.placeholderFormat("dd.mm.yyyy")).toBe("dd.MM.yyyy");
    expect(dates.placeholderFormat("YYYY-MM-DD")).toBe("yyyy-MM-dd");
    expect(dates.placeholderFormat("Pick date...")).toBeNull();
    expect(dates.placeholderFormat("mm/mm/yyyy")).toBeNull();
  });

  it("reads calendar day names", () => {
    expect(dates.dayLabel("Choose Tuesday, December 15th, 2026")).toEqual({
      year: 2026,
      month: 12,
      day: 15,
    });
    expect(dates.dayLabel("Not available Monday, March 2nd, 2026")).toEqual({
      year: 2026,
      month: 3,
      day: 2,
    });
    expect(dates.dayLabel("December 2026")).toBeNull();
  });
});
