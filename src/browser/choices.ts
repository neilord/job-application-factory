// Choice controls: ARIA comboboxes, native selects, radio groups, checkbox
// groups, and groups of plain buttons (Yes/No questions drawn as <button>s)
// addressed by their question label and visible option labels.
//
// Both exported functions run inside a page's isolated world. They are
// serialized with Function.prototype.toString, so keep every runtime
// dependency inside the function body or pass it as an argument.

export type ChoiceValue = string | string[] | boolean;
export type ChoiceKind =
  | "combobox"
  | "select"
  | "radio"
  | "checkbox"
  | "buttons"
  | "date";

export interface ChoiceEdit {
  selector?: string;
  label?: string;
  choose: ChoiceValue;
  search?: string;
}

export type OptionMatch =
  | { index: number }
  | { error: "none" | "ambiguous"; candidates: number[] };

/**
 * Picks the label that matches `wanted`: whitespace-normalized exact match,
 * then case-insensitive equality, then a unique case-insensitive substring.
 */
export function matchOption(labels: string[], wanted: string): OptionMatch {
  const clean = (text: string) => text.replace(/\s+/g, " ").trim();
  const target = clean(wanted);
  const normalized = labels.map(clean);
  const lower = target.toLowerCase();
  const tiers = [
    (label: string) => label === target,
    (label: string) => label.toLowerCase() === lower,
    (label: string) => lower !== "" && label.toLowerCase().includes(lower),
  ];
  for (const test of tiers) {
    const candidates = normalized.flatMap((label, index) =>
      test(label) ? [index] : [],
    );
    if (candidates.length === 1 && candidates[0] !== undefined)
      return { index: candidates[0] };
    if (candidates.length > 1) return { error: "ambiguous", candidates };
  }
  return { error: "none", candidates: [] };
}

