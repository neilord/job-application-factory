# Form helpers

Find your tab's `targetId` and exact current URL with `jaf browser tabs --json`. Set `JAF_WORKER` or pass `--worker <name>` to every form command. Quote URLs and CSS selectors when passing them to a shell.

```sh
jaf form inspect --tab '<target-id>' --url '<current-url>'
jaf form fill --tab '<target-id>' --url '<current-url>' --fields '<edits.json>'
jaf form check --tab '<target-id>' --url '<current-url>' --fields '<edits.json>'
jaf form attach --tab '<target-id>' --url '<current-url>' --selector '#resume' --file '<cv-path>'
```

An edits file is a JSON array of edits, applied in order. Each edit is one of two kinds.

- **Value edit:** `{ "selector": "<css>", "value": ... }` sets a native field. Use text for text fields, the option's recorded `value` for a native select, an array of option values for a multiple select, a boolean for a checkbox, and `true` for the chosen radio button.
- **Choice edit:** `{ "label": "<question>", "choose": ... }`, or `"selector"` in place of `"label"`, picks options by their visible labels. It works for autocomplete and select-like ARIA comboboxes (common on Ashby, and the react-select dropdowns of Greenhouse's hosted form), native selects, radio groups (native, `role=radiogroup`, or custom `role=radio` elements), checkbox groups, and button groups (Yes/No questions drawn as plain buttons under a question label, common on Ashby). Use one option label for a combobox, select, radio group, or button group. For a checkbox group, pass the array of labels that should end up checked; the helper unchecks the others. Use `true` or `false` for a single checkbox. For an autocomplete, add `"search"` when the text to type differs from the option label.

```json
[
  { "selector": "#first-name", "value": "Alex" },
  { "selector": "#region", "value": "jp" },
  {
    "label": "Where are you currently located?",
    "choose": "Springfield, Exampleland",
    "search": "Spring"
  },
  { "label": "Which location are you applying for?", "choose": "North Office" },
  {
    "label": "Are you legally allowed to work in Exampleland?",
    "choose": "Yes"
  },
  {
    "label": "What is the nature of your right to work?",
    "choose": "Citizen"
  },
  { "label": "Which languages do you speak?", "choose": ["English", "Spanish"] }
]
```

`form inspect` lists these controls under `choices`, separate from `fields`. Each entry has `kind` (`combobox`, `select`, `radio`, `checkbox`, or `buttons`), `label`, `selector` (or `null`), current `value`, `required`, `disabled`, and `options` (visible option labels). A combobox also reports `editable` and `expanded`. Its `options` stay empty until its list is open, because sites mount them only when the list opens or load them as you type. Its `value` is the chosen option, also for react-select controls that empty their text box and show the choice beside it. Copy `label` and option labels from `inspect`. Never invent an answer to fit the options.

Labels and options match in this order: exact text after collapsing whitespace, then case-insensitive equality, then a unique case-insensitive substring. So `"Where are you currently located?"` matches a label shown as `Where are you currently located?*`. If more than one control or option matches, the helper fails without choosing. Pass the full label, or a `selector` from `inspect`.

The helper uses real pointer clicks and typing from Chrome. For a combobox it first clicks the control to open its list and picks the option there, so short Yes/No lists work even where typing would filter them to nothing. When the open list shows no match, or the edit has `"search"`, it clears the text box and types the search text (the option label by default), as location lookups need. It waits up to five seconds for `role=option` items, including lists rendered elsewhere on the page. It clicks the matching option, leaves the field, and checks that the field still shows the option and its list has closed. A combobox's committed value must equal `choose` apart from case and spacing to verify, so pass the full option label (a unique partial label can pick the option, but `verified` stays false). Choice edits never click a control that would submit its form, such as a `<button>` without `type="button"` inside the form. They fail with a `BROWSER` error instead. Use the browser UI for such a control only after checking that the click will not submit. For radio and checkbox options it clicks the option, or its label when the input is hidden, and checks the checked state. Choice edits never follow a link. For a button group it clicks the option button unless it is already marked selected, then requires a visible selected state: `aria-pressed`, `aria-checked`, or `aria-selected` when the group uses them, otherwise a `data-state` or a class such as `active` or `selected`, or a styling change on the clicked button caused by that click. A resting style such as `btn-primary` never counts as an answer, so a group marked only by styling reads as unanswered in later `inspect`, `check`, and `submit --fields` runs. Links and Back/Continue navigation buttons are never listed as button groups. When the page shows no selected state, the edit fails with a `BROWSER` error saying the choice could not be verified; check the page and ask the candidate rather than assuming the click worked. A failure is a `BROWSER` error naming the edit's `index`. When no option matched, `details.options` lists the options seen. When no control matched the label, `details.candidates` lists the labels found. Pick from these lists, or ask the candidate when none fits. Never pick the nearest option.

Check `verified` and inspect again after filling. Each choice result reports `matches`, `valid`, and the committed `value`. Conditional questions often appear after an answer. List the edit that reveals a question before the edit that answers it. A site may perform additional validation after the helper returns. CSS selectors operate on the main document. Use the browser UI for controls inside frames, uploaders that require interaction, and widgets that `inspect` does not list. Do not answer a listed button group with `jaf browser click --text`, since its option labels repeat across questions. Avoid generic selectors that match multiple controls.

For a required native checkbox group, check at least one required option. Jaf
recognizes checkboxes in the same form by their nearest fieldset or ARIA
group, or by a shared name outside those containers. A standalone required
checkbox such as consent must still be checked.

`form attach` reports `verified: true` with mode `input` when the picker
keeps the staged file. Mode `uploaded` means the page removed the picker
and showed a new label with the exact filename in the form. If verification
fails, check the site's upload status before proceeding. Review the visible
upload status before submitting in either mode.

For `jaf form submit`, the current URL must match the claimed posting or application URL apart from its fragment. Choose a visible and enabled native submit control from `form inspect` → `submit_controls`. Pass `--claim-token <token>` or set `JAF_CLAIM_TOKEN` from the current claim. Check posting identity, all values, attachments, and authorization before using it. The helper persists the same marker as `jaf mark-click` and rechecks the reviewed form, submit control, destination, and native field values, including attachments, in the same browser operation as the click. For mode `uploaded`, the helper checks that the submitting form still shows the filename. A successful helper call confirms the click. The resulting page provides the evidence for recording the outcome.

Pass the reviewed edits with `--fields <edits.json>` to verify those values and their form association immediately before marking and again before clicking. Choice edits are checked against the committed values of their controls, without the form-association check. The pinned native state covers native selects, radios, checkboxes, and inputs that a widget writes its answer to. Custom `role=radio`, button group state, and combobox display text are checked again just before the click. Use `form check` for a read-only check after changes. It never clicks or types.

## Verified ATS redirects

If the helper rejects the URL after a redirect, trace the link from the
claimed posting or the employer’s official careers site. Verify the ATS
hostname, company, and requisition ID or other matching posting details.
Review the application again at the final URL, including the submit
destination, consent, answers, and attachments.

For a verified, candidate-authorized application with an unmarked attempt,
use the browser UI. Run `jaf mark-click <attempt> --claim-token <token>` immediately before clicking
once and proceed only if it succeeds and the reviewed form is still present
at the verified URL. Record the final posting URL and verification evidence
with the outcome, omitting any private URL tokens.
If the redirect or destination cannot be verified, stop before marking and
record `MANUAL` with the discrepancy. If the helper already marked the attempt,
inspect for confirmation and record one of the [allowed post-click outcomes](safety.md).
