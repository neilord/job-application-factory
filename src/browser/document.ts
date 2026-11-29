import type { ChoiceEdit, ChoiceKit, ChoiceStep } from "./choices.js";

export type FieldValue = string | boolean | string[];

export interface FieldEdit {
  selector: string;
  value: FieldValue;
}

export type FormEdit = FieldEdit | ChoiceEdit;

export type FormRequest =
  | {
      kind: "inspect" | "completeness" | "settle" | "assign-file" | "filename";
    }
  | { kind: "fill" | "verify"; edits: FieldEdit[] }
  | { kind: "choice"; edit: ChoiceEdit; step: ChoiceStep }
  | { kind: "file"; selector: string }
  | { kind: "submission-file"; index: number }
  | {
      kind: "check-submit" | "submit";
      selector: string;
      edits: FormEdit[];
      uploadedFilename?: string;
      uploadedScope?: string;
    };

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Submitter = HTMLButtonElement | HTMLInputElement;
type ControlState = [
  Field,
  string,
  string,
  boolean,
  ...(string | boolean | File)[],
];

interface FormReview {
  document: Document;
  root: HTMLElement | null;
  // When the page last changed, kept by a MutationObserver that the first
  // settle request starts.
  changes?: { observer: MutationObserver; last: number };
  attachment?: {
    input: HTMLInputElement;
    form: HTMLFormElement | null;
    staging: HTMLInputElement;
    selector: string;
    // The uploader's own container (the file input's role=group, fieldset,
    // or field wrapper) and a selector that finds it again after the widget
    // re-renders. Upload evidence counts only inside it.
    scope: Element;
    scopeSelector: string;
    filenameWasVisible?: boolean;
  };
  submission?: {
    submitter: Submitter;
    form: HTMLFormElement;
    settings: string;
    controls: ControlState[];
    files: File[];
  };
}

// Serialized into the isolated world and shared by native and choice edits.
export function satisfiedCheckbox(field: Element): field is HTMLInputElement {
  if (
    !(field instanceof HTMLInputElement) ||
    field.type !== "checkbox" ||
    !field.validity.valueMissing ||
    field.validity.customError ||
    field.closest(":disabled, [inert], [aria-disabled=true]")
  )
    return false;
  // Only checkboxes that share a nonempty name in the same form form a
  // group. A shared fieldset or role=group is not enough: a fieldset that
  // wraps a privacy box and a terms box must not let one stand in for the
  // other.
  if (!field.name) return false;
  return Array.from(
    document.querySelectorAll<HTMLInputElement>(
      `input[type=checkbox][required][name=${CSS.escape(field.name)}]`,
    ),
  ).some(
    (peer) =>
      peer.checked &&
      peer.form === field.form &&
      peer.willValidate &&
      !peer.closest("[inert], [aria-disabled=true]"),
  );
}