/** Read the first available source of selection evidence, in display order. */
export function committedComboboxValue(
  sources: readonly (readonly string[])[],
  multiple: boolean,
): string | string[] {
  for (const source of sources) {
    const labels = source
      .map((text) => text.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (labels.length)
      return multiple || labels.length > 1 ? labels : (labels[0] ?? "");
  }
  return "";
}

/** What the page shows about one button of a button group. */
export interface ButtonState {
  classes: string[];
  // State attributes: aria-pressed, aria-checked, aria-selected, data-*.
  attributes: Record<string, string>;
}

/** The group's state just before a choice edit clicked one of its buttons. */
export interface ButtonClick {
  states: ButtonState[];
  clicked: number;
}

/**
 * Which buttons of a group show a selected state.
 * ARIA decides when any button carries aria-pressed, aria-checked, or
 * aria-selected: only "true" counts, so "false" everywhere means none.
 * Otherwise an explicit marker wins: a data-state, data-selected, or
 * data-active value meaning on, or a class token such as `active`,
 * `selected`, or `_active_x1` that not every button carries. Negated tokens
 * (`inactive`, `not-selected`, `is-not-active`) never count.
 * Without a marker, styling counts only as a change caused by a click, never
 * as a resting state: given the state before the click, the clicked button
 * counts as selected when it alone gained classes or data attributes, or
 * when the group changed and its classes now strictly extend those of every
 * other button. Focus and hover tokens never count, because the click leaves
 * focus on the clicked button.
 */
export function selectedButtons(
  states: ButtonState[],
  before?: ButtonClick,
): boolean[] {
  const ignored = /focus|hover/i;
  const keyword = "(selected|active|checked|pressed|chosen)";
  const marker = new RegExp(`(^|[^a-z])${keyword}([^a-z]|$)`, "i");
  const negated = new RegExp(
    `(^|[^a-z])(not|non|no|un|in|de)[-_]?${keyword}`,
    "i",
  );
  const on = /^(true|on|checked|active|selected|pressed)$/i;
  const aria = /^aria-(pressed|checked|selected)$/;
  if (
    states.some(({ attributes }) =>
      Object.keys(attributes).some((name) => aria.test(name)),
    )
  )
    return states.map(({ attributes }) =>
      Object.entries(attributes).some(
        ([name, value]) => aria.test(name) && value === "true",
      ),
    );
  // A class or data value on every button, such as Tailwind's shared
  // `active:bg-blue-700`, cannot tell the selected button apart.
  const everywhere = (has: (state: ButtonState) => boolean) =>
    states.length > 1 && states.every(has);
  const explicit = states.map(({ classes, attributes }) => {
    for (const [name, value] of Object.entries(attributes)) {
      if (ignored.test(name) || ignored.test(value)) continue;
      if (
        /^data-(state|selected|active|checked|pressed)$/.test(name) &&
        on.test(value) &&
        !everywhere((state) => state.attributes[name] === value)
      )
        return true;
    }
    return classes.some(
      (token) =>
        !ignored.test(token) &&
        marker.test(token) &&
        !negated.test(token) &&
        !everywhere((state) => state.classes.includes(token)),
    );
  });
  if (explicit.some(Boolean)) return explicit;
  const none = states.map(() => false);
  if (!before || before.states.length !== states.length) return none;
  const tokensOf = ({ classes, attributes }: ButtonState) =>
    new Set([
      ...classes.filter((token) => !ignored.test(token)),
      ...Object.entries(attributes)
        .filter(
          ([name, value]) =>
            name.startsWith("data-") &&
            !ignored.test(name) &&
            !ignored.test(value),
        )
        .map(([name, value]) => `${name}=${value}`),
    ]);
  const now = states.map(tokensOf);
  const then = before.states.map(tokensOf);
  const same = (a: Set<string>, b: Set<string>) =>
    a.size === b.size && [...a].every((token) => b.has(token));
  if (now.every((own, index) => same(own, then[index] as Set<string>)))
    return none;
  const gained = now.map((own, index) =>
    [...own].some((token) => !then[index]?.has(token)),
  );
  const { clicked } = before;
  const mine = now[clicked];
  const others = now.filter((_, index) => index !== clicked);
  const first = others[0];
  const superset =
    mine !== undefined &&
    first !== undefined &&
    others.every((other) => same(other, first)) &&
    mine.size > first.size &&
    [...first].every((token) => mine.has(token));
  const alone =
    gained[clicked] === true &&
    gained.every((has, index) => !has || index === clicked);
  return states.map((_, index) => index === clicked && (alone || superset));
}

/**
 * True when a question label marks its field as required without ARIA: a
 * class token such as Ashby's `_required_f7cvd_91` or `is-required` (not
 * `not-required`), or label text ending in `*` or `(required)`.
 */
export function requiredMarker(classes: string[], text: string): boolean {
  const token = /(^|[^a-z])required([^a-z]|$)/i;
  const negated = /(^|[^a-z])(not|non|no|un)[-_]?required/i;
  return (
    classes.some((name) => token.test(name) && !negated.test(name)) ||
    /(\*|\(required\))\s*$/i.test(text.replace(/\s+/g, " ").trim())
  );
}

export interface DateParts {
  year: number;
  month: number;
  day: number;
}

/**
 * Date helpers for date pickers. Choice edits take ISO dates (YYYY-MM-DD).
 * A text date picker gets the date typed in a display format: the one its
 * placeholder spells (`MM/DD/YYYY`, `dd.mm.yyyy`), otherwise each of
 * `formats` in turn until the picker shows that date.
 */
export function dateKit() {
  const formats = ["MM/dd/yyyy", "dd/MM/yyyy", "yyyy-MM-dd"];
  const months = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
  ];
  const pad = (value: number, size: number) =>
    String(value).padStart(size, "0");
  function real({ year, month, day }: DateParts): DateParts | null {
    const date = new Date(Date.UTC(year, month - 1, day));
    return year >= 1000 &&
      year <= 9999 &&
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
      ? { year, month, day }
      : null;
  }
  const iso = (parts: DateParts) =>
    `${pad(parts.year, 4)}-${pad(parts.month, 2)}-${pad(parts.day, 2)}`;
  // Tokens: yyyy, MM, M, dd, d. Anything else is a literal separator.
  const tokens = /yyyy|MM|M|dd|d/g;
  function format(parts: DateParts, pattern: string): string {
    return pattern.replace(tokens, (token) =>
      token === "yyyy"
        ? pad(parts.year, 4)
        : token === "MM"
          ? pad(parts.month, 2)
          : token === "M"
            ? String(parts.month)
            : token === "dd"
              ? pad(parts.day, 2)
              : String(parts.day),
    );
  }
  function read(text: string, pattern: string): DateParts | null {
    const order: string[] = [];
    const source = pattern
      .split(tokens)
      .map((literal) => literal.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&"));
    const found = pattern.match(tokens) ?? [];
    let expression = "";
    source.forEach((literal, index) => {
      expression += literal;
      const token = found[index];
      if (!token) return;
      order.push(token[0] as string);
      expression += token === "yyyy" ? "(\\d{4})" : "(\\d{1,2})";
    });
    const result = new RegExp(`^${expression}$`).exec(text.trim());
    if (!result) return null;
    const parts = { year: 0, month: 0, day: 0 };
    order.forEach((kind, index) => {
      const value = Number(result[index + 1]);
      if (kind === "y") parts.year = value;
      if (kind === "M") parts.month = value;
      if (kind === "d") parts.day = value;
    });
    return real(parts);
  }
  return {
    formats,
    /** Parses a strict ISO date (YYYY-MM-DD) that exists on the calendar. */
    parse(value: string): DateParts | null {
      const result = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
      return result
        ? real({
            year: Number(result[1]),
            month: Number(result[2]),
            day: Number(result[3]),
          })
        : null;
    },
    iso,
    format,
    read,
    /** The display format a placeholder such as `MM/DD/YYYY` spells, if any. */
    placeholderFormat(placeholder: string): string | null {
      const text = placeholder.trim();
      if (!/^[dmy]+([./ -][dmy]+){2}$/i.test(text)) return null;
      const pattern = text
        .replace(/y+/gi, "yyyy")
        .replace(/m+/gi, (run) => (run.length === 1 ? "M" : "MM"))
        .replace(/(?<!y)d+/gi, (run) => (run.length === 1 ? "d" : "dd"));
      const kinds = (pattern.match(tokens) ?? []).map((token) => token[0]);
      return new Set(kinds).size === 3 ? pattern : null;
    },
    /**
     * Reads a calendar day's accessible name, such as react-datepicker's
     * "Choose Tuesday, December 15th, 2026", in English.
     */
    dayLabel(label: string): DateParts | null {
      const text = label.toLowerCase();
      const month = months.findIndex((name) =>
        new RegExp(`\\b${name}\\b`).test(text),
      );
      const year = /\b(\d{4})\b/.exec(text);
      const day = /\b(\d{1,2})(st|nd|rd|th)?\b(?!\d)/.exec(
        text.replace(/\b\d{4}\b/, ""),
      );
      if (month === -1 || !year || !day) return null;
      return real({
        year: Number(year[1]),
        month: month + 1,
        day: Number(day[1]),
      });
    },
    /**
     * Every date the text can mean under the given display formats, as ISO
     * strings without duplicates. One entry means the text is unambiguous.
     */
    readings(text: string, patterns: string[] = formats): string[] {
      return [
        ...new Set(
          patterns.flatMap((pattern) => {
            const parts = read(text, pattern);
            return parts ? [iso(parts)] : [];
          }),
        ),
      ];
    },
  };
}

export interface Point {
  x: number;
  y: number;
}

export type ChoiceStep =
  | { phase: "start"; scroll?: false }
  | { phase: "closed" }
  | { phase: "options" }
  | { phase: "search" }
  | { phase: "cancel" }
  | { phase: "commit"; option: string }
  | { phase: "date"; action: "type" | "read" | "commit"; format: number }
  | { phase: "verify" };

export function choiceKit(
  match: typeof matchOption,
  selection: typeof selectedButtons,
  satisfiedCheckbox: (field: Element) => boolean,
  requiredMark: typeof requiredMarker,
  dates: typeof dateKit,
  comboboxValue: typeof committedComboboxValue,
) {
  const calendar = dates();
  interface ChoiceOption {
    element: HTMLElement;
    // Where a pointer click lands. A styled label stands in for a hidden input.
    target: HTMLElement | undefined;
    label: string;
    checked: boolean;
    disabled: boolean;
  }
  interface Choice {
    kind: ChoiceKind;
    element: HTMLElement;
    input: HTMLInputElement | HTMLTextAreaElement | undefined;
    container: HTMLElement | undefined;
    label: string;
    options: ChoiceOption[];
  }

  const clean = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/g, " ").trim();
  const visible = (element: Element) =>
    element.checkVisibility({
      visibilityProperty: true,
      opacityProperty: true,
    });
  const enabled = (element: Element) =>
    !element.matches(":disabled") &&
    !element.closest("[inert], [aria-disabled=true]");

  function unique(selector: string): Element | undefined {
    let matches: NodeListOf<Element>;
    try {
      matches = document.querySelectorAll(selector);
    } catch {
      return undefined;
    }
    return matches.length === 1 ? matches[0] : undefined;
  }

  function idSelector(element: Element | undefined): string | null {
    if (!element?.id) return null;
    const selector = `#${CSS.escape(element.id)}`;
    return unique(selector) === element ? selector : null;
  }

  function referenced(element: Element, attribute: string): string {
    return (element.getAttribute(attribute) ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => clean(document.getElementById(id)?.textContent))
      .filter(Boolean)
      .join(" ");
  }

  function labelsOf(element: Element): HTMLLabelElement[] {
    const native =
      "labels" in element
        ? Array.from((element as HTMLInputElement).labels ?? [])
        : [];
    if (native.length || !element.id) return native;
    return Array.from(
      document.querySelectorAll<HTMLLabelElement>(
        `label[for="${CSS.escape(element.id)}"]`,
      ),
    );
  }

  function optionLabel(element: Element): string {
    return (
      clean(element.getAttribute("aria-label")) ||
      referenced(element, "aria-labelledby") ||
      (element instanceof HTMLInputElement
        ? labelsOf(element)
            .map((label) => clean(label.textContent))
            .join(" ") || clean(element.value)
        : clean(element.textContent))
    );
  }

  const headings =
    "label, legend, h1, h2, h3, h4, h5, h6, [role=heading], [class*=label i], [class*=question i], [class*=title i]";

  const inputs =
    "input:not([type=hidden]), select, textarea, [role=combobox], button[aria-haspopup=listbox], [role=radio], [role=checkbox], [role=textbox]";

  // Finds the question text near a control when nothing references it. It
  // searches the control's own field container and stops at an ancestor that
  // holds other inputs, so it never borrows another question's label.
  function nearbyLabel(
    start: Element,
    members: Element[],
    inclusive = false,
    boundary = inputs,
  ): string {
    return clean(
      nearbyHeading(start, members, inclusive, boundary)?.textContent,
    );
  }

  function nearbyHeading(
    start: Element,
    members: Element[],
    inclusive = false,
    boundary = inputs,
  ): Element | undefined {
    const within = (node: Element) =>
      members.some((member) => member === node || member.contains(node));
    const owns = (candidate: Element) =>
      members.some(
        (member) =>
          candidate.contains(member) ||
          member.contains(candidate) ||
          labelsOf(member).some((label) => label.contains(candidate)),
      );
    let current = inclusive ? start : start.parentElement;
    for (let depth = 0; current && depth < 5; depth++) {
      if (!Array.from(current.querySelectorAll(boundary)).every(within)) break;
      for (const candidate of current.querySelectorAll(headings)) {
        if (owns(candidate)) continue;
        if (
          members.some(
            (member) =>
              candidate.compareDocumentPosition(member) &
              Node.DOCUMENT_POSITION_PRECEDING,
          )
        )
          continue;
        if (clean(candidate.textContent)) return candidate;
      }
      current = current.parentElement;
    }
    return undefined;
  }

  function fieldLabel(element: Element, wrapper?: Element): string {
    for (const source of [element, wrapper]) {
      if (!source) continue;
      const text =
        referenced(source, "aria-labelledby") ||
        clean(source.getAttribute("aria-label")) ||
        labelsOf(source)
          .map((label) => clean(label.textContent))
          .join(" ");
      if (text) return text;
    }
    const outer = wrapper?.contains(element) ? wrapper : element;
    return (
      nearbyLabel(outer, wrapper ? [element, wrapper] : [element]) ||
      clean(element.getAttribute("placeholder"))
    );
  }

  function groupLabel(
    container: Element | undefined,
    members: Element[],
    boundary = inputs,
  ) {
    if (container) {
      const text =
        referenced(container, "aria-labelledby") ||
        clean(container.getAttribute("aria-label"));
      if (text) return text;
      const legend =
        container instanceof HTMLFieldSetElement
          ? container.querySelector(":scope > legend")
          : null;
      if (legend && clean(legend.textContent)) return clean(legend.textContent);
    }
    const first = members[0];
    if (!first) return "";
    if (members.length === 1 && !container) return optionLabel(first);
    return container
      ? nearbyLabel(container, members, true, boundary)
      : nearbyLabel(first, members, false, boundary);
  }

  function checkedState(element: Element): boolean {
    return element instanceof HTMLInputElement
      ? element.checked
      : element.getAttribute("aria-checked") === "true";
  }

  function toggleOption(element: HTMLElement): ChoiceOption {
    const labels =
      element instanceof HTMLInputElement
        ? labelsOf(element).filter(visible)
        : [];
    return {
      element,
      target: visible(element) ? element : labels[0],
      label: optionLabel(element),
      checked: checkedState(element),
      disabled: !enabled(element),
    };
  }

  function comboboxes(): Choice[] {
    const found = new Map<HTMLElement, Choice>();
    const candidates = document.querySelectorAll<HTMLElement>(
      "[role=combobox], input[aria-autocomplete]:not([aria-autocomplete=none]), button[aria-haspopup=listbox]",
    );
    for (const candidate of candidates) {
      if (candidate instanceof HTMLSelectElement) continue;
      // ARIA 1.1 wraps the text box in the combobox element.
      const input =
        candidate instanceof HTMLInputElement ||
        candidate instanceof HTMLTextAreaElement
          ? candidate
          : (candidate.querySelector<HTMLInputElement>(
              "input:not([type=hidden])",
            ) ?? undefined);
      const element = input ?? candidate;
      // React-select makes its focused text box transparent while it shows
      // the chosen value; the visible wrapper still shows the control.
      const shown =
        visible(element) ||
        (element.checkVisibility({ visibilityProperty: true }) &&
          element.parentElement !== null &&
          visible(element.parentElement));
      if (found.has(element) || !shown) continue;
      if (input?.type === "hidden") continue;
      found.set(element, {
        kind: "combobox",
        element,
        input,
        container: input && candidate !== input ? candidate : undefined,
        label: fieldLabel(
          element,
          candidate === element ? undefined : candidate,
        ),
        options: [],
      });
    }
    return [...found.values()];
  }

  function selects(): Choice[] {
    return Array.from(document.querySelectorAll("select"))
      .filter(visible)
      .map((select) => ({
        kind: "select" as const,
        element: select,
        input: undefined,
        container: undefined,
        label: fieldLabel(select),
        options: Array.from(select.options, (option, index) => {
          const label = clean(option.label);
          const disabled = option.matches(":disabled");
          return {
            element: option,
            target: undefined,
            label,
            checked:
              option.selected &&
              option.value !== "" &&
              !disabled &&
              (index !== 0 || !placeholderLike(label)),
            disabled,
          };
        }),
      }));
  }

  function groups(
    kind: "radio" | "checkbox",
    skip: Set<Element> = new Set(),
  ): Choice[] {
    const role = `[role=${kind}]`;
    const members = Array.from(
      document.querySelectorAll<HTMLElement>(
        `input[type=${kind}], ${role}:not(input)`,
      ),
    ).filter(
      (element) =>
        !skip.has(element) &&
        !element.closest("[role=listbox], [role=menu]") &&
        (visible(element) ||
          (element instanceof HTMLInputElement &&
            labelsOf(element).some(visible))),
    );
    const keyed = new Map<
      unknown,
      { container?: HTMLElement; items: HTMLElement[] }
    >();
    const named = new Map<HTMLFormElement | null, Map<string, HTMLElement>>();
    for (const element of members) {
      const container =
        element.closest<HTMLElement>(
          kind === "radio"
            ? "[role=radiogroup], fieldset, [role=group]"
            : "fieldset, [role=group]",
        ) ?? undefined;
      const name =
        element instanceof HTMLInputElement && element.name
          ? `${kind}:${element.name}`
          : undefined;
      let key = container ?? element;
      if (!container && name && element instanceof HTMLInputElement) {
        const names = named.get(element.form) ?? new Map<string, HTMLElement>();
        const first = names.get(name) ?? element;
        names.set(name, first);
        named.set(element.form, names);
        key = first;
      }
      if (
        !container &&
        !name &&
        kind === "radio" &&
        !(element instanceof HTMLInputElement)
      )
        key = element.parentElement ?? element;
      const group = keyed.get(key) ?? { items: [] };
      if (container) group.container = container;
      group.items.push(element);
      keyed.set(key, group);
    }
    return [...keyed.values()].map(({ container, items }) => ({
      kind,
      element: container ?? (items[0] as HTMLElement),
      input: undefined,
      container,
      label: groupLabel(container, items),
      options: items.map(toggleOption),
    }));
  }

  function buttonState(element: Element): ButtonState {
    const attributes: Record<string, string> = {};
    for (const { name, value } of Array.from(element.attributes))
      if (/^(aria-(pressed|checked|selected)|data-.*)$/.test(name))
        attributes[name] = value;
    return { classes: Array.from(element.classList), attributes };
  }

  const buttons = "button:not([type=submit]):not([type=reset]), [role=button]";
  // Each button group's state just before this session clicked it. Styling
  // alone counts as a selection only when it changed after that click.
  const clicks = new WeakMap<HTMLElement, ButtonClick>();
  // Wizard and dialog controls look like short button groups but move the
  // page instead of answering a question.
  const navigation =
    /^(back|next|continue|previous|prev|submit|apply|cancel|save|close|done|finish)$/i;
  // The words rehearsal mode refuses to click (page.ts). A button that says
  // submit or send is never an answer, whatever else its label says.
  const sending = /\b(?:submit|send)\b/iu;

  // A hidden checkbox or radio inside a button group's container that stores
  // the group's answer for the page, such as Ashby's
  // `<input type=checkbox name="<field id>" tabindex=-1>` beside its Yes/No
  // buttons. It belongs to the group: it is not a question of its own and
  // does not mark the edge of the group's field.
  function companionOf(container: HTMLElement): HTMLInputElement | undefined {
    const hidden = Array.from(
      container.querySelectorAll<HTMLInputElement>(
        ":scope > input:is([type=checkbox], [type=radio])",
      ),
    ).filter((input) => !visible(input) && !labelsOf(input).some(visible));
    return hidden.length === 1 ? hidden[0] : undefined;
  }

  // The visible question label that names a companion input by its name or
  // id, as Ashby's `<label for="<field id>">` does although no element has
  // that id.
  function companionLabel(input: HTMLInputElement | undefined) {
    if (!input) return undefined;
    for (const key of [input.id, input.name]) {
      if (!key) continue;
      const found = Array.from(
        document.querySelectorAll<HTMLLabelElement>(
          `label[for="${CSS.escape(key)}"]`,
        ),
      ).filter((label) => visible(label) && clean(label.textContent));
      if (found.length === 1) return found[0];
    }
    return undefined;
  }

  // Questions drawn as sibling buttons with short labels, such as Ashby's
  // Yes/No questions. Buttons with another role or a popup belong to other
  // kinds, and links or navigation buttons are not answers. An untyped
  // <button> (whose default type is submit) is listed; act() sets
  // type="button" on it before clicking so it can never submit a form.
  const answerGroups = new WeakSet<Element>();

  function buttonGroups(): Choice[] {
    const members = Array.from(
      document.querySelectorAll<HTMLElement>(buttons),
    ).filter(
      (element) =>
        (element.getAttribute("role") ?? "button") === "button" &&
        !element.hasAttribute("aria-haspopup") &&
        !element.closest("a[href]") &&
        !element.closest(
          "[role=listbox], [role=menu], [role=menubar], [role=tablist], [role=toolbar], [role=dialog], [role=combobox]",
        ) &&
        visible(element),
    );
    const byParent = new Map<HTMLElement, HTMLElement[]>();
    for (const element of members) {
      const parent = element.parentElement;
      if (parent)
        byParent.set(parent, [...(byParent.get(parent) ?? []), element]);
    }
    const found: Choice[] = [];
    for (const [container, items] of byParent) {
      const labels = items.map(optionLabel);
      if (
        items.length < 2 ||
        items.length > 8 ||
        labels.some(
          (label) => !label || label.length > 40 || label.split(" ").length > 5,
        ) ||
        new Set(labels.map((label) => label.toLowerCase())).size !==
          labels.length ||
        labels.some((label) => navigation.test(label) || sending.test(label))
      )
        continue;
      const companion = companionOf(container);
      // Stop at an ancestor that holds another question's buttons.
      const label =
        clean(companionLabel(companion)?.textContent) ||
        groupLabel(
          container,
          companion ? [...items, companion] : items,
          `${inputs}, ${buttons}`,
        );
      if (!label) continue;
      const selected = selection(items.map(buttonState), clicks.get(container));
      // Ashby's companion checkbox is checked exactly when Yes is chosen, so
      // a pressed Yes that the page did not store is not an answer yet.
      const answers = items.map((item) => item.getAttribute("data-option"));
      if (
        companion?.type === "checkbox" &&
        answers.every((answer) => answer === "yes" || answer === "no")
      )
        selected.forEach((on, index) => {
          if (on && answers[index] === "yes" && !companion.checked)
            selected[index] = false;
          if (on && answers[index] === "no" && companion.checked)
            selected[index] = false;
        });
      // Only a group that is positively an answer group may have its untyped
      // buttons made type="button" before a click: one with a hidden input
      // that stores the answer (Ashby), or whose every button carries
      // data-option or aria-pressed. Any other untyped button in a form
      // stays a submit button that point() refuses.
      if (
        companion ||
        items.every((item) => item.hasAttribute("data-option")) ||
        items.every((item) => item.hasAttribute("aria-pressed"))
      )
        answerGroups.add(container);
      found.push({
        kind: "buttons",
        element: container,
        input: companion,
        container,
        label,
        options: items.map((element, index) => ({
          element,
          target: element,
          label: labels[index] ?? "",
          checked: selected[index] === true,
          disabled: !enabled(element),
        })),
      });
    }
    return found;
  }

  // A native date input, or a text input drawn as a date picker: a
  // react-datepicker style widget (Ashby's "When can you start?") or a text
  // box whose placeholder spells a date format.
  function dateChoices(): Choice[] {
    return Array.from(
      document.querySelectorAll<HTMLInputElement>(
        "input[type=date], input:not([type]), input[type=text]",
      ),
    )
      .filter(
        (input) =>
          visible(input) &&
          !input.matches("[role=combobox], [aria-autocomplete]") &&
          (input.type === "date" ||
            Array.from(input.classList).some((name) => /date/i.test(name)) ||
            input.closest("[class*=datepicker i]") !== null ||
            calendar.placeholderFormat(input.placeholder) !== null),
      )
      .map((input) => ({
        kind: "date" as const,
        element: input,
        input,
        container: undefined,
        label: fieldLabel(input),
        options: [],
      }));
  }

  function choices(): Choice[] {
    const answered = buttonGroups();
    const companions = new Set<Element>(
      answered.flatMap((choice) => (choice.input ? [choice.input] : [])),
    );
    return [
      ...comboboxes(),
      ...selects(),
      ...groups("radio", companions),
      ...groups("checkbox", companions),
      ...answered,
      ...dateChoices(),
    ];
  }

  function controlsOf(element: Element): Element[] {
    return ["aria-controls", "aria-owns"].flatMap((attribute) =>
      (element.getAttribute(attribute) ?? "")
        .split(/\s+/)
        .filter(Boolean)
        .flatMap((id) => document.getElementById(id) ?? []),
    );
  }

  function linkedControls(choice: Choice): Element[] {
    return [choice.element, choice.container].flatMap((element) =>
      element ? controlsOf(element) : [],
    );
  }

  const listbox = "[role=listbox]";
  const popup = `${listbox}, [class$="__menu"], [class$="-menu"]`;
  const beforeOpen = new WeakMap<Element, Set<Element>>();
  const seenMenus = new WeakMap<Element, Set<Element>>();

  function ownedMenus(choice: Choice): Element[] {
    const linked = linkedControls(choice).flatMap((target) =>
      target.matches(listbox)
        ? [target]
        : Array.from(target.querySelectorAll(listbox)),
    );
    if (linked.length) return linked;
    for (const control of [choice.element, choice.container]) {
      const activeId = control?.getAttribute("aria-activedescendant");
      const list =
        activeId && document.getElementById(activeId)?.closest(listbox);
      if (list) return [list];
    }
    return Array.from(shell(choice).querySelectorAll(popup));
  }

  function listOptions(choice: Choice, opening = false): ChoiceOption[] {
    let menus = ownedMenus(choice).filter(visible);
    const before = beforeOpen.get(choice.element);
    const seen = seenMenus.get(choice.element);
    const current = document.activeElement;
    const focused =
      current === choice.element || choice.container?.contains(current);
    const linked = [choice.element, choice.container].some((control) =>
      control?.matches("[aria-controls], [aria-owns]"),
    );
    if (
      opening &&
      before &&
      seen &&
      !menus.length &&
      focused &&
      !linked &&
      expanded(choice)
    ) {
      // Some ATSs render a portal without an ARIA link. Only associate a
      // newly visible list with the control we just opened, and only when
      // no other control references it.
      const otherMenus = new Set(
        comboboxes()
          .filter((other) => other.element !== choice.element)
          .flatMap(ownedMenus),
      );
      const added = Array.from(document.querySelectorAll(listbox)).filter(
        (menu) => !before.has(menu) && !otherMenus.has(menu) && visible(menu),
      );
      if (added.length === 1) menus = added;
    }
    if (opening && seen) for (const menu of menus) seen.add(menu);
    const elements = menus.flatMap((menu) =>
      Array.from(menu.querySelectorAll<HTMLElement>("[role=option]")),
    );
    return [...new Set(elements)].filter(visible).map((element) => ({
      element,
      target: element,
      label: optionLabel(element),
      checked: element.getAttribute("aria-selected") === "true",
      disabled: element.getAttribute("aria-disabled") === "true",
    }));
  }

  function menuOpen(choice: Choice, menus = ownedMenus(choice)): boolean {
    return (
      expanded(choice) ||
      menus.some(visible) ||
      [...(seenMenus.get(choice.element) ?? [])].some(
        (menu) => menu.isConnected && visible(menu),
      )
    );
  }

  // A committed combobox value must equal the wanted label, ignoring case and
  // spacing. A substring is not enough: "Amsterdam, New York" is not
  // "Amsterdam". The one exception is a phone country picker (Greenhouse's
  // "Country" next to the phone field), which lists "Belgium +32" but shows
  // only the dialing code "+32" once chosen. Several countries share a code
  // ("United States +1", "Canada +1"), so a bare code proves the country only
  // when this command chose it; otherwise `codes` decides: the start step
  // re-picks ("reject"), while commit and verify accept the code ("accept").
  // A later command's verify therefore cannot tell countries with one code
  // apart.
  const chosenCodes = new WeakMap<
    HTMLElement,
    { label: string; value: string }
  >();
  function same(
    current: string,
    label: string,
    choice?: Choice,
    codes: "accept" | "reject" = "accept",
  ): boolean {
    const wanted = clean(label).toLowerCase();
    if (current === "") return false;
    if (current.toLowerCase() === wanted) return true;
    if (!/^\+\d{1,4}$/.test(current) || !wanted.endsWith(` ${current}`))
      return false;
    const known = choice && chosenCodes.get(choice.element);
    if (known?.value === current)
      return clean(known.label).toLowerCase() === wanted;
    return codes === "accept";
  }

  function editable(choice: Choice): boolean {
    const { input } = choice;
    return Boolean(input && !input.readOnly && enabled(input));
  }

  function expanded(choice: Choice): boolean {
    return [choice.element, choice.container].some(
      (element) => element?.getAttribute("aria-expanded") === "true",
    );
  }

  // The combobox's own field wrapper: its nearest ancestors that hold no
  // other question's control. React-select draws the control, its chosen
  // value, and its toggle button inside it.
  function shell(choice: Choice): HTMLElement {
    let current: HTMLElement = choice.container ?? choice.element;
    const own = (node: Element) =>
      node === choice.element ||
      node === choice.input ||
      Boolean(choice.container?.contains(node));
    for (let depth = 0; depth < 4; depth++) {
      const parent: HTMLElement | null = current.parentElement;
      if (
        !parent ||
        parent === document.body ||
        parent.matches("form") ||
        !Array.from(parent.querySelectorAll(inputs)).every(own)
      )
        break;
      current = parent;
    }
    return current;
  }

  const ashbyAutocomplete = ".ashby-application-form-input-autocomplete";
  function hiddenValues(choice: Choice): string[] {
    const { input, element } = choice;
    const control =
      input ?? (element instanceof HTMLButtonElement ? element : undefined);
    const cssContainer = element.closest(
      '[class*="css-"][class$="-control"]',
    )?.parentElement;
    const container =
      element.closest(
        ".select__container, .react-select, .react-select-container",
      ) ??
      (cssContainer?.matches('[class*="css-"][class$="-container"]')
        ? cssContainer
        : undefined);
    const named = control?.name
      ? Array.from(document.getElementsByName(control.name)).filter(
          (node) =>
            node instanceof HTMLInputElement && node.form === control.form,
        )
      : [];
    return [
      ...new Set([
        ...named,
        ...Array.from(
          container?.querySelectorAll<HTMLInputElement>("input[type=hidden]") ??
            [],
        ).filter(
          (node) =>
            node.name &&
            (node.name === control?.name || node.name === element.id),
        ),
      ]),
    ]
      .filter(
        (node): node is HTMLInputElement =>
          node instanceof HTMLInputElement &&
          node.type === "hidden" &&
          enabled(node),
      )
      .map((node) => clean(node.value))
      .filter(Boolean);
  }

  function placeholderLike(value: string): boolean {
    return (
      /^(pick|select|choose|please)\b/i.test(value) ||
      /^[\p{P}\s]*$/u.test(value)
    );
  }

  function committedDisplay(choice: Choice, wrapper: HTMLElement): string {
    const { input, element, container } = choice;
    const valueText =
      element.getAttribute("aria-valuetext") ??
      container?.getAttribute("aria-valuetext");
    const placeholders = [
      element.getAttribute("placeholder"),
      element.getAttribute("aria-placeholder"),
      container?.getAttribute("placeholder"),
      container?.getAttribute("aria-placeholder"),
      wrapper.querySelector('[class*="__placeholder"], [class*="-placeholder"]')
        ?.textContent,
    ].map(clean);
    if (typeof valueText === "string") {
      const value = clean(valueText);
      return placeholders.includes(value) ? "" : value;
    }
    const label = (text: string) => {
      const value = clean(text);
      return placeholders.includes(value) || placeholderLike(value)
        ? ""
        : value;
    };
    // Ashby discards uncommitted search text on blur.
    if (input?.matches(ashbyAutocomplete) && document.activeElement !== input)
      return label(input.value);
    if (input && !input.readOnly) return "";
    // biome-ignore lint/performance/useDomNodeTextContent: hidden options are outside the displayed label
    return label(input?.value ?? element.innerText);
  }

  // When unsure, report unanswered. Re-selecting is safer than
  // accepting an incomplete draft.
  function committedBox(choice: Choice): string | string[] {
    const wrapper = shell(choice);
    const texts = (selector: string) =>
      Array.from(wrapper.querySelectorAll(selector))
        .filter((node) => !node.contains(choice.element) && visible(node))
        .map((node) => clean(node.textContent));
    const chipLabels = texts(
      "[class*=multi-value__label i], [class*=multiValueLabel i]",
    );
    const chips = chipLabels.length
      ? chipLabels
      : texts("[class$=-multiValue i], [class$=__multi-value i]");
    const single = texts("[class*=single-value i], [class*=singlevalue i]");
    const lists = ownedMenus(choice);
    const open = menuOpen(choice, lists);
    const values = hiddenValues(choice);
    return comboboxValue(
      [chips, single, open ? [] : [committedDisplay(choice, wrapper)], values],
      chips.length > 0 ||
        lists.some(
          (list) => list.getAttribute("aria-multiselectable") === "true",
        ) ||
        values.length > 1,
    );
  }

  function singleSelection(value: string | string[]): string {
    if (typeof value === "string") return value;
    return value.length === 1 ? (value[0] ?? "") : "";
  }

  // The display format jaf typed into a text date picker and saw the picker
  // accept, kept on the input so later commands read the date the same way.
  const formatAttribute = "data-jaf-date-format";

  function dateFormats(input: HTMLInputElement): string[] {
    const known = input.getAttribute(formatAttribute);
    const spelled = calendar.placeholderFormat(input.placeholder);
    return known ? [known] : spelled ? [spelled] : calendar.formats;
  }

  // A date picker's value as an ISO date when it can be read without doubt,
  // otherwise its raw text ("03/04/2026" could be March or April).
  function dateValue(input: HTMLInputElement): string {
    const text = clean(input.value);
    if (input.type === "date" || text === "") return text;
    const readings = calendar.readings(text, dateFormats(input));
    return readings.length === 1 ? (readings[0] as string) : text;
  }

  // A date field counts as answered only when its text reads as a date in
  // one of its display formats ("03/04/2026" does; "sometime soon" does not).
  function dateAnswered(input: HTMLInputElement): boolean {
    const text = clean(input.value);
    if (input.type === "date") return calendar.parse(text) !== null;
    return calendar.readings(text, dateFormats(input)).length > 0;
  }

  function committed(choice: Choice): ChoiceValue {
    if (choice.kind === "date")
      return dateValue(choice.element as HTMLInputElement);
    if (choice.kind === "combobox") return committedBox(choice);
    if (
      choice.kind === "select" ||
      choice.kind === "radio" ||
      choice.kind === "buttons"
    ) {
      return choice.options.find((option) => option.checked)?.label ?? "";
    }
    return choice.options
      .filter((option) => option.checked)
      .map((option) => option.label);
  }

  // Attributes stable enough to anchor a selector for an element without a
  // unique id: Ashby's field ids sit in `name` and `data-field-path`.
  const anchors = [
    "name",
    "data-field-path",
    "data-testid",
    "data-qa",
    "data-test",
    "data-automation-id",
  ];

  function anchorOf(element: Element): string | null {
    const id = idSelector(element);
    if (id) return id;
    for (const attribute of anchors) {
      const value = element.getAttribute(attribute);
      if (!value) continue;
      const selector = `${element.localName}[${attribute}="${value.replace(/["\\]/g, "\\$&")}"]`;
      if (unique(selector) === element) return selector;
    }
    return null;
  }

  // A CSS selector that matches only this element: its id, a unique
  // attribute such as `input[name="<field id>"]`, or a child path from the
  // nearest anchored ancestor (`div[data-field-path="…"] > div > input`).
  // Positions (`:nth-of-type`) appear only when tag names alone are not
  // unique, so a popup that opens beside the field keeps the path valid.
  function selectorFor(element: Element | undefined): string | null {
    if (!element) return null;
    const plain: string[] = [];
    const positioned: string[] = [];
    for (
      let current: Element | null = element;
      current && current !== document.documentElement;
      current = current.parentElement
    ) {
      const anchor = anchorOf(current);
      if (anchor) {
        plain.unshift(anchor);
        positioned.unshift(anchor);
        break;
      }
      const tag = current.localName;
      const siblings = Array.from(current.parentElement?.children ?? []).filter(
        (sibling) => sibling.localName === tag,
      );
      plain.unshift(tag);
      positioned.unshift(
        siblings.length > 1
          ? `${tag}:nth-of-type(${siblings.indexOf(current) + 1})`
          : tag,
      );
    }
    for (const parts of [plain, positioned]) {
      const selector = parts.join(" > ");
      if (selector && unique(selector) === element) return selector;
    }
    return null;
  }

  function selectorOf(choice: Choice): string | null {
    const grouped =
      choice.kind === "radio" ||
      choice.kind === "checkbox" ||
      choice.kind === "buttons";
    return (
      idSelector(choice.element) ??
      idSelector(choice.container) ??
      // A button group's companion input has a unique name on Ashby.
      (grouped && choice.kind !== "buttons"
        ? null
        : choice.input && anchorOf(choice.input)) ??
      selectorFor(choice.container ?? choice.element)
    );
  }

  // The elements that title a control's question, for visual required
  // markers: its labels, aria-labelledby targets, a fieldset legend, a label
  // naming a button group's companion input, and the nearby heading that
  // gave the control its label.
  function questionElements(choice: Choice): Element[] {
    const grouped =
      choice.kind === "radio" ||
      choice.kind === "checkbox" ||
      choice.kind === "buttons";
    const sources = (
      grouped
        ? [choice.container]
        : [choice.input ?? choice.element, choice.container]
    ).filter((source): source is HTMLElement => Boolean(source));
    const found: Element[] = [];
    for (const source of sources) {
      found.push(...labelsOf(source));
      for (const id of (source.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .filter(Boolean)) {
        const target = document.getElementById(id);
        if (target) found.push(target);
      }
      if (source instanceof HTMLFieldSetElement) {
        const legend = source.querySelector(":scope > legend");
        if (legend) found.push(legend);
      }
    }
    if (choice.kind === "buttons") {
      const label = companionLabel(choice.input as HTMLInputElement);
      if (label) found.push(label);
    }
    const members = grouped
      ? [
          ...choice.options.map((option) => option.element),
          ...(choice.input ? [choice.input] : []),
        ]
      : [choice.element, ...(choice.container ? [choice.container] : [])];
    const start =
      choice.container ??
      (grouped ? (members[0] as Element) : (choice.input ?? choice.element));
    const heading = nearbyHeading(
      start,
      members,
      Boolean(choice.container),
      choice.kind === "buttons" ? `${inputs}, ${buttons}` : inputs,
    );
    if (heading) found.push(heading);
    return found;
  }

  function markedRequired(elements: Element[]): boolean {
    return elements.some((element) =>
      requiredMark(Array.from(element.classList), clean(element.textContent)),
    );
  }

  function requiredChoice(choice: Choice): boolean {
    const field = choice.input ?? choice.element;
    return (
      field.matches(":required") ||
      [field, choice.container].some(
        (element) => element?.getAttribute("aria-required") === "true",
      ) ||
      choice.options.some((option) => option.element.matches(":required")) ||
      markedRequired(questionElements(choice))
    );
  }

  function answered(value: ChoiceValue): boolean {
    return Array.isArray(value) ? value.length > 0 : value !== "";
  }

  function describe(choice: Choice) {
    const options =
      choice.kind === "combobox" ? listOptions(choice) : choice.options;
    const field = choice.input ?? choice.element;
    return {
      kind: choice.kind,
      label: choice.label,
      selector: selectorOf(choice),
      value: committed(choice),
      required: requiredChoice(choice),
      disabled: choice.options.length
        ? choice.options.every((option) => option.disabled)
        : !enabled(field),
      options: options.map((option) => option.label),
      ...(choice.kind === "combobox"
        ? { editable: editable(choice), expanded: expanded(choice) }
        : {}),
    };
  }

  function resolve(
    edit: ChoiceEdit,
  ): Choice | { error: string; candidates?: string[] } {
    const all = choices();
    if (edit.selector !== undefined) {
      const element = unique(edit.selector);
      const found = element
        ? all.find(
            (choice) =>
              choice.element === element ||
              choice.container === element ||
              choice.input === element ||
              choice.options.some((option) => option.element === element),
          )
        : undefined;
      return (
        found ?? {
          error:
            "The selector must identify one combobox, select, radio group, checkbox group, button group, or date field.",
        }
      );
    }
    const labels = all.map((choice) => choice.label);
    const found = match(labels, edit.label ?? "");
    if ("index" in found) return all[found.index] as Choice;
    return {
      error:
        found.error === "ambiguous"
          ? "More than one control matches the label. Use a selector."
          : "No combobox, select, radio group, checkbox group, button group, or date field matches the label.",
      candidates: (found.error === "ambiguous"
        ? found.candidates.map((index) => labels[index] ?? "")
        : labels
      ).filter(Boolean),
    };
  }

  function wanted(choice: Choice, value: ChoiceValue) {
    if (choice.kind === "date") {
      const date = typeof value === "string" ? calendar.parse(value) : null;
      if (!date)
        return {
          error:
            "Choose a date field's value as an ISO date (YYYY-MM-DD) that exists on the calendar.",
        };
      return { labels: [calendar.iso(date)] };
    }
    if (typeof value === "boolean") {
      if (choice.kind !== "checkbox" || choice.options.length !== 1)
        return {
          error:
            "Use true or false only for a single checkbox. Use option labels otherwise.",
        };
      return { labels: value ? [choice.options[0]?.label ?? ""] : [] };
    }
    const labels = Array.isArray(value) ? value : [value];
    if (choice.kind !== "checkbox" && labels.length !== 1)
      return { error: "Choose exactly one option for this control." };
    return { labels };
  }

  // Indexes of the options each wanted label selects.
  function pick(options: ChoiceOption[], labels: string[]) {
    const names = options.map((option) => option.label);
    const indexes: number[] = [];
    for (const label of labels) {
      const found = match(names, label);
      if (!("index" in found))
        return {
          error:
            found.error === "ambiguous"
              ? `More than one option matches "${label}".`
              : `No option matches "${label}".`,
          options: names,
        };
      if (options[found.index]?.disabled)
        return { error: `The option "${label}" is disabled.`, options: names };
      indexes.push(found.index);
    }
    return { indexes };
  }

  function matches(
    choice: Choice,
    value: ChoiceValue,
    codes: "accept" | "reject" = "accept",
  ): boolean {
    const want = wanted(choice, value);
    if ("error" in want) return false;
    if (choice.kind === "date")
      return committed(choice) === want.labels[0] && !datePopup(choice);
    if (choice.kind === "combobox") {
      const current = singleSelection(committedBox(choice));
      const label = want.labels[0] ?? "";
      return !menuOpen(choice) && same(current, label, choice, codes);
    }
    const picked = pick(choice.options, want.labels);
    if ("error" in picked) return false;
    return choice.options.every(
      (option, index) => option.checked === picked.indexes.includes(index),
    );
  }

  function valid(choice: Choice): boolean {
    const natives = [choice.input, ...choice.options.map((o) => o.element)];
    if (choice.kind === "select") natives.push(choice.element);
    return (
      natives.every(
        (element) =>
          !(
            element instanceof HTMLInputElement ||
            element instanceof HTMLSelectElement ||
            element instanceof HTMLTextAreaElement
          ) ||
          element.validity.valid ||
          satisfiedCheckbox(element),
      ) &&
      ![choice.element, choice.container, choice.input].some(
        (element) => element?.getAttribute("aria-invalid") === "true",
      )
    );
  }

  // True when activating the element would submit its form: a submit button
  // (including a <button> with no type), an image or submit input, or a label
  // for one. Only form submit may press those.
  function submits(element: Element): boolean {
    const control =
      element instanceof HTMLLabelElement ? element.control : element;
    if (control instanceof HTMLButtonElement)
      return control.type === "submit" && control.form !== null;
    if (control instanceof HTMLInputElement)
      return (
        (control.type === "submit" || control.type === "image") &&
        control.form !== null
      );
    return false;
  }

  // Scrolls an element into view and returns its center when a click there
  // reaches the element rather than an overlay. Refuses a click that would
  // submit a form. A hit anywhere inside `within`, such as a combobox's own
  // field wrapper, also counts. Scrolling is instant, because pages with
  // `scroll-behavior: smooth` would otherwise report the old position.
  function point(
    element: HTMLElement,
    within: HTMLElement = element,
    scroll = true,
  ): Point | { error: string } {
    if (scroll)
      element.scrollIntoView({
        block: "center",
        inline: "center",
        behavior: "instant",
      });
    const rect = element.getBoundingClientRect();
    const x = rect.left + Math.min(rect.width / 2, 20);
    const y = rect.top + rect.height / 2;
    if (
      rect.width === 0 ||
      rect.height === 0 ||
      x < 0 ||
      y < 0 ||
      x > window.innerWidth ||
      y > window.innerHeight
    )
      return { error: "The control is outside the visible page." };
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(element.contains(hit) || within.contains(hit)))
      return { error: "Another element covers the control." };
    const activated = [hit.closest("button, input, label"), element];
    if (activated.some((node) => node && submits(node)))
      return {
        error:
          "The control is a submit button of its form. Choice edits never click submit controls.",
      };
    // A button that says submit or send can submit through script without
    // a form (Ashby has none), so choice edits never click one, in or out
    // of rehearsal.
    const pressed = [hit.closest("button, [role=button]"), element].filter(
      (node): node is Element =>
        node !== null &&
        (node instanceof HTMLButtonElement ||
          node.getAttribute("role") === "button" ||
          (node instanceof HTMLInputElement &&
            ["button", "submit", "image"].includes(node.type))),
    );
    if (
      pressed.some((node) =>
        sending.test(
          clean(
            node.getAttribute("aria-label") ||
              (node instanceof HTMLInputElement
                ? node.value
                : node.textContent),
          ),
        ),
      )
    )
      return {
        error:
          "The control is labeled submit or send. Choice edits never click submit controls.",
      };
    if (hit.closest("a[href]") || element.closest("a[href]"))
      return {
        error: "The control is a link. Choice edits never follow links.",
      };
    return { x, y };
  }

  // Brings an option fully into view: scrolls its list when the list clips
  // it, and the page only when the option is off screen. True when anything
  // scrolled, so its position is not settled yet.
  function reveal(option: HTMLElement): boolean {
    let scrolled = false;
    const list = option.closest<HTMLElement>("[role=listbox]");
    if (list && list.scrollHeight > list.clientHeight) {
      const box = list.getBoundingClientRect();
      const rect = option.getBoundingClientRect();
      const shift =
        rect.top < box.top
          ? rect.top - box.top
          : rect.bottom > box.bottom
            ? Math.min(rect.bottom - box.bottom, rect.top - box.top)
            : 0;
      if (shift) {
        list.scrollTo({ top: list.scrollTop + shift, behavior: "instant" });
        scrolled = true;
      }
    }
    const rect = option.getBoundingClientRect();
    if (
      rect.top < 0 ||
      rect.left < 0 ||
      rect.bottom > window.innerHeight ||
      rect.right > window.innerWidth
    ) {
      option.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
      scrolled = true;
    }
    return scrolled;
  }

  function setSelect(select: HTMLSelectElement, index: number) {
    Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "selectedIndex",
    )?.set?.call(select, index);
    select.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function clearText(input: HTMLInputElement | HTMLTextAreaElement) {
    if (input.value === "") return;
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value",
    )?.set?.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  }

  // One step of choosing. The host performs any click or typing it returns,
  // then calls the next step in a fresh evaluation.
  function step(edit: ChoiceEdit, request: ChoiceStep) {
    const choice = resolve(edit);
    if ("error" in choice) return choice;
    const want = wanted(choice, edit.choose);
    if ("error" in want) return want;
    return { kind: choice.kind, ...act(choice, want.labels, edit, request) };
  }

  // Makes an untyped <button> of a positively identified answer group
  // type="button", so a click cannot submit a form natively. Returns a
  // function that restores the original attribute, for when the click is
  // refused after all.
  function defuse(element: HTMLElement, group: Element | undefined) {
    if (
      !(element instanceof HTMLButtonElement) ||
      !group ||
      !answerGroups.has(group) ||
      sending.test(clean(element.textContent))
    )
      return () => {};
    const original = element.getAttribute("type");
    const type = (original ?? "").trim().toLowerCase();
    if (["submit", "reset", "button"].includes(type)) return () => {};
    element.setAttribute("type", "button");
    return () => {
      if (original === null) element.removeAttribute("type");
      else element.setAttribute("type", original);
    };
  }

  const dayCells = "[role=gridcell], [role=option], [class*=day i]";

  // An open calendar popup: a visible date picker, calendar, dialog, or grid
  // with day cells that does not hold the input itself.
  function datePopup(choice: Choice): HTMLElement | undefined {
    return Array.from(
      document.querySelectorAll<HTMLElement>(
        "[class*=datepicker i], [class*=calendar i], [role=dialog], [role=grid]",
      ),
    ).find(
      (element) =>
        !element.contains(choice.element) &&
        visible(element) &&
        element.querySelector(dayCells) !== null,
    );
  }

  // The date an open calendar marks as selected, read from the selected
  // day's accessible name. Null when no calendar is open or none is marked.
  function pickedDay(choice: Choice): string | null {
    const popup = datePopup(choice);
    if (!popup) return null;
    for (const day of popup.querySelectorAll(
      "[aria-selected=true], [aria-pressed=true], [class*=--selected]",
    )) {
      const parts = calendar.dayLabel(
        day.getAttribute("aria-label") ?? day.getAttribute("title") ?? "",
      );
      if (parts) return calendar.iso(parts);
    }
    return null;
  }

  // Date pickers. A native date input takes the ISO value directly. A text
  // picker is clicked, then each candidate display format is typed until the
  // open calendar marks the wanted day, or, with no calendar to read, until
  // the text reads back as that date and nothing else.
  function actDate(
    choice: Choice,
    wantedDate: string,
    request: ChoiceStep,
  ): object {
    const input = choice.element as HTMLInputElement;
    if (request.phase === "start") {
      if (matches(choice, wantedDate)) return { done: true };
      if (input.readOnly || !enabled(input))
        return {
          error:
            "The date field does not accept typing. Use the browser UI and check the result.",
        };
      if (input.type === "date") {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(input, wantedDate);
        input.dispatchEvent(
          new Event("input", { bubbles: true, composed: true }),
        );
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return { done: true };
      }
      input.removeAttribute(formatAttribute);
      const at = point(input);
      if ("error" in at) return at;
      return { click: at, formats: dateFormats(input).length };
    }
    if (request.phase !== "date") return {};
    const pattern = dateFormats(input)[request.format];
    const parts = calendar.parse(wantedDate);
    if (!pattern || !parts) return { error: "No date format is left to try." };
    const text = calendar.format(parts, pattern);
    if (request.action === "type") {
      input.focus();
      clearText(input);
      return { type: text };
    }
    if (request.action === "read") {
      const picked = pickedDay(choice);
      return {
        value: clean(input.value),
        picked,
        shown: picked === wantedDate,
        popup: Boolean(datePopup(choice)),
        // Without a calendar to read, the typed text must mean the wanted
        // date under every candidate format, or the placeholder must spell
        // the format.
        unambiguous:
          calendar.readings(text).length === 1 ||
          calendar.placeholderFormat(input.placeholder) === pattern,
        text,
      };
    }
    // Commit: leave the field so the picker formats and keeps the value.
    if (document.activeElement === input) input.blur();
    const kept = clean(input.value) === text;
    if (kept) input.setAttribute(formatAttribute, pattern);
    return {
      value: committed(choice),
      committed: kept && committed(choice) === wantedDate,
      popup: Boolean(datePopup(choice)),
    };
  }

  function act(
    choice: Choice,
    labels: string[],
    edit: ChoiceEdit,
    request: ChoiceStep,
  ) {
    const want = { labels };
    if (request.phase === "verify")
      return {
        matches: matches(choice, edit.choose),
        valid: valid(choice),
        value: committed(choice),
      };

    if (choice.kind === "date")
      return actDate(choice, want.labels[0] ?? "", request);

    if (choice.kind === "select") {
      const picked = pick(choice.options, want.labels);
      if ("error" in picked) return picked;
      const index = picked.indexes[0] ?? -1;
      const select = choice.element as HTMLSelectElement;
      if (select.selectedIndex !== index) setSelect(select, index);
      return { done: true };
    }

    if (
      choice.kind === "radio" ||
      choice.kind === "checkbox" ||
      choice.kind === "buttons"
    ) {
      const picked = pick(choice.options, want.labels);
      if ("error" in picked) return picked;
      // In a single-choice group, clicking the wanted option replaces the
      // current one, while clicking the current one could clear it.
      const next = choice.options.find(
        (option, index) =>
          option.checked !== picked.indexes.includes(index) &&
          !(choice.kind !== "checkbox" && option.checked),
      );
      if (!next) return { done: true };
      if (!next.target)
        return { error: `The option "${next.label}" has no visible control.` };
      // A <button> without a valid type attribute is a submit button by
      // default (Ashby's Yes/No buttons). Inside a detected answer group it
      // becomes type="button" first, so the click can never submit a form.
      // An explicit type="submit" never joins a group, and point() still
      // refuses any control that would submit.
      const restore =
        choice.kind === "buttons"
          ? defuse(next.element, choice.container)
          : () => {};
      const at = point(next.target);
      if ("error" in at) {
        restore();
        return at;
      }
      if (choice.kind === "buttons" && choice.container)
        clicks.set(choice.container, {
          states: choice.options.map((option) => buttonState(option.element)),
          clicked: choice.options.indexOf(next),
        });
      return { click: at, option: next.label };
    }

    // Combobox.
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement &&
      (active === choice.element ||
        Boolean(choice.container?.contains(active)));
    const search = () => {
      if (!editable(choice) || !choice.input) return {};
      const text = edit.search ?? want.labels[0] ?? "";
      choice.input.focus();
      if (text) choice.input.select();
      else clearText(choice.input);
      return { type: text };
    };
    if (request.phase === "closed") return { expanded: menuOpen(choice) };
    if (request.phase === "cancel")
      return { escape: Boolean(choice.input && active === choice.input) };
    if (request.phase === "start") {
      if (matches(choice, edit.choose, "reject")) return { done: true };
      if (request.scroll !== false) {
        beforeOpen.set(
          choice.element,
          new Set(
            Array.from(document.querySelectorAll(listbox)).filter(visible),
          ),
        );
        seenMenus.set(choice.element, new Set());
      }
      if (expanded(choice)) return {};
      // Open the list first: react-select style widgets mount their options
      // only after a pointer press on the control and ignore typing while
      // closed, and a short Yes/No list may filter to nothing.
      const at = point(choice.element, shell(choice), request.scroll !== false);
      if (!("error" in at)) return { click: at };
      if (request.scroll === false) return {};
      return editable(choice) ? search() : at;
    }
    if (request.phase === "search") return search();
    if (request.phase === "options") {
      const options = listOptions(choice, true);
      const names = options.map((option) => option.label);
      // A list that is still loading is not settled yet.
      const busy = [
        choice.element,
        choice.container,
        ...options.map((o) => o.element.closest("[role=listbox]")),
      ].some((element) => element?.getAttribute("aria-busy") === "true");
      // The host types a search into an editable combobox when the open
      // list has no match.
      const state = {
        options: names,
        busy,
        editable: editable(choice),
        expanded: expanded(choice),
      };
      if (!names.length) return state;
      const found = match(names, want.labels[0] ?? "");
      if (!("index" in found))
        return { ...state, ambiguous: found.error === "ambiguous" };
      const option = options[found.index] as ChoiceOption;
      if (option.disabled)
        return {
          options: names,
          error: `The option "${option.label}" is disabled.`,
        };
      // Pages animate scrolling after a menu opens (react-select's
      // menuShouldScrollIntoView), so measure where the option is now rather
      // than scrolling it to the center, which would hide the motion. The
      // host clicks only once two polls report the same point.
      if (reveal(option.element)) return { ...state, moving: true };
      const at = point(option.element, option.element, false);
      if ("error" in at) {
        // Something covers it where it is, such as a sticky footer: center it
        // and measure again on the next poll.
        const centered = point(option.element);
        if ("error" in centered) return { ...centered, options: names };
        return { ...state, moving: true };
      }
      return { ...state, click: at, option: option.label };
    }
    const chosen = request.phase === "commit" ? request.option : "";
    if (!chosen) return {};
    // Commit: leave the field so widgets that revert uncommitted text do so.
    if (focused) active.blur();
    const current = committedBox(choice);
    const label = singleSelection(current);
    const open = menuOpen(choice);
    const kept = !open && same(label, chosen);
    if (kept) chosenCodes.set(choice.element, { label: chosen, value: label });
    return { value: current, expanded: open, committed: kept };
  }

  // A native field outside the choice kinds (text, textarea, file): its
  // question label when nothing references it, whether a visual marker on
  // that label makes it required, and a selector when it has no unique id.
  function field(element: HTMLElement) {
    const elements: Element[] = [...labelsOf(element)];
    for (const id of (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .filter(Boolean)) {
      const target = document.getElementById(id);
      if (target) elements.push(target);
    }
    const heading = nearbyHeading(element, [element]);
    if (heading) elements.push(heading);
    return {
      label: nearbyLabel(element, [element]),
      required: markedRequired(elements),
      selector: selectorFor(element),
    };
  }

  // Every choice described, plus the elements that belong to a choice, so
  // the native field list can leave them to the choice entry.
  function survey() {
    const all = choices();
    const owned = new Set<Element>();
    for (const choice of all)
      for (const element of [
        choice.element,
        choice.input,
        choice.container,
        ...choice.options.map((option) => option.element),
      ])
        if (element) owned.add(element);
    const described = all.map(describe);
    const comboboxValues = new Map<HTMLElement, ChoiceValue>();
    for (const [index, choice] of all.entries()) {
      const value = described[index]?.value;
      if (choice.kind === "combobox" && choice.input && value !== undefined)
        comboboxValues.set(choice.input, value);
    }
    return {
      choices: described,
      comboboxValues,
      owned,
      unanswered: described
        .filter(
          (choice, index) =>
            choice.required &&
            !(
              answered(choice.value) &&
              (choice.kind !== "date" ||
                dateAnswered(all[index]?.element as HTMLInputElement))
            ),
        )
        .map(({ kind, label, selector }) => ({ kind, label, selector })),
    };
  }

  return {
    inspect: () => choices().map(describe),
    survey,
    field,
    step,
    verify: (edit: ChoiceEdit) => {
      const choice = resolve(edit);
      return !("error" in choice) && matches(choice, edit.choose);
    },
  };
}

export type ChoiceKit = ReturnType<typeof choiceKit>;
