export type FieldValue = string | boolean | string[];

export interface FieldEdit {
  selector: string;
  value: FieldValue;
}

type Request =
  | { kind: "inspect" }
  | { kind: "fill" | "verify"; edits: FieldEdit[] }
  | { kind: "file" | "filename"; selector: string }
  | { kind: "check-submit" | "submit"; selector: string; edits: FieldEdit[] };

// Runs inside a page's isolated world. Keep all dependencies inside this function.
export function formAction(url: string, request: Request) {
  if (location.href !== url) return { error: "The tab URL changed." };

  const controls = "input, textarea, select";
  const editable =
    "input:not([type]), input:is([type=text], [type=search], [type=email], [type=tel], [type=url], [type=number], [type=date], [type=month], [type=week], [type=time], [type=datetime-local], [type=checkbox], [type=radio]), textarea, select";

  type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

  function visible(element: Element): boolean {
    return element.checkVisibility({
      visibilityProperty: true,
      opacityProperty: true,
    });
  }

  function fieldValue(field: Field): FieldValue {
    if (field instanceof HTMLSelectElement && field.multiple)
      return Array.from(field.selectedOptions, (option) => option.value);
    if (field instanceof HTMLInputElement) {
      if (field.type === "file")
        return Array.from(field.files ?? [], (file) => file.name);
      if (field.type === "checkbox" || field.type === "radio")
        return field.checked;
    }
    return field.value;
  }

  function select(selector: string): Element | undefined {
    const matches = document.querySelectorAll(selector);
    return matches.length === 1 ? matches[0] : undefined;
  }

  function enabled(element: Element): boolean {
    return (
      !element.matches(":disabled") &&
      !element.closest("[inert], [aria-disabled=true]")
    );
  }

  function editableField(selector: string): Field | undefined {
    const element = select(selector);
    if (
      element?.matches(editable) &&
      visible(element) &&
      enabled(element) &&
      !element.matches("[readonly], [autocomplete=one-time-code]")
    )
      return element as Field;
  }

  function matchesValue(field: Field, value: FieldValue): boolean {
    const actual = fieldValue(field);
    if (!Array.isArray(value)) return actual === value;
    const expected = value.toSorted();
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      actual.toSorted().every((option, index) => option === expected[index])
    );
  }

  function options(field: HTMLSelectElement) {
    return Array.from(field.options, (option) => ({
      value: option.value,
      label: option.label,
      disabled: option.matches(":disabled"),
    }));
  }

  function setNative(
    field: Field | HTMLOptionElement,
    key: string,
    value: FieldValue,
  ) {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      key,
    )?.set?.call(field, value);
  }

  if (request.kind === "inspect") {
    return {
      fields: Array.from(document.querySelectorAll<Field>(controls))
        .filter(
          (field) =>
            field.matches(`${editable}, input[type=file]`) &&
            !field.matches("[autocomplete=one-time-code]") &&
            (visible(field) ||
              (field.type === "file" &&
                Array.from(field.labels ?? []).some(visible))),
        )
        .map((field) => ({
          id: field.id || null,
          name: field.name || null,
          selector:
            field.id && select(`#${CSS.escape(field.id)}`) === field
              ? `#${CSS.escape(field.id)}`
              : null,
          label:
            field.getAttribute("aria-label") ||
            field
              .getAttribute("aria-labelledby")
              ?.split(/\s+/)
              .map(
                (id) => document.getElementById(id)?.textContent?.trim() ?? "",
              )
              .filter(Boolean)
              .join(" ") ||
            Array.from(field.labels ?? [], (label) =>
              label.textContent.trim(),
            ).join(" ") ||
            field.getAttribute("placeholder") ||
            field.name,
          type: field.type,
          required:
            field.required || field.getAttribute("aria-required") === "true",
          disabled: !enabled(field),
          valid: field.validity.valid,
          value: fieldValue(field),
          ...(field instanceof HTMLSelectElement
            ? { options: options(field) }
            : {}),
        })),
    };
  }

  if (request.kind === "fill" || request.kind === "verify") {
    const resolved = request.edits.map(({ selector, value }) => {
      const field = editableField(selector);
      if (!field) return null;
      if (
        field instanceof HTMLInputElement &&
        ["checkbox", "radio"].includes(field.type)
      ) {
        if (typeof value !== "boolean" || (field.type === "radio" && !value))
          return null;
      } else if (field instanceof HTMLSelectElement) {
        const values = options(field)
          .filter((option) => !option.disabled)
          .map((option) => option.value);
        if (
          field.multiple
            ? !Array.isArray(value) ||
              value.some((option) => !values.includes(option))
            : typeof value !== "string" || !values.includes(value)
        )
          return null;
      } else if (typeof value !== "string") return null;
      return { field, selector, value };
    });
    const invalid = resolved.indexOf(null);
    if (invalid !== -1)
      return {
        error: "A field is unavailable or the requested value is invalid.",
        index: invalid,
      };
    if (new Set(resolved.map((entry) => entry?.field)).size !== resolved.length)
      return { error: "A control appears more than once in the edits." };
    for (const entry of resolved) {
      if (!entry || request.kind === "verify") continue;
      const { field, value, selector } = entry;
      if (editableField(selector) !== field)
        return {
          error:
            "The form changed during filling. Inspect the form before continuing.",
        };
      if (matchesValue(field, value)) continue;
      if (field instanceof HTMLInputElement && typeof value === "boolean") {
        field.click();
        continue;
      }
      if (field instanceof HTMLSelectElement && Array.isArray(value)) {
        for (const option of field.options)
          setNative(option, "selected", value.includes(option.value));
      } else {
        setNative(field, "value", value);
      }
      field.dispatchEvent(
        new Event("input", { bubbles: true, composed: true }),
      );
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return {
      fields: resolved.flatMap((entry) => {
        if (!entry) return [];
        const { field, selector, value } = entry;
        return [
          {
            selector,
            matches: matchesValue(field, value),
            valid: field.validity.valid,
          },
        ];
      }),
    };
  }

  if (!("selector" in request)) return { error: "Expected a field selector." };
  const element = select(request.selector);
  if (request.kind === "file" || request.kind === "filename") {
    if (
      !(element instanceof HTMLInputElement) ||
      element.type !== "file" ||
      !enabled(element)
    )
      return { error: "The selector must identify an enabled file input." };
    return request.kind === "file" ? element : { files: fieldValue(element) };
  }

  if (
    !(
      element instanceof HTMLButtonElement ||
      element instanceof HTMLInputElement
    ) ||
    element.type !== "submit" ||
    !element.form ||
    !visible(element) ||
    !enabled(element)
  )
    return {
      error:
        "The selector must identify a visible, enabled submit control with a form.",
    };
  if (element.form.matches(":invalid"))
    return { error: "At least one field fails the form's native validation." };
  if ("edits" in request) {
    const mismatches = request.edits
      .filter(({ selector, value }) => {
        const field = editableField(selector);
        return (
          !field || field.form !== element.form || !matchesValue(field, value)
        );
      })
      .map(({ selector }) => selector);
    if (mismatches.length)
      return { error: "The form differs from the reviewed edits.", mismatches };
  }
  if (request.kind === "submit") element.click();
  return { clicked: request.kind === "submit" };
}