// Runs inside a page's isolated world. Keep all runtime dependencies inside
// this function. The choice kit is built in the page and passed in.
export function formAction(
  this: FormReview,
  url: string,
  kit: ChoiceKit,
  satisfied: typeof satisfiedCheckbox,
  request: FormRequest,
) {
  const review = this;
  function documentError() {
    if (location.protocol === "chrome-error:")
      return { error: "The page failed to load." };
    if (location.href !== url) return { error: "The tab URL changed." };
    if (
      review.document !== document ||
      review.root !== document.documentElement
    )
      return {
        error: "The tab document changed. Inspect it before continuing.",
      };
  }
  const error = documentError();
  if (error) return error;

  const controls = "input, textarea, select";
  const editable =
    "input:not([type]), input:is([type=text], [type=search], [type=email], [type=tel], [type=url], [type=number], [type=date], [type=month], [type=week], [type=time], [type=datetime-local], [type=checkbox], [type=radio]), textarea, select";

  function visible(element: Element): boolean {
    return element.checkVisibility({
      visibilityProperty: true,
      opacityProperty: true,
    });
  }

  // The container that belongs to one file input: its nearest role=group,
  // fieldset, or field wrapper that holds no other file input, otherwise the
  // largest ancestor below its form that holds no other file input.
  function uploaderScope(input: HTMLInputElement): Element {
    const top = input.form ?? document.body;
    const alone = (element: Element) =>
      Array.from(element.querySelectorAll("input[type=file]")).every(
        (other) => other === input,
      );
    const marked = input.parentElement?.closest(
      "[role=group], fieldset, [data-field-path]",
    );
    if (marked && marked !== top && top.contains(marked) && alone(marked))
      return marked;
    let scope: Element = input.parentElement ?? input;
    while (
      scope.parentElement &&
      scope.parentElement !== top &&
      top.contains(scope.parentElement) &&
      alone(scope.parentElement)
    )
      scope = scope.parentElement;
    return scope;
  }

  // The uploader container a stored selector names, inside the given form.
  function scopeIn(
    selector: string | undefined,
    form: HTMLFormElement | null,
  ): Element | undefined {
    if (!selector) return undefined;
    let found: Element | undefined;
    try {
      found = select(selector);
    } catch {
      return undefined;
    }
    return found && (!form || form.contains(found)) ? found : undefined;
  }

  function showsFilename(scope: Element | null | undefined, filename: string) {
    if (!scope?.isConnected) return false;
    const text = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      const parent = node.parentElement;
      if (
        node.textContent?.trim() === filename &&
        parent &&
        !parent.closest("script, style") &&
        visible(parent)
      )
        return true;
    }
    return false;
  }

  function fieldValid(field: Field): boolean {
    return field.validity.valid || satisfied(field);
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

  function submitter(element: Element | undefined): element is Submitter {
    return (
      (element instanceof HTMLButtonElement ||
        element instanceof HTMLInputElement) &&
      ["submit", "image"].includes(element.type) &&
      element.form !== null
    );
  }

  function stableSelector(element: Element): string {
    const parts: string[] = [];
    for (
      let current: Element | null = element;
      current;
      current = current.parentElement
    ) {
      const id = current.id ? `#${CSS.escape(current.id)}` : "";
      if (id && select(id) === current) {
        parts.unshift(id);
        break;
      }
      const labelledBy = current.getAttribute("aria-labelledby");
      const labelled = labelledBy
        ? `${current.localName}[aria-labelledby="${CSS.escape(labelledBy)}"]`
        : "";
      if (labelled && select(labelled) === current) {
        parts.unshift(labelled);
        break;
      }
      const tag = current.localName;
      const name = current.getAttribute("name");
      const named = name ? `${tag}[name=${CSS.escape(name)}]` : "";
      if (named && select(named) === current) {
        parts.unshift(named);
        break;
      }
      const siblings = Array.from(current.parentElement?.children ?? []).filter(
        (sibling) => sibling.localName === tag,
      );
      parts.unshift(
        siblings.length > 1
          ? `${tag}:nth-of-type(${siblings.indexOf(current) + 1})`
          : tag,
      );
    }
    return parts.join(" > ");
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

  function notify(field: Field) {
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    const changed = documentError();
    if (changed) return changed;
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return documentError();
  }

  function formElements(form: HTMLFormElement): HTMLFormControlsCollection {
    // A named control can shadow properties on HTMLFormElement.
    return Object.getOwnPropertyDescriptor(
      HTMLFormElement.prototype,
      "elements",
    )?.get?.call(form) as HTMLFormControlsCollection;
  }

  function submissionState(
    submitter: Submitter,
    form: HTMLFormElement,
    action: string,
  ) {
    const formAttribute = (name: string) =>
      Element.prototype.getAttribute.call(form, name);
    return {
      submitter,
      form,
      settings: JSON.stringify([
        action,
        submitter.type,
        submitter.getAttribute("formmethod") ?? formAttribute("method"),
        submitter.getAttribute("formenctype") ?? formAttribute("enctype"),
        submitter.getAttribute("formtarget") ??
          formAttribute("target") ??
          document.querySelector("base[target]")?.getAttribute("target"),
        submitter.formNoValidate || formAttribute("novalidate") !== null,
        submitter.name,
        submitter.value,
      ]),
      controls: Array.from(formElements(form))
        .filter(
          (field): field is Field =>
            field.matches(controls) && field !== submitter,
        )
        .map(
          (field): ControlState => [
            field,
            field.type,
            field.name,
            enabled(field) && !field.closest("datalist"),
            ...submittedValues(field),
          ],
        ),
    };
  }

  function submittedValues(field: Field): (string | boolean | File)[] {
    if (field instanceof HTMLInputElement && field.type === "file") {
      return Array.from(field.files ?? []);
    }
    if (field instanceof HTMLSelectElement) {
      return Array.from(field.selectedOptions).flatMap((option) => [
        option.value,
        option.matches(":disabled"),
      ]);
    }
    const value = fieldValue(field);
    return typeof value === "boolean" ? [field.value, value] : [field.value];
  }

  if (request.kind === "assign-file") {
    const attachment = review.attachment;
    if (
      !attachment ||
      select(attachment.selector) !== attachment.input ||
      attachment.input.type !== "file" ||
      attachment.input.form !== attachment.form ||
      !enabled(attachment.input) ||
      !attachment.staging.files?.[0]
    )
      return {
        error:
          "The file input changed or Chrome could not stage the attachment.",
      };
    // CDP loaded the file into a detached input. Only this guarded evaluation
    // can assign it to the reviewed application control.
    // A name already shown anywhere in the form (another uploader, a stale
    // label) could not prove this upload, so such an attachment stays
    // unverified. The new name must then appear in this uploader's scope.
    attachment.filenameWasVisible = showsFilename(
      attachment.form,
      attachment.staging.files[0].name,
    );
    attachment.input.files = attachment.staging.files;
    return notify(attachment.input) ?? {};
  }

  if (request.kind === "filename") {
    const attachment = review.attachment;
    const staged = attachment?.staging.files?.[0];
    if (!attachment || !staged)
      return { error: "Chrome could not stage the attachment." };
    const { input, form, selector, filenameWasVisible, scopeSelector } =
      attachment;
    if (!input.isConnected) {
      // The widget may re-render its container: find it again by selector.
      const scope =
        scopeIn(scopeSelector, form) ??
        (attachment.scope.isConnected ? attachment.scope : undefined);
      const canVerifyUpload =
        filenameWasVisible === false && form?.isConnected && scope;
      const uploaded = canVerifyUpload && showsFilename(scope, staged.name);
      return {
        files: uploaded ? [staged.name] : [],
        mode: uploaded ? "uploaded" : null,
        pending: Boolean(canVerifyUpload && !uploaded),
        scope: scopeSelector,
      };
    }
    if (
      select(selector) !== input ||
      input.type !== "file" ||
      input.form !== form ||
      !enabled(input)
    )
      return {
        error: "The file input changed. Inspect the form before continuing.",
      };
    return {
      files: fieldValue(input),
      mode:
        input.files?.length === 1 && input.files[0] === staged ? "input" : null,
      scope: scopeSelector,
    };
  }

  if (request.kind === "submission-file") {
    return review.submission?.files[request.index] ?? null;
  }

  if (request.kind === "choice") return kit.step(request.edit, request.step);

  // How long the page has gone without a DOM change. Answers can reveal or
  // remove conditional questions a moment after the click, so completeness
  // is read only once the page has been quiet for a while.
  if (request.kind === "settle") {
    if (!review.changes) {
      const changes = { last: performance.now() } as NonNullable<
        FormReview["changes"]
      >;
      changes.observer = new MutationObserver(() => {
        changes.last = performance.now();
      });
      changes.observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      review.changes = changes;
    }
    return { quiet: performance.now() - review.changes.last };
  }

  // Visible native fields with their labels and state. Required counts the
  // required and aria-required attributes and visual markers on the
  // question label (Ashby's `_required_` class, a trailing `*`).
  function listFields() {
    return Array.from(document.querySelectorAll<Field>(controls))
      .filter(
        (field) =>
          field.matches(`${editable}, input[type=file]`) &&
          !field.matches("[autocomplete=one-time-code]") &&
          (visible(field) ||
            (field.type === "file" &&
              Array.from(field.labels ?? []).some(visible))),
      )
      .map((field) => {
        const found = kit.field(field);
        return {
          element: field,
          id: field.id || null,
          name: field.name || null,
          selector:
            field.id && select(`#${CSS.escape(field.id)}`) === field
              ? `#${CSS.escape(field.id)}`
              : found.selector,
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
            found.label ||
            field.getAttribute("placeholder") ||
            field.name,
          type: field.type,
          required:
            field.required ||
            field.getAttribute("aria-required") === "true" ||
            found.required,
          disabled: !enabled(field),
          valid: fieldValid(field),
          value: fieldValue(field),
          ...(field instanceof HTMLSelectElement
            ? { options: options(field) }
            : {}),
        };
      });
  }

  // Required questions still without an answer: choices from the choice
  // kit, then native text, textarea, and file fields that no choice owns.
  function completeness() {
    const survey = kit.survey();
    const fields = listFields();
    const unanswered = [
      ...survey.unanswered,
      ...fields
        .filter(
          ({ element, required, disabled, value }) =>
            required &&
            !disabled &&
            !survey.owned.has(element) &&
            !(
              element instanceof HTMLInputElement &&
              ["checkbox", "radio"].includes(element.type)
            ) &&
            (Array.isArray(value)
              ? value.length === 0
              : typeof value === "string" && value.trim() === ""),
        )
        .map(({ type, label, selector }) => ({ kind: type, label, selector })),
    ];
    return { survey, fields, unanswered };
  }

  if (request.kind === "completeness") {
    const { survey, fields, unanswered } = completeness();
    return {
      required_unanswered: unanswered,
      controls: survey.choices.length + fields.length,
    };
  }

  if (request.kind === "inspect") {
    const { survey, fields, unanswered } = completeness();
    return {
      choices: survey.choices,
      required_unanswered: unanswered,
      controls: survey.choices.length + fields.length,
      submit_controls: Array.from(
        document.querySelectorAll(
          "button, input:is([type=submit], [type=image])",
        ),
      )
        .filter(submitter)
        .filter(visible)
        .map((control) => ({
          selector: stableSelector(control),
          label:
            control.getAttribute("aria-label") ||
            (control instanceof HTMLInputElement
              ? control.getAttribute("alt") || control.value || "Submit"
              : control.textContent.trim()),
          disabled: !enabled(control),
        })),
      fields: fields.map(({ element, ...field }) => ({
        ...field,
        value: survey.comboboxValues.get(element) ?? field.value,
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
      const changed = documentError();
      if (changed) return changed;
      const { field, value, selector } = entry;
      if (editableField(selector) !== field)
        return {
          error:
            "The form changed during filling. Inspect the form before continuing.",
        };
      if (matchesValue(field, value)) continue;
      if (field instanceof HTMLInputElement && typeof value === "boolean") {
        field.click();
        const changedByClick = documentError();
        if (changedByClick) return changedByClick;
        continue;
      }
      if (field instanceof HTMLSelectElement && Array.isArray(value)) {
        for (const option of field.options)
          setNative(option, "selected", value.includes(option.value));
      } else {
        setNative(field, "value", value);
      }
      const changedByEvent = notify(field);
      if (changedByEvent) return changedByEvent;
    }
    return {
      fields: resolved.flatMap((entry) => {
        if (!entry) return [];
        const { field, selector, value } = entry;
        return [
          {
            selector,
            matches: matchesValue(field, value),
            valid: fieldValid(field),
          },
        ];
      }),
    };
  }

  if (!("selector" in request)) return { error: "Expected a field selector." };
  const element = select(request.selector);
  if (request.kind === "file") {
    if (
      !(element instanceof HTMLInputElement) ||
      element.type !== "file" ||
      !enabled(element)
    )
      return { error: "The selector must identify an enabled file input." };
    const staging = document.createElement("input");
    staging.type = "file";
    const scope = uploaderScope(element);
    review.attachment = {
      input: element,
      form: element.form,
      staging,
      selector: request.selector,
      scope,
      scopeSelector: stableSelector(scope),
    };
    return staging;
  }

  if (
    !submitter(element) ||
    !element.form ||
    !visible(element) ||
    !enabled(element)
  )
    return {
      error:
        "The selector must identify a visible, enabled submit control with a form.",
    };
  const satisfiedRequired: HTMLInputElement[] = [];
  if (Element.prototype.matches.call(element.form, ":invalid")) {
    for (const field of formElements(element.form)) {
      // A fieldset reflects its descendants' validity and cannot block submit itself.
      if (field instanceof HTMLFieldSetElement || !field.matches(":invalid"))
        continue;
      if (!satisfied(field))
        return {
          error: "At least one field fails the form's native validation.",
        };
      satisfiedRequired.push(field);
    }
  }
  if ("uploadedFilename" in request && request.uploadedFilename !== undefined) {
    // The uploaded CV's name must show inside the resume uploader's own
    // container, not anywhere in the form (a cover letter widget can show
    // the same name after the resume was removed).
    const scope = scopeIn(request.uploadedScope, element.form);
    if (!scope || !showsFilename(scope, request.uploadedFilename))
      return {
        error: "The form does not show the CV uploaded for this attempt.",
      };
  }
  if ("edits" in request) {
    const mismatches = request.edits
      .filter((edit) => {
        if ("choose" in edit) return !kit.verify(edit);
        const { selector, value } = edit;
        const field = editableField(selector);
        return (
          !field || field.form !== element.form || !matchesValue(field, value)
        );
      })
      .map((edit) => edit.selector ?? ("label" in edit ? edit.label : ""));
    if (mismatches.length)
      return { error: "The form differs from the reviewed edits.", mismatches };
  }
  const action =
    element.getAttribute("formaction") ??
    Element.prototype.getAttribute.call(element.form, "action");
  const destination = URL.parse(action || location.href, document.baseURI);
  if (
    !destination ||
    !["http:", "https:"].includes(destination.protocol) ||
    destination.username ||
    destination.password
  )
    return {
      error: "The form destination must use HTTP or HTTPS without credentials.",
    };
  const current = submissionState(element, element.form, destination.href);
  if (request.kind === "check-submit") {
    const files = current.controls.flatMap(([, , name, enabled, ...values]) =>
      enabled && name ? values.filter((value) => value instanceof File) : [],
    );
    review.submission = { ...current, files };
    return { clicked: false };
  }
  const previous = review.submission;
  if (
    !previous ||
    current.submitter !== previous.submitter ||
    current.form !== previous.form ||
    current.settings !== previous.settings ||
    current.controls.length !== previous.controls.length ||
    current.controls.some((control, index) => {
      const reviewed = previous.controls[index];
      return (
        !reviewed ||
        control.length !== reviewed.length ||
        control.some((value, column) => value !== reviewed[column])
      );
    })
  )
    return {
      error:
        "The reviewed submit control, form, destination, or field values changed.",
    };
  // Native submission would still reject the unchecked members. Suspend only
  // their required constraints for this click, then restore the attributes.
  const required = satisfiedRequired.map(
    (field) => field.getAttribute("required") ?? "",
  );
  try {
    for (const field of satisfiedRequired) field.required = false;
    element.click();
  } finally {
    satisfiedRequired.forEach((field, index) => {
      field.setAttribute("required", required[index] ?? "");
    });
  }
  return { clicked: true };
}
