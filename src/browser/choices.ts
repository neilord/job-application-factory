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
  | "buttons";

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

export interface Point {
  x: number;
  y: number;
}

export type ChoiceStep =
  | { phase: "start" }
  | { phase: "options" }
  | { phase: "search" }
  | { phase: "commit"; option: string }
  | { phase: "verify" };

export function choiceKit(
  match: typeof matchOption,
  selection: typeof selectedButtons,
  satisfiedCheckbox: (field: Element) => boolean,
) {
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
    "input:not([type=hidden]), select, textarea, [role=combobox], [role=radio], [role=checkbox], [role=textbox]";

  // Finds the question text near a control when nothing references it. It
  // searches the control's own field container and stops at an ancestor that
  // holds other inputs, so it never borrows another question's label.
  function nearbyLabel(
    start: Element,
    members: Element[],
    inclusive = false,
    boundary = inputs,
  ): string {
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
        const text = clean(candidate.textContent);
        if (text) return text;
      }
      current = current.parentElement;
    }
    return "";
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
        options: Array.from(select.options, (option) => ({
          element: option,
          target: undefined,
          label: clean(option.label),
          checked: option.selected,
          disabled: option.matches(":disabled"),
        })),
      }));
  }

  function groups(kind: "radio" | "checkbox"): Choice[] {
    const role = `[role=${kind}]`;
    const members = Array.from(
      document.querySelectorAll<HTMLElement>(
        `input[type=${kind}], ${role}:not(input)`,
      ),
    ).filter(
      (element) =>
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

  // Questions drawn as sibling buttons with short labels, such as Ashby's
  // Yes/No questions. Buttons with another role or a popup belong to other
  // kinds, and links or navigation buttons are not answers. An untyped
  // <button> in a form is listed, but point() refuses to click it because it
  // would submit.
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
        labels.some((label) => navigation.test(label))
      )
        continue;
      // Stop at an ancestor that holds another question's buttons.
      const label = groupLabel(container, items, `${inputs}, ${buttons}`);
      if (!label) continue;
      const selected = selection(items.map(buttonState), clicks.get(container));
      found.push({
        kind: "buttons",
        element: container,
        input: undefined,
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

  function choices(): Choice[] {
    return [
      ...comboboxes(),
      ...selects(),
      ...groups("radio"),
      ...groups("checkbox"),
      ...buttonGroups(),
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

  function listOptions(choice: Choice): ChoiceOption[] {
    const linked = [choice.element, choice.container, choice.input].flatMap(
      (element) => (element ? controlsOf(element) : []),
    );
    const roots = linked.length
      ? linked
      : Array.from(document.querySelectorAll("[role=listbox]")).filter(visible);
    let elements = roots.flatMap((root) =>
      Array.from(root.querySelectorAll<HTMLElement>("[role=option]")),
    );
    if (!roots.length)
      elements = Array.from(
        document.querySelectorAll<HTMLElement>("[role=option]"),
      );
    return [...new Set(elements)].filter(visible).map((element) => ({
      element,
      target: element,
      label: optionLabel(element),
      checked: element.getAttribute("aria-selected") === "true",
      disabled: element.getAttribute("aria-disabled") === "true",
    }));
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
        !Array.from(parent.querySelectorAll(inputs)).every(own)
      )
        break;
      current = parent;
    }
    return current;
  }

  // React-select empties its text input once an option is chosen and shows
  // the choice in a sibling "single value" element instead. The placeholder
  // ("Select...") is never a value.
  function displayed(choice: Choice): string {
    const value = shell(choice).querySelector(
      "[class*=single-value i], [class*=singlevalue i]",
    );
    return value && !value.contains(choice.element) && visible(value)
      ? clean(value.textContent)
      : "";
  }

  function committed(choice: Choice): ChoiceValue {
    if (choice.kind === "combobox")
      return choice.input
        ? clean(choice.input.value) || displayed(choice)
        : clean(
            choice.element.getAttribute("aria-valuetext") ??
              choice.element.textContent,
          );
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

  function selectorOf(choice: Choice): string | null {
    return (
      idSelector(choice.element) ??
      idSelector(choice.container) ??
      (choice.kind === "radio" ||
      choice.kind === "checkbox" ||
      choice.kind === "buttons"
        ? null
        : idSelector(choice.input))
    );
  }

  function describe(choice: Choice) {
    const options =
      choice.kind === "combobox" ? listOptions(choice) : choice.options;
    const field = choice.input ?? choice.element;
    const required =
      field.matches(":required") ||
      [field, choice.container].some(
        (element) => element?.getAttribute("aria-required") === "true",
      ) ||
      choice.options.some((option) => option.element.matches(":required"));
    return {
      kind: choice.kind,
      label: choice.label,
      selector: selectorOf(choice),
      value: committed(choice),
      required,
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
            "The selector must identify one combobox, select, radio group, checkbox group, or button group.",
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
          : "No combobox, select, radio group, checkbox group, or button group matches the label.",
      candidates: (found.error === "ambiguous"
        ? found.candidates.map((index) => labels[index] ?? "")
        : labels
      ).filter(Boolean),
    };
  }

  function wanted(choice: Choice, value: ChoiceValue) {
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
    if (choice.kind === "combobox") {
      const current = committed(choice) as string;
      const label = want.labels[0] ?? "";
      return !expanded(choice) && same(current, label, choice, codes);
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
    input.focus();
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
      const at = point(next.target);
      if ("error" in at) return at;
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
      clearText(choice.input);
      return { type: edit.search ?? want.labels[0] ?? "" };
    };
    if (request.phase === "start") {
      // Leave a committed answer alone, as value edits do. Focus matters
      // only while the text box holds typed text that may not be committed.
      if (
        (!focused || !choice.input?.value) &&
        matches(choice, edit.choose, "reject")
      )
        return { done: true };
      if (expanded(choice)) return {};
      // Open the list first: react-select style widgets mount their options
      // only after a pointer press on the control and ignore typing while
      // closed, and a short Yes/No list may filter to nothing.
      const at = point(choice.element, shell(choice));
      if (!("error" in at)) return { click: at };
      return editable(choice) ? search() : at;
    }
    if (request.phase === "search") return search();
    if (request.phase === "options") {
      const options = listOptions(choice);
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
    const current = committed(choice) as string;
    const kept = !expanded(choice) && same(current, chosen);
    if (kept)
      chosenCodes.set(choice.element, { label: chosen, value: current });
    return { value: current, expanded: expanded(choice), committed: kept };
  }

  return {
    inspect: () => choices().map(describe),
    step,
    verify: (edit: ChoiceEdit) => {
      const choice = resolve(edit);
      return !("error" in choice) && matches(choice, edit.choose);
    },
  };
}

export type ChoiceKit = ReturnType<typeof choiceKit>;
